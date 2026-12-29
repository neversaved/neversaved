'use strict';
// Offline checks: no Claude calls, no posting. Run: node --test test/*.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-agent-'));
process.env.AGENT_DATA_DIR = DIR;
process.env.AGENT_BASE_PATH = '/dash0123456789abcdef';
process.env.SITE_URL = 'https://neversaved.com';
for (const k of ['ANTHROPIC_API_KEY', 'REDDIT_CLIENT_ID', 'MASTODON_TOKEN', 'NEVERSAVED_STATS_URL']) delete process.env[k];

const store = require('../lib/store');
const stats = require('../lib/stats');
const { redditThingFromUrl } = require('../lib/connectors');
const app = require('../server');

let base;
before(async () => {
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}${app.BASE}`;
});
after(() => { app.server.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

const post = (p, body, headers = { 'X-NS-Agent': '1' }) =>
  fetch(`${base}/api/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('settings start paused; Reddit can never be set to auto', () => {
  const s = store.settings();
  assert.strictEqual(s.paused, true);
  const after = store.saveSettings({ autonomy: { reddit: 'auto', mastodon: 'auto' }, perDay: { reddit: 99 } });
  assert.strictEqual(after.autonomy.reddit, 'approve');
  assert.strictEqual(after.autonomy.mastodon, 'auto');
  assert.strictEqual(after.perDay.reddit, 10);
  store.saveSettings({ autonomy: { mastodon: 'approve' } });
});

test('the Reddit handle setting is cleaned to a bare username', () => {
  assert.strictEqual(store.saveSettings({ redditUser: '/u/NeverSavedChat' }).redditUser, 'NeverSavedChat');
  assert.strictEqual(store.saveSettings({ redditUser: 'user/Never Saved!Chat' }).redditUser, 'NeverSavedChat');
  store.saveSettings({ redditUser: '' });
});

test('drafts get a tracked link and a ref tag; bad drafts are dropped', () => {
  const d = app.normalize({ platform: 'reddit', target: 'r/privacy', kind: 'post', replyToUrl: '', title: 'We made a chat', body: 'Hi, I help build NeverSaved: {{LINK}}', rationale: '', rulesCheck: '', risk: 'low', sources: ['https://x.example', 'javascript:alert(1)'] });
  assert.match(d.ref, /^rd-[a-z0-9]+$/);
  assert.ok(d.body.includes(`https://neversaved.com/?ref=${d.ref}`));
  assert.ok(!d.body.includes('{{LINK}}'));
  assert.strictEqual(d.target, 'privacy');
  assert.deepStrictEqual(d.sources, ['https://x.example']);
  assert.strictEqual(app.normalize({ platform: 'myspace', body: 'x' }), null);
  assert.strictEqual(app.normalize({ platform: 'reddit', kind: 'reply', replyToUrl: '', body: 'x' }), null);
  const noLink = app.normalize({ platform: 'mastodon', kind: 'post', body: 'No placeholder' });
  assert.ok(noLink.body.endsWith(noLink.link));
});

test('reddit thread links map to the right thing id', () => {
  assert.strictEqual(redditThingFromUrl('https://www.reddit.com/r/privacy/comments/abc123/some_title/'), 't3_abc123');
  assert.strictEqual(redditThingFromUrl('https://old.reddit.com/r/privacy/comments/abc123/t/def456/'), 't1_def456');
  assert.strictEqual(redditThingFromUrl('https://evil.example/r/x/comments/abc/'), null);
});

test('daily totals add only increases and survive a NeverSaved restart', () => {
  const day = stats.dayKey();
  stats.record({ since: 'A', visits: 10, rooms: 2, joins: 3, campaigns: { 'rd-x': { visits: 4, rooms: 1 } } });
  stats.record({ since: 'A', visits: 15, rooms: 3, joins: 3, campaigns: { 'rd-x': { visits: 6, rooms: 1 } } });
  stats.record({ since: 'B', visits: 2, rooms: 0, joins: 1, campaigns: { 'rd-x': { visits: 1, rooms: 0 } } }); // restarted
  const s = store.readJson('stats.json', {});
  assert.deepStrictEqual({ v: s.days[day].visits, r: s.days[day].rooms, j: s.days[day].joins }, { v: 17, r: 3, j: 4 });
  assert.deepStrictEqual(stats.byTag()['rd-x'], { visits: 7, rooms: 1 });
});

test('dashboard: writes need the custom header and same origin', async () => {
  assert.strictEqual((await post('settings', { paused: false }, {})).status, 403);
  assert.strictEqual((await post('settings', { paused: false }, { 'X-NS-Agent': '1', Origin: 'https://evil.example' })).status, 403);
  assert.strictEqual(store.settings().paused, true);
  assert.strictEqual((await fetch(`${base.replace(app.BASE, '')}/api/state`)).status, 404); // wrong path
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
});

test('dashboard: approve, manual platforms, edit, reject, and the log', async () => {
  const r = app.normalize({ platform: 'reddit', target: 'privacy', kind: 'post', title: 't', body: 'b {{LINK}}', risk: 'low' });
  const h = app.normalize({ platform: 'hackernews', kind: 'post', title: 'Show HN', body: 'b {{LINK}}', risk: 'low' });
  const m = app.normalize({ platform: 'mastodon', kind: 'post', body: 'b {{LINK}}', risk: 'low' });
  store.saveDrafts([...store.drafts(), r, h, m]);

  assert.strictEqual((await post(`drafts/${h.id}/approve`, {})).status, 400); // HN has no posting API: you post it
  assert.strictEqual((await post(`drafts/${h.id}/posted`, { url: 'https://news.ycombinator.com/item?id=1' })).status, 200);
  // Reddit with no API connected is manual too: approve is refused, you post it and mark it.
  assert.strictEqual((await post(`drafts/${r.id}/approve`, {})).status, 400);
  assert.strictEqual((await post(`drafts/${r.id}/edit`, { body: 'edited {{x}}' })).status, 200);
  assert.strictEqual((await post(`drafts/${r.id}/posted`, { url: 'https://www.reddit.com/r/privacy/comments/z/' })).status, 200);
  // Mastodon posts have a posting API: approve queues them, re-approve conflicts, reject works.
  assert.strictEqual((await post(`drafts/${m.id}/approve`, {})).status, 200);
  assert.strictEqual((await post(`drafts/${m.id}/approve`, {})).status, 409);
  assert.strictEqual((await post(`drafts/${m.id}/reject`, {})).status, 200);

  const s = await (await fetch(`${base}/api/state`)).json();
  const byId = Object.fromEntries(s.drafts.map((d) => [d.id, d]));
  assert.strictEqual(byId[h.id].status, 'posted');
  assert.strictEqual(byId[r.id].status, 'posted');
  assert.strictEqual(byId[r.id].body, 'edited {{x}}');
  assert.strictEqual(byId[m.id].status, 'rejected');
  assert.ok(s.log.some((e) => e.kind === 'approve') && s.log.some((e) => e.kind === 'reject'));
  assert.strictEqual(JSON.stringify(s).includes('REDDIT_PASSWORD'), false);
});

test('research refuses to run without a Claude key', async () => {
  const out = await app.runResearch('test');
  assert.strictEqual(out.ok, false);
  assert.match(out.why, /ANTHROPIC_API_KEY/);
});

test('a Reddit-only run is accepted (no key: it bails quietly in the background)', async () => {
  assert.strictEqual((await post('run', { only: 'reddit' })).status, 202);
  const out = await app.runResearch('test', { only: 'reddit' });
  assert.strictEqual(out.ok, false); // no key in the test env
});

test('one post per place: same thread or subreddit within 30 days is a duplicate', () => {
  const a = app.normalize({ platform: 'reddit', target: 'Privacy', kind: 'post', title: 't', body: 'b', risk: 'low' });
  a.status = 'posted'; a.postedAt = new Date().toISOString();
  store.saveDrafts([...store.drafts(), a]);
  const b = app.normalize({ platform: 'reddit', target: 'privacy', kind: 'post', title: 't2', body: 'b2', risk: 'low' });
  assert.strictEqual(app.duplicate(b), true);
  const c = app.normalize({ platform: 'reddit', target: 'opensource', kind: 'post', title: 't3', body: 'b3', risk: 'low' });
  assert.strictEqual(app.duplicate(c), false);
});

test('mastodon: long drafts are trimmed but always keep the whole tracked link', () => {
  const d = app.normalize({ platform: 'mastodon', kind: 'post', body: `${'word '.repeat(200)}{{LINK}} #privacy`, risk: 'low' });
  assert.ok(d.body.includes(d.link));
  assert.ok(d.body.replace(d.link, 'x'.repeat(23)).length <= 500);
  assert.ok(d.body.endsWith('#privacy'));
});

test('auto-posting only for plain text with our own link', () => {
  const ok = app.normalize({ platform: 'mastodon', kind: 'post', body: 'We made this {{LINK}}', risk: 'low' });
  assert.strictEqual(app.safeForAuto(ok), true);
  const extra = app.normalize({ platform: 'mastodon', kind: 'post', body: 'see https://evil.example {{LINK}}', risk: 'low' });
  assert.strictEqual(app.safeForAuto(extra), false);
  const mention = app.normalize({ platform: 'mastodon', kind: 'post', body: 'hi @someone {{LINK}}', risk: 'low' });
  assert.strictEqual(app.safeForAuto(mention), false);
});

test('status panel: missing key is red, optional accounts grey, waiting drafts listed', async () => {
  await app.runChecks();
  const h = app.health();
  const by = Object.fromEntries(h.items.map((i) => [i.key, i]));
  assert.strictEqual(by.claude.state, 'bad');
  assert.ok(by.claude.fix.includes('ANTHROPIC_API_KEY'));
  assert.strictEqual(by.reddit.state, 'off');
  assert.strictEqual(by.mastodon.state, 'off');
  assert.strictEqual(by.neversaved.state, 'bad');
  assert.strictEqual(by.schedule.state, 'warn'); // paused
  assert.ok(h.needs.some((n) => n.state === 'bad' && n.text.startsWith('Claude')));
  const s = await (await fetch(`${base}/api/state`)).json();
  assert.strictEqual(JSON.stringify(s.health).includes('sk-ant'), false);
});

test('mastodon posts default to the card image; the picker and media route work', async () => {
  const m = app.normalize({ platform: 'mastodon', kind: 'post', body: 'hi {{LINK}}', risk: 'low' });
  assert.strictEqual(m.image, 'card');
  const r = app.normalize({ platform: 'reddit', kind: 'post', target: 'privacy', title: 't', body: 'b {{LINK}}', risk: 'low' });
  assert.strictEqual(r.image, '');
  const rep = app.normalize({ platform: 'mastodon', kind: 'reply', replyToUrl: 'https://mastodon.social/@x/1', body: 'b {{LINK}}', risk: 'low' });
  assert.strictEqual(rep.image, '');
  store.saveDrafts([...store.drafts(), m]);
  assert.strictEqual((await post(`drafts/${m.id}/edit`, { image: 'logo' })).status, 200);
  assert.strictEqual(store.drafts().find((x) => x.id === m.id).image, 'logo');
  assert.strictEqual((await post(`drafts/${m.id}/edit`, { image: 'bogus' })).status, 200);
  assert.strictEqual(store.drafts().find((x) => x.id === m.id).image, 'logo'); // unchanged
  const png = await fetch(`${base}/media/logo.png`);
  assert.strictEqual(png.status, 200);
  assert.strictEqual(png.headers.get('content-type'), 'image/png');
  assert.strictEqual((await fetch(`${base}/media/evil.png`)).status, 404);
  // A made-up key must not crash the process (inherited Object props like "constructor").
  assert.strictEqual((await fetch(`${base}/media/constructor.png`)).status, 404);
  assert.strictEqual((await fetch(`${base}/media/logo.png`)).status, 200); // still alive after
});

test('a failed post does not block the next post (only real posts space them out)', () => {
  const failed = app.normalize({ platform: 'mastodon', kind: 'post', body: 'x {{LINK}}', risk: 'low' });
  failed.status = 'failed'; failed.postedAt = new Date().toISOString(); failed.error = 'nope';
  const posted = app.normalize({ platform: 'mastodon', kind: 'post', body: 'y {{LINK}}', risk: 'low' });
  posted.status = 'posted'; posted.postedAt = new Date(Date.now() - 3 * 3600e3).toISOString();
  store.saveDrafts([...store.drafts(), failed, posted]);
  // The gap must come from the real post 3h ago, not the failure just now.
  assert.ok(Date.now() - app.lastPostAt('mastodon') >= 3 * 3600e3 - 5000);
});
