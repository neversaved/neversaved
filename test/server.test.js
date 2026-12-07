'use strict';
// End-to-end checks of the room rules against a real server with short timers.
// Run: node --test test/
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 18080;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const STATS = '/k3v9Qm2xT7pL0aZr8sYw4nBc';
let proc;

before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), NEVERSAVED_PURGE_MS: '1500', NEVERSAVED_GRACE_MS: '700', STATS_PATH: STATS },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => proc.stdout.once('data', r));
});
after(() => proc.kill());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function createRoom(seats = 2, ttl = 60, extra = {}) {
  const res = await fetch(`${ORIGIN}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ seats, ttl, ...extra }),
  });
  assert.strictEqual(res.status, 201);
  return res.json();
}

function client(hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Origin: ORIGIN } });
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    inbox.push(m);
    waiters.splice(0).forEach((w) => w());
  });
  ws.closed = new Promise((r) => ws.on('close', (code) => r(code)));
  ws.next = async (type, ms = 2000) => {
    const end = Date.now() + ms;
    for (;;) {
      const i = inbox.findIndex((m) => m.type === type);
      if (i >= 0) return inbox.splice(i, 1)[0];
      if (Date.now() > end) throw new Error(`timeout waiting for ${type}`);
      await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  ws.on('open', () => ws.send(JSON.stringify(hello)));
  return ws;
}

test('rejects cross-origin room creation and websockets', async () => {
  const res = await fetch(`${ORIGIN}/api/rooms`, {
    method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{"seats":2,"ttl":60}',
  });
  assert.strictEqual(res.status, 403);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Origin: 'https://evil.example' } });
  await assert.rejects(new Promise((res2, rej) => { ws.on('open', res2); ws.on('error', rej); }));
});

test('secret counter shows people in rooms; any other path is a plain 404', async () => {
  const count = async () => Number((await (await fetch(ORIGIN + STATS)).text()).match(/<h1>(\d+)<\/h1>/)[1]);
  const base = await count();
  const { invite, owner } = await createRoom(1);
  const o = client({ type: 'join', owner });
  await o.next('joined');
  const a = client({ type: 'join', invite });
  await a.next('joined');
  assert.strictEqual(await count(), base + 2);
  assert.strictEqual((await fetch(ORIGIN + STATS.slice(0, -1))).status, 404);
  assert.strictEqual((await fetch(ORIGIN + STATS + 'x')).status, 404);
  o.send(JSON.stringify({ type: 'destroy' }));
  await o.closed;
  assert.strictEqual(await count(), base);
});

test('public count is hidden under 10 and rounded above', async () => {
  const pulse = async () => (await (await fetch(`${ORIGIN}/api/pulse`)).json()).n;
  assert.strictEqual(await pulse(), 0);
  const { invite, owner } = await createRoom(12);
  const o = client({ type: 'join', owner });
  await o.next('joined');
  const people = [];
  for (let i = 0; i < 12; i++) { const c = client({ type: 'join', invite }); await c.next('joined'); people.push(c); }
  assert.strictEqual(await pulse(), 10, '13 people shows as 10+');
  o.send(JSON.stringify({ type: 'destroy' }));
  await o.closed;
  assert.strictEqual(await pulse(), 0);
});

test('info pages, code fingerprints and integrity locks are served', async () => {
  for (const path of ['/how', '/transparency', '/verify']) {
    const r = await fetch(ORIGIN + path);
    assert.strictEqual(r.status, 200, path);
  }
  const verify = await (await fetch(`${ORIGIN}/verify`)).text();
  assert.match(verify, /NS-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/, 'release code shown');
  assert.match(verify, /app\.js[\s\S]*?[0-9a-f]{64}/, 'per-file SHA-256 shown');

  const home = await fetch(`${ORIGIN}/`);
  const html = await home.text();
  for (const f of ['mode.js', 'app.js', 'style.css']) {
    assert.match(html, new RegExp(`/${f.replace('.', '\\.')}" integrity="sha384-[A-Za-z0-9+/=]+"`), `${f} is locked`);
  }
  const csp = home.headers.get('content-security-policy');
  assert.match(csp, /media-src blob:/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.match(home.headers.get('permissions-policy'), /camera=\(self\).*microphone=\(self\).*geolocation=\(\)/);
  assert.match(html, /name="ns-jsqr" content="sha384-[A-Za-z0-9+/=]+"/, 'QR decoder lock is in the page');
  assert.strictEqual((await fetch(`${ORIGIN}/jsqr.js`)).status, 200);

  for (const asset of ['/manifest.webmanifest', '/sw.js', '/icon-192.png', '/qr.js']) {
    assert.strictEqual((await fetch(ORIGIN + asset)).status, 200, asset);
  }
});

test('the install helper never stores invite links or room traffic', async () => {
  const sw = await (await fetch(`${ORIGIN}/sw.js`)).text();
  const shell = JSON.parse(sw.match(/const SHELL = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  assert.ok(shell.every((p) => !p.startsWith('/j/') && !p.startsWith('/api') && p !== '/ws'));
});

test('malformed requests do not crash the server', async () => {
  const r1 = await fetch(`${ORIGIN}/api/rooms`, { method: 'POST', headers: { Origin: ORIGIN }, body: 'null' });
  assert.strictEqual(r1.status, 400);
  await new Promise((resolve, reject) => {
    const req = require('node:http').request({ host: '127.0.0.1', port: PORT, path: '//', method: 'GET' }, (res) => { res.resume(); resolve(); });
    req.on('error', reject);
    req.end();
  });
  const r2 = await fetch(`${ORIGIN}/`);
  assert.strictEqual(r2.status, 200, 'server still alive');
});

test('invites burn per join, same person included, then the code is gone', async () => {
  const { invite, owner } = await createRoom(2);
  const o = client({ type: 'join', owner });
  assert.strictEqual((await o.next('joined')).seatsLeft, 2, 'owner does not use a seat');

  const a = client({ type: 'join', invite });
  assert.strictEqual((await a.next('joined')).seatsLeft, 1);
  const b = client({ type: 'join', invite }); // same "person" again
  assert.strictEqual((await b.next('joined')).seatsLeft, 0);
  const c = client({ type: 'join', invite });
  assert.strictEqual((await c.next('error')).code, 'gone');

  // owner secret is single use
  const o2 = client({ type: 'join', owner });
  assert.strictEqual((await o2.next('error')).code, 'gone');
  [o, a, b].forEach((w) => w.close());
});

test('server relays ciphertext only, and only the owner can destroy', async () => {
  const { invite, owner } = await createRoom(1);
  const o = client({ type: 'join', owner });
  await o.next('joined');
  const a = client({ type: 'join', invite });
  await a.next('joined');

  a.send(JSON.stringify({ type: 'msg', iv: 'AAAAAAAAAAAAAAAA', ct: 'c2VjcmV0' }));
  const got = await o.next('msg');
  assert.deepStrictEqual([got.iv, got.ct], ['AAAAAAAAAAAAAAAA', 'c2VjcmV0']);

  a.send(JSON.stringify({ type: 'destroy' }));
  assert.strictEqual((await a.next('error')).code, 'forbidden');

  o.send(JSON.stringify({ type: 'destroy' }));
  assert.strictEqual((await a.next('end')).reason, 'destroyed');
  assert.strictEqual((await o.next('end')).reason, 'destroyed');
  assert.strictEqual(await a.closed, 4000);
});

test('photos are relayed as ciphertext, with size and rate limits', async () => {
  const { invite, owner } = await createRoom(1);
  const o = client({ type: 'join', owner });
  await o.next('joined');
  const a = client({ type: 'join', invite });
  await a.next('joined');

  const big = 'A'.repeat(400000); // ~300 KB photo-sized payload
  a.send(JSON.stringify({ type: 'img', iv: 'AAAAAAAAAAAAAAAA', ct: big }));
  const got = await o.next('img');
  assert.strictEqual(got.ct.length, big.length);
  assert.strictEqual(typeof got.c, 'number');

  a.send(JSON.stringify({ type: 'img', iv: 'AAAAAAAAAAAAAAAA', ct: 'abc' }));
  assert.strictEqual((await a.next('error')).code, 'slow', 'second photo within 1.5 s is refused');

  await sleep(1600);
  a.send(JSON.stringify({ type: 'img', iv: 'AAAAAAAAAAAAAAAA', ct: 'A'.repeat(1500001) }));
  assert.strictEqual((await a.next('error')).code, 'big');
  o.close(); a.close();
});

test('public keys are relayed, a leader is chosen, and only the leader can hand out message keys', async () => {
  const { invite, owner } = await createRoom(2);
  const o = client({ type: 'join', owner });
  const jo = await o.next('joined');
  assert.ok(jo.pid && jo.leader === null, 'no leader until someone shares a key');
  const KX = { type: 'kx', iv: 'AAAAAAAAAAAAAAAA', ct: 'sealedpublickey' };
  o.send(JSON.stringify(KX));
  assert.strictEqual((await o.next('leader')).pid, jo.pid, 'host leads once it shared a key');

  const a = client({ type: 'join', invite });
  const ja = await a.next('joined');
  assert.deepStrictEqual(ja.members.find((m) => m.pid === jo.pid).kx, { iv: KX.iv, ct: KX.ct }, 'newcomer gets existing keys');
  assert.strictEqual(ja.leader, jo.pid);
  a.send(JSON.stringify(KX));
  const relayed = await o.next('kx');
  assert.strictEqual(relayed.pid, ja.pid);

  const wrap = { iv: 'BBBBBBBBBBBBBBBB', ct: 'C'.repeat(64) };
  a.send(JSON.stringify({ type: 'epoch', e: 'epochid123', wraps: { [jo.pid]: wrap } }));
  o.send(JSON.stringify({ type: 'epoch', e: 'epochid456', wraps: { [ja.pid]: wrap, nobody: wrap } }));
  const ep = await a.next('epoch');
  assert.strictEqual(ep.e, 'epochid456', 'only the leader’s key change gets through');
  assert.deepStrictEqual(Object.keys(ep.wraps), [ja.pid], 'wraps for unknown people are dropped');

  o.send(JSON.stringify({ type: 'leave' }));
  await o.closed;
  assert.strictEqual((await a.next('leader')).pid, ja.pid, 'leadership passes on when the host leaves');
  a.close();
});

test('a returning leader is nudged to hand out a fresh key', async () => {
  const { owner } = await createRoom(1);
  const o = client({ type: 'join', owner });
  const jo = await o.next('joined');
  o.send(JSON.stringify({ type: 'kx', iv: 'AAAAAAAAAAAAAAAA', ct: 'firstkey' }));
  assert.strictEqual((await o.next('leader')).pid, jo.pid);
  // same tab reconnects (e.g. reopened): it must hear "you lead" again after sharing its new key
  const o2 = client({ type: 'resume', ticket: jo.ticket });
  const j2 = await o2.next('joined');
  await sleep(1100);
  o2.send(JSON.stringify({ type: 'kx', iv: 'AAAAAAAAAAAAAAAA', ct: 'secondkey' }));
  let l;
  do { l = await o2.next('leader'); } while (l.pid === null); // first "no leader" (no key yet), then "you lead"
  assert.strictEqual(l.pid, j2.pid);
  o2.close();
});

test('one-time links: each works once, the host can cancel one', async () => {
  const { invites: links, owner } = await createRoom(3, 60, { mode: 'single' });
  assert.strictEqual(links.length, 3);
  const o = client({ type: 'join', owner });
  assert.strictEqual((await o.next('joined')).seatsLeft, 3);
  const a = client({ type: 'join', invite: links[0] });
  await a.next('joined');
  const again = client({ type: 'join', invite: links[0] });
  assert.strictEqual((await again.next('error')).code, 'gone', 'a one-time link works once');
  o.send(JSON.stringify({ type: 'revoke', invite: links[1] }));
  assert.strictEqual((await o.next('revoked')).seatsLeft, 1);
  const b = client({ type: 'join', invite: links[1] });
  assert.strictEqual((await b.next('error')).code, 'gone', 'a cancelled link is dead');
  const c = client({ type: 'join', invite: links[2] });
  assert.strictEqual((await c.next('joined')).seatsLeft, 0);
  [o, a, c].forEach((w) => w.close());
});

test('knock to join: the host decides, and a "no" gives the seat back', async () => {
  const { invite, owner } = await createRoom(1, 60, { approve: true });
  const o = client({ type: 'join', owner });
  await o.next('joined');
  const a = client({ type: 'join', invite });
  await a.next('waiting');
  const k1 = await o.next('knock');
  o.send(JSON.stringify({ type: 'admit', wid: k1.wid, ok: false }));
  assert.strictEqual((await a.next('error')).code, 'denied');

  const b = client({ type: 'join', invite }); // seat came back, so the link still works
  await b.next('waiting');
  const k2 = await o.next('knock');
  o.send(JSON.stringify({ type: 'admit', wid: k2.wid, ok: true }));
  const jb = await b.next('joined');
  assert.strictEqual(jb.seatsLeft, 0);

  const c = client({ type: 'join', invite });
  assert.strictEqual((await c.next('error')).code, 'gone', 'seat used by the admitted person');
  o.close(); b.close();
});

test('room timer: a 15-minute room reports its countdown', async () => {
  const { owner } = await createRoom(1, 60, { life: 15 });
  const o = client({ type: 'join', owner });
  const j = await o.next('joined');
  assert.ok(j.endsIn > 14 * 60000 && j.endsIn <= 15 * 60000);
  const bad = await fetch(`${ORIGIN}/api/rooms`, { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify({ seats: 1, ttl: 60, life: 7 }) });
  assert.strictEqual(bad.status, 400, 'only the offered timer choices are accepted');
  o.close();
});

test('leaving is final; a dropped connection can resume within the grace period', async () => {
  const { invite, owner } = await createRoom(2);
  const o = client({ type: 'join', owner });
  await o.next('joined');

  const a = client({ type: 'join', invite });
  const ja = await a.next('joined');
  a.send(JSON.stringify({ type: 'leave' }));
  await a.closed;
  assert.strictEqual((await o.next('presence')).event, 'join');
  assert.strictEqual((await o.next('presence')).event, 'leave');
  const back = client({ type: 'resume', ticket: ja.ticket });
  assert.strictEqual((await back.next('error')).code, 'left');

  // refresh: socket drops, comes back with its ticket inside the grace window
  const b = client({ type: 'join', invite });
  const jb = await b.next('joined');
  b.terminate();
  await sleep(200);
  const b2 = client({ type: 'resume', ticket: jb.ticket });
  const r = await b2.next('joined');
  assert.strictEqual(r.resumed, true);
  assert.strictEqual(r.name, jb.name);
  // the previous ticket stays valid for one more hop (in case the reply was lost)…
  b2.terminate();
  await sleep(100);
  const b3 = client({ type: 'resume', ticket: jb.ticket });
  const r3 = await b3.next('joined');
  // …but once two newer tickets exist, the original is dead
  b3.terminate();
  await sleep(100);
  const b4 = client({ type: 'resume', ticket: r3.ticket });
  await b4.next('joined');
  const b5 = client({ type: 'resume', ticket: jb.ticket });
  assert.strictEqual((await b5.next('error')).code, 'left');
  o.close(); b4.close();
});

test('room is purged after everyone leaves and the timer runs out', async () => {
  const { invite, owner } = await createRoom(3);
  const o = client({ type: 'join', owner });
  await o.next('joined');
  o.send(JSON.stringify({ type: 'leave' }));
  await o.closed;
  await sleep(1900); // purge timer is 1.5 s in this test
  const late = client({ type: 'join', invite });
  assert.strictEqual((await late.next('error')).code, 'gone', 'seats were left, but the room is gone');
});

test('someone joining during the countdown keeps the room alive', async () => {
  const { invite, owner } = await createRoom(3);
  const o = client({ type: 'join', owner });
  await o.next('joined');
  o.send(JSON.stringify({ type: 'leave' }));
  await o.closed;
  await sleep(800);
  const a = client({ type: 'join', invite });
  await a.next('joined');
  await sleep(1200);
  const b = client({ type: 'join', invite });
  assert.strictEqual((await b.next('joined')).count, 2);
  a.close(); b.close();
});

test('campaign counters: totals per ?ref= tag on the secret JSON path only', async () => {
  const read = async () => (await fetch(`${ORIGIN}${STATS}.json`)).json();
  const before = await read();
  await fetch(`${ORIGIN}/?ref=rd-test1`);
  await fetch(`${ORIGIN}/?ref=BAD tag!`);          // ignored tag, still a visit
  await createRoom(2, 60, { ref: 'rd-test1' });
  await createRoom(2, 60, { ref: '<script>' });    // ignored tag, still a room
  const after = await read();
  assert.strictEqual(after.visits - before.visits, 2);
  assert.strictEqual(after.rooms - before.rooms, 2);
  assert.deepStrictEqual(after.campaigns['rd-test1'], { visits: 1, rooms: 1 });
  assert.strictEqual(Object.keys(after.campaigns).some((k) => !/^(rd|ma|hn|ph|x)-[a-z0-9]+$/.test(k)), false);
  assert.strictEqual((await fetch(`${ORIGIN}/stats.json`)).status, 404);
  const pulse = await (await fetch(`${ORIGIN}/api/pulse`)).json();
  assert.deepStrictEqual(Object.keys(pulse), ['n']);   // the public endpoint gains nothing
});
