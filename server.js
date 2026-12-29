'use strict';
/*
 * NeverSaved — anonymous, end-to-end encrypted, ephemeral chat rooms.
 *
 * What this server knows:   room ids, how many invites are left, random display names,
 *                           and encrypted blobs it relays but cannot read.
 * What it never knows:      the room key (it lives after the "#" in the link, which
 *                           browsers never send), or any message text.
 * What it stores on disk:   nothing. All state is in memory and is wiped on purge.
 * What it logs:             nothing about people (no IPs, no names, no messages).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

// ---------------------------------------------------------------- settings
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');
// Secret counter page, e.g. STATS_PATH=/9f2c...  Off unless set; must be long and random.
const STATS_PATH = /^\/[A-Za-z0-9_-]{24,128}$/.test(process.env.STATS_PATH || '') ? process.env.STATS_PATH : null;

// (The two env overrides exist only so the automated test can run in seconds.)
const EMPTY_PURGE_MS = Number(process.env.NEVERSAVED_PURGE_MS) || 5 * 60 * 1000; // wiped 5 min after the last person leaves
const RECONNECT_GRACE_MS = Number(process.env.NEVERSAVED_GRACE_MS) || 30 * 1000; // a dropped connection / refresh may come back within 30 s
const MAX_ROOM_LIFETIME_MS = 24 * 3600e3;  // hard ceiling: no room lives longer than 24 h
const JOIN_TIMEOUT_MS = 10 * 1000;         // a socket must join or resume within 10 s
const MIN_SEATS = 1;
const MAX_SEATS = 50;
const MAX_ROOMS = 5000;
const MAX_SOCKETS = 20000;               // backstop against WebSocket connection-exhaustion
const MAX_FRAME_BYTES = 1600 * 1024;     // big enough for one encrypted photo
const MAX_CIPHERTEXT_CHARS = 12000;      // text messages
const MAX_IMAGE_CHARS = 1500000;         // encrypted photo (~1.1 MB of image)
const IMAGE_GAP_MS = 1500;               // at most one photo every 1.5 s per person
const SLOW_READER_BYTES = 6 * 1024 * 1024; // skip photos for a connection with this much still unsent
const TTL_CHOICES = [0, 30, 60, 300];      // seconds before messages vanish on screen (0 = stay)
const LIFE_CHOICES = [0, 15, 60, 360];     // minutes until the room self-destructs (0 = 24 h maximum)
const MAX_SINGLE_LINKS = 20;               // one-time links per room
const CREATE_LIMIT = 20;                   // room creations per client per window
const CREATE_WINDOW_MS = 10 * 60 * 1000;
const MSG_PER_SECOND = 8;

// ---------------------------------------------------------------- state (memory only)
const rooms = new Map();    // roomId -> room
const invites = new Map();  // sha256(invite token) -> roomId
const owners = new Map();   // sha256(owner token)  -> roomId   (single use)
const tickets = new Map();  // sha256(resume ticket) -> { roomId, memberId }

const token = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('base64url');
const isToken = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(s);

// Rate-limit room creation without keeping IPs: key by a salted hash whose salt rotates.
let rateSalt = token(16);
let createCounts = new Map();
setInterval(() => { rateSalt = token(16); createCounts = new Map(); }, CREATE_WINDOW_MS).unref();

// ---------------------------------------------------------------- names
const ADJ = ['Silent', 'Hollow', 'Amber', 'Ashen', 'Veiled', 'Quiet', 'Pale', 'Cobalt', 'Hidden', 'Faint',
  'Drift', 'Static', 'Lunar', 'Umber', 'Frost', 'Velvet', 'Cipher', 'Null', 'Ghost', 'Ember', 'Dusk',
  'Onyx', 'Iron', 'Glass', 'Smoke', 'Rune', 'Shade', 'Mist', 'Slate', 'Ivory'];
const NOUN = ['Fox', 'Moth', 'Lynx', 'Raven', 'Heron', 'Wolf', 'Otter', 'Wren', 'Viper', 'Owl', 'Hare',
  'Crane', 'Mantis', 'Finch', 'Pike', 'Stag', 'Kite', 'Newt', 'Ibis', 'Jackal', 'Marten', 'Shrike',
  'Gecko', 'Lark', 'Badger', 'Cobra', 'Swift', 'Tern', 'Bison', 'Koi'];
const pick = (arr) => arr[crypto.randomInt(arr.length)];

function uniqueName(room) {
  const taken = new Set([...room.members.values()].map((m) => m.name));
  for (let i = 0; i < 200; i++) {
    const n = `${pick(ADJ)} ${pick(NOUN)}`;
    if (!taken.has(n)) return n;
  }
  return `Unknown ${crypto.randomInt(1000, 9999)}`;
}

// ---------------------------------------------------------------- room lifecycle
// Options:
//  single  – one separate one-time link per person (instead of one shared link with N uses)
//  approve – "knock to join": the host must let each person in
//  life    – minutes until the room self-destructs (0 = the normal 24 h maximum)
function createRoom({ seats, ttl, single = false, approve = false, life = 0 }) {
  const owner = token(32);    // 256-bit owner secret
  const lifeMs = life ? life * 60000 : MAX_ROOM_LIFETIME_MS;
  const room = {
    id: token(16),
    seatsLeft: seats,
    ttl,
    single,
    approve,
    endsAt: Date.now() + lifeMs,
    inviteHashes: [],
    ownerHash: sha(owner),
    members: new Map(),
    waiting: new Map(),        // knocks waiting for the host
    nextOrder: 0,
    leaderPid: null,
    purgeTimer: null,
    lifetimeTimer: null,
  };
  const codes = [];
  for (let i = 0; i < (single ? seats : 1); i++) {
    const code = token(32);    // 256-bit invite code
    const h = sha(code);
    codes.push(code);
    room.inviteHashes.push(h);
    invites.set(h, { roomId: room.id, slot: single ? i : null });
  }
  rooms.set(room.id, room);
  owners.set(room.ownerHash, room.id);
  room.lifetimeTimer = setTimeout(() => destroyRoom(room, 'lifetime'), lifeMs);
  schedulePurge(room); // if nobody ever enters, it still disappears
  return { owner, invites: codes, invite: codes[0] };
}

// Using an invite: shared links count down; one-time links stop working after one use.
function takeSeat(room, h) {
  room.seatsLeft -= 1;
  if (room.single || room.seatsLeft <= 0) invites.delete(h);
}
function giveSeatBack(room, h, ref) {
  if (!rooms.has(room.id) || !room.inviteHashes.includes(h)) return;
  room.seatsLeft += 1;
  invites.set(h, ref);
}

// ---------------------------------------------------------------- knock to join
const KNOCK_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_KNOCKS = 5;
const KNOCKS_PER_ADDRESS = 6; // per 10-minute window
let knockCounts = new Map();
setInterval(() => { knockCounts = new Map(); }, CREATE_WINDOW_MS).unref();
const ownerOf = (room) => [...room.members.values()].find((m) => m.isOwner) || null;
function notifyOwner(room, obj) {
  const o = ownerOf(room);
  if (o && o.ws) send(o.ws, obj);
}
function knock(room, ws, h, ref) {
  if (!ownerOf(room)) { giveSeatBack(room, h, ref); return fail(ws, 'nohost'); }
  // Stop one person filling the waiting list over and over: limit knocks per (hashed, rotating) address.
  const n = (knockCounts.get(ws.addrKey) || 0) + 1;
  knockCounts.set(ws.addrKey, n);
  if (n > KNOCKS_PER_ADDRESS || room.waiting.size >= MAX_KNOCKS) { giveSeatBack(room, h, ref); return fail(ws, 'busy'); }
  const wid = token(9);
  const w = { wid, ws, h, ref, timer: setTimeout(() => endKnock(room, wid, 'timeout'), KNOCK_TIMEOUT_MS) };
  room.waiting.set(wid, w);
  ws.waiting = { roomId: room.id, wid };
  send(ws, { type: 'waiting' });
  notifyOwner(room, { type: 'knock', wid, slot: ref.slot });
}
// Ends a knock without letting the person in. why: 'denied' | 'timeout' | 'nohost' | 'gone' (they left)
function endKnock(room, wid, why) {
  const w = room.waiting.get(wid);
  if (!w) return;
  clearTimeout(w.timer);
  room.waiting.delete(wid);
  giveSeatBack(room, w.h, w.ref);
  w.ws.waiting = null;
  if (why !== 'gone') fail(w.ws, why);
  notifyOwner(room, { type: 'knock-gone', wid });
}
function admitKnock(room, wid) {
  const w = room.waiting.get(wid);
  if (!w) return;
  clearTimeout(w.timer);
  room.waiting.delete(wid);
  w.ws.waiting = null;
  notifyOwner(room, { type: 'knock-gone', wid });
  if (w.ws.readyState !== 1) return giveSeatBack(room, w.h, w.ref);
  addMember(room, w.ws, false, w.ref.slot);
}
function onAdmit(ws, msg) {
  const { room, member } = lookup(ws);
  if (!room || !member.isOwner) return send(ws, { type: 'error', code: 'forbidden' });
  if (typeof msg.wid !== 'string') return;
  if (msg.ok === true) admitKnock(room, msg.wid);
  else endKnock(room, msg.wid, 'denied');
}
// The host cancels a link. For a shared link that closes it for everyone still to come.
function onRevoke(ws, msg) {
  const { room, member } = lookup(ws);
  if (!room || !member.isOwner || !isToken(msg.invite)) return;
  const h = sha(msg.invite);
  if (!room.inviteHashes.includes(h)) return;
  room.inviteHashes = room.inviteHashes.filter((x) => x !== h);
  if (invites.delete(h)) room.seatsLeft = room.single ? Math.max(0, room.seatsLeft - 1) : 0;
  for (const w of [...room.waiting.values()]) if (w.h === h) endKnock(room, w.wid, 'denied');
  send(ws, { type: 'revoked', ...roomCounts(room) });
}

function schedulePurge(room) {
  clearTimeout(room.purgeTimer);
  room.purgeTimer = setTimeout(() => destroyRoom(room, 'expired'), EMPTY_PURGE_MS);
}

function destroyRoom(room, reason) {
  if (!rooms.has(room.id)) return;
  rooms.delete(room.id);
  for (const h of room.inviteHashes) invites.delete(h);
  if (room.ownerHash) owners.delete(room.ownerHash);
  clearTimeout(room.purgeTimer);
  clearTimeout(room.lifetimeTimer);
  for (const w of room.waiting.values()) {
    clearTimeout(w.timer);
    w.ws.waiting = null;
    send(w.ws, { type: 'end', reason });
    w.ws.close(4000, reason);
  }
  room.waiting.clear();
  for (const m of room.members.values()) {
    clearTimeout(m.awayTimer);
    forgetTickets(m);
    if (m.ws) {
      send(m.ws, { type: 'end', reason });
      m.ws.member = null;
      m.ws.close(4000, reason);
    }
  }
  room.members.clear();
  room.seatsLeft = 0;
}

function addMember(room, ws, isOwner, slot = null) {
  if (!isOwner) totals.joins++; // a person let in (after the host's OK, when knocking is on)
  clearTimeout(room.purgeTimer);
  room.purgeTimer = null;
  // Name colour: the first of 8 colours nobody in the room is using, so people look different.
  const usedColors = new Set([...room.members.values()].map((m) => m.color));
  const color = [0, 1, 2, 3, 4, 5, 6, 7].find((c) => !usedColors.has(c)) ?? crypto.randomInt(8);
  const member = {
    id: token(12), pid: token(9), order: room.nextOrder++, name: uniqueName(room), color, ws, isOwner,
    kx: null, slot, ticketHash: null, prevTicketHash: null, awayTimer: null,
  };
  room.members.set(member.id, member);
  ws.member = { roomId: room.id, memberId: member.id };
  sendJoined(room, member, false);
  broadcast(room, { type: 'presence', event: 'join', ...publicMember(member), slot, ...roomCounts(room) }, member.id);
  return member;
}

// What other members may know about someone: a public id, name, colour, host flag, and their sealed public key.
const publicMember = (m) => ({ pid: m.pid, name: m.name, c: m.color, owner: m.isOwner, kx: m.kx });

// The "leader" makes and hands out each new message key: the host if connected, else whoever has been here longest.
// Only members that are connected and have shared a public key can lead.
function leaderOf(room) {
  let best = null;
  for (const m of room.members.values()) {
    if (!m.ws || !m.kx) continue;
    if (m.isOwner) return m;
    if (!best || m.order < best.order) best = m;
  }
  return best;
}
function updateLeader(room) {
  const l = leaderOf(room);
  const pid = l ? l.pid : null;
  if (pid !== room.leaderPid) {
    room.leaderPid = pid;
    broadcast(room, { type: 'leader', pid });
  }
}

function forgetTickets(member) {
  tickets.delete(member.ticketHash);
  tickets.delete(member.prevTicketHash);
}

function sendJoined(room, member, resumed) {
  // Keep the previous ticket valid too: if this "joined" reply is lost on a flaky network,
  // the client can still resume with the ticket it already has.
  if (member.prevTicketHash) tickets.delete(member.prevTicketHash);
  member.prevTicketHash = member.ticketHash;
  const ticket = token(32);
  member.ticketHash = sha(ticket);
  tickets.set(member.ticketHash, { roomId: room.id, memberId: member.id });
  send(member.ws, {
    type: 'joined',
    resumed,
    name: member.name,
    pid: member.pid,
    owner: member.isOwner,
    ttl: room.ttl,
    ticket,
    leader: room.leaderPid,
    members: [...room.members.values()].map(publicMember),
    endsIn: room.endsAt - Date.now(),
    approve: room.approve,
    knocks: member.isOwner ? [...room.waiting.values()].map((w) => ({ wid: w.wid, slot: w.ref.slot })) : [],
    ...roomCounts(room),
  });
}

function removeMember(room, member, why) {
  clearTimeout(member.awayTimer);
  forgetTickets(member);
  room.members.delete(member.id);
  if (member.ws) member.ws.member = null;
  broadcast(room, { type: 'presence', event: why === 'dropped' ? 'drop' : 'leave', pid: member.pid, name: member.name, ...roomCounts(room) });
  updateLeader(room);
  // With the host gone for good, nobody can answer knocks any more.
  if (member.isOwner) for (const w of [...room.waiting.values()]) endKnock(room, w.wid, 'nohost');
  if (room.members.size === 0) schedulePurge(room);
}

const roomCounts = (room) => ({ count: room.members.size, seatsLeft: room.seatsLeft });

// ---------------------------------------------------------------- socket helpers
function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj, exceptId, maxBuffered) {
  const data = JSON.stringify(obj);
  for (const m of room.members.values()) {
    if (m.id === exceptId || !m.ws || m.ws.readyState !== 1) continue;
    if (maxBuffered && m.ws.bufferedAmount > maxBuffered) continue;
    m.ws.send(data);
  }
}
function lookup(ws) {
  if (!ws.member) return {};
  const room = rooms.get(ws.member.roomId);
  const member = room && room.members.get(ws.member.memberId);
  return member && member.ws === ws ? { room, member } : {};
}
function fail(ws, code) {
  send(ws, { type: 'error', code });
  ws.close(4001, code);
}

// ---------------------------------------------------------------- message handlers
function onJoin(ws, msg) {
  let room;
  let isOwner = false;
  if (isToken(msg.owner)) {
    const h = sha(msg.owner);
    room = rooms.get(owners.get(h));
    if (!room) return fail(ws, 'gone');
    owners.delete(h);           // the owner secret works exactly once
    room.ownerHash = null;
    isOwner = true;
  } else if (isToken(msg.invite)) {
    const h = sha(msg.invite);
    const ref = invites.get(h);
    room = ref && rooms.get(ref.roomId);
    if (!room || room.seatsLeft <= 0) return fail(ws, 'gone');
    takeSeat(room, h);          // burns a seat, even for the same person or IP
    if (room.approve) return knock(room, ws, h, ref); // the seat is given back if the host says no
    return addMember(room, ws, false, ref.slot);
  } else {
    return fail(ws, 'bad');
  }
  addMember(room, ws, isOwner);
}

function onResume(ws, msg) {
  if (!isToken(msg.ticket)) return fail(ws, 'bad');
  const ref = tickets.get(sha(msg.ticket));
  const room = ref && rooms.get(ref.roomId);
  const member = room && room.members.get(ref.memberId);
  if (!member) return fail(ws, 'left');
  clearTimeout(member.awayTimer);
  member.awayTimer = null;
  if (member.ws && member.ws !== ws) {
    send(member.ws, { type: 'end', reason: 'moved' });
    member.ws.member = null;
    member.ws.close(4002, 'moved');
  }
  member.ws = ws;
  member.kx = null; // a returning device sends a fresh public key
  ws.member = { roomId: room.id, memberId: member.id };
  updateLeader(room); // without a key it can't lead; leadership comes back once it shares a new one
  sendJoined(room, member, true);
}

// A member's public key, sealed with the room link key (the server can't read or forge it).
function onKx(ws, msg) {
  const { room, member } = lookup(ws);
  if (!room) return;
  if (typeof msg.iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(msg.iv)) return;
  if (typeof msg.ct !== 'string' || msg.ct.length > 1000 || !/^[A-Za-z0-9_-]+$/.test(msg.ct)) return;
  const now = Date.now();
  if (now - (ws.lastKx || 0) < 1000) return; // a key is shared once per (re)connection, not in a loop
  ws.lastKx = now;
  member.kx = { iv: msg.iv, ct: msg.ct };
  broadcast(room, { type: 'kx', pid: member.pid, kx: member.kx }, member.id);
  updateLeader(room);
  // If this member already leads (e.g. reopened the tab), nudge it to hand out a fresh key.
  if (room.leaderPid === member.pid) send(ws, { type: 'leader', pid: member.pid });
}

// A new message key, wrapped separately for each member. Only the current leader may send one.
function onEpoch(ws, msg) {
  const { room, member } = lookup(ws);
  if (!room || member.pid !== room.leaderPid) return;
  const now = Date.now();
  if (now - (ws.lastEpoch || 0) < 100) return;
  ws.lastEpoch = now;
  if (!EPOCH_ID.test(msg.e || '') || !msg.wraps || typeof msg.wraps !== 'object') return;
  const pids = new Set([...room.members.values()].map((m) => m.pid));
  const wraps = {};
  for (const [pid, w] of Object.entries(msg.wraps)) {
    if (!pids.has(pid) || !w || typeof w.iv !== 'string' || typeof w.ct !== 'string') continue;
    if (!/^[A-Za-z0-9_-]{16}$/.test(w.iv) || !/^[A-Za-z0-9_-]{20,80}$/.test(w.ct)) continue;
    wraps[pid] = { iv: w.iv, ct: w.ct };
  }
  broadcast(room, { type: 'epoch', from: member.pid, e: msg.e, wraps });
}
const EPOCH_ID = /^[A-Za-z0-9_-]{8,24}$/;

function onMessage(ws, msg) {
  const { room, member } = lookup(ws);
  if (!room) return;
  const now = Date.now();
  if (now - ws.rateStart > 1000) { ws.rateStart = now; ws.rateCount = 0; }
  if (++ws.rateCount > MSG_PER_SECOND) return send(ws, { type: 'error', code: 'slow' });
  if (typeof msg.iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(msg.iv)) return;
  if (typeof msg.ct !== 'string' || msg.ct.length > MAX_CIPHERTEXT_CHARS || !/^[A-Za-z0-9_-]+$/.test(msg.ct)) {
    return send(ws, { type: 'error', code: 'big' });
  }
  const e = EPOCH_ID.test(msg.e || '') ? msg.e : undefined;
  broadcast(room, { type: 'msg', id: token(9), from: member.name, pid: member.pid, c: member.color, e, iv: msg.iv, ct: msg.ct });
}

// Photos: encrypted in the sender's browser (the server can't see them), relayed once, never stored.
function onImage(ws, msg) {
  const { room, member } = lookup(ws);
  if (!room) return;
  const now = Date.now();
  // Every attempt counts, valid or not, so junk frames can't be fired at full speed.
  if (now - (ws.lastImage || 0) < IMAGE_GAP_MS) return send(ws, { type: 'error', code: 'slow' });
  ws.lastImage = now;
  if (typeof msg.iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(msg.iv)) return;
  if (typeof msg.ct !== 'string' || msg.ct.length > MAX_IMAGE_CHARS || !/^[A-Za-z0-9_-]+$/.test(msg.ct)) {
    return send(ws, { type: 'error', code: 'big' });
  }
  // Skip anyone whose connection is already far behind, rather than piling photos up in memory.
  const e = EPOCH_ID.test(msg.e || '') ? msg.e : undefined;
  broadcast(room, { type: 'img', id: token(9), from: member.name, pid: member.pid, c: member.color, e, iv: msg.iv, ct: msg.ct }, null, SLOW_READER_BYTES);
}

function onLeave(ws) {
  const { room, member } = lookup(ws);
  if (!room) return ws.close(1000);
  removeMember(room, member, 'left');
  ws.close(1000, 'left');
}

function onDestroy(ws) {
  const { room, member } = lookup(ws);
  if (!room || !member.isOwner) return send(ws, { type: 'error', code: 'forbidden' });
  destroyRoom(room, 'destroyed');
}

function onClose(ws) {
  const { room, member } = lookup(ws);
  if (!room) return;
  member.ws = null;
  ws.member = null;
  updateLeader(room); // a disconnected leader can't hand out keys
  member.awayTimer = setTimeout(() => {
    if (rooms.has(room.id) && room.members.get(member.id) === member && !member.ws) {
      removeMember(room, member, 'dropped');
    }
  }, RECONNECT_GRACE_MS);
}

// ---------------------------------------------------------------- static files
const PUB = path.join(__dirname, 'public');
const STATIC = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/mode.js': ['mode.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/qr.js': ['qr.js', 'text/javascript; charset=utf-8'],
  '/jsqr.js': ['jsqr.js', 'text/javascript; charset=utf-8'], // QR decoder (jsQR, Apache-2.0), loaded only to scan
  '/pages.css': ['pages.css', 'text/css; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/icon-maskable-512.png': ['icon-maskable-512.png', 'image/png'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/og.png': ['og.png', 'image/png'],
};
const files = {};
for (const [route, [file]] of Object.entries(STATIC)) {
  const p = path.join(PUB, file);
  if (fs.existsSync(p)) files[route] = fs.readFileSync(p);
}
const indexTemplate = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
// On your own computer (not production), re-read page files on each request so design edits show on refresh.
const DEV = process.env.NODE_ENV !== 'production';
function readPublic(file) {
  try { return fs.readFileSync(path.join(PUB, file)); } catch { return null; }
}

// ---------------------------------------------------------------- code fingerprints (/verify) + integrity locks
// Every script and stylesheet tag gets an integrity hash, so the browser refuses a file that was altered.
// /verify lists the SHA-256 of each file and one short "release code" anyone can compare with the published source.
const LOCKED = ['mode.js', 'i18n.js', 'qr.js', 'app.js', 'style.css', 'pages.css', 'jsqr.js'];
const PAGES = { '/how': 'how.html', '/transparency': 'transparency.html' };
let fingerprintCache = null;
function fingerprints() {
  if (fingerprintCache && !DEV) return fingerprintCache;
  const out = { files: [], sri: {} };
  for (const f of [...LOCKED, 'index.html', 'how.html', 'transparency.html']) {
    const buf = readPublic(f);
    if (!buf) continue;
    out.files.push({ name: f, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
    if (LOCKED.includes(f)) out.sri[f] = 'sha384-' + crypto.createHash('sha384').update(buf).digest('base64');
  }
  out.files.push({ name: 'server.js', sha256: crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex') });
  const all = crypto.createHash('sha256').update(out.files.map((x) => `${x.name}:${x.sha256}`).join('\n')).digest('hex').toUpperCase();
  out.release = `NS-${all.slice(0, 4)}-${all.slice(4, 8)}-${all.slice(8, 12)}`;
  fingerprintCache = out;
  return out;
}
function lockAssets(html) {
  const { sri } = fingerprints();
  return html
    .replace(/(<(?:script src|link rel="stylesheet" href)="\/([a-z0-9.]+)")/g, (m, tag, file) => (sri[file] ? `${tag} integrity="${sri[file]}"` : m))
    // The QR decoder is loaded on demand; the page carries its lock so the browser still checks it.
    .replace('{{SRI_JSQR}}', sri['jsqr.js'] || '');
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function verifyPage() {
  const fp = fingerprints();
  const rows = fp.files.map((f) => `<tr><td><code>${esc(f.name)}</code></td><td><code class="hash">${esc(f.sha256)}</code></td></tr>`).join('');
  return lockAssets(`<!doctype html>
<html lang="en" data-theme="ghost"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title data-i18n="verify.t">Verify the code · NeverSaved</title>
<script src="/mode.js"></script><script src="/i18n.js"></script><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/pages.css"><link rel="icon" href="/icon.svg" type="image/svg+xml"></head>
<body><main id="app" class="page">
<header class="brand"><a href="/" class="wordmark">NeverSaved</a><span class="lang-switch" data-lang-switch role="group" aria-label="Language"></span></header>
<h1 data-i18n="verify.title">Verify the code</h1>
<p class="lede" data-i18n="verify.lede">With any encrypted website you are trusting the code it sends you. These fingerprints let anyone check that what this server sends is exactly the published code, unchanged.</p>
<p class="release"><span data-i18n="verify.release">Release code</span> <strong>${esc(fp.release)}</strong></p>
<h2 data-i18n="verify.how">How to check</h2>
<ol>
<li data-i18n="verify.s1">Compare the release code above with the one listed for this version in the published source code.</li>
<li><span data-i18n="verify.s2a">Or download the source, run</span> <code>npm run fingerprint</code><span data-i18n="verify.s2b">, and compare each line below.</span></li>
<li data-i18n="verify.s3">Your browser also checks every script and style file against a lock in the page and refuses to run anything that was changed.</li>
<li data-i18n="verify.s4">Important: this page comes from the same server, so a dishonest server could show matching fake numbers. The check only means something when you compare with the release code published somewhere else, such as the public source code.</li>
</ol>
<div class="table-wrap"><table class="hashes"><thead><tr><th data-i18n="verify.file">File</th><th>SHA-256</th></tr></thead><tbody>${rows}</tbody></table></div>
<p><a href="/how" data-i18n="nav.how">How it works</a> · <a href="/transparency" data-i18n="nav.transparency">Transparency</a> · <a href="/" data-i18n="nav.home">Open a room</a></p>
</main></body></html>`);
}

function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:", // blob: = photos decrypted in the browser
    "media-src blob:",            // voice notes decrypted in the browser
    "worker-src 'self'",          // install-as-app helper
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '));
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  // Microphone (voice notes) and camera (QR scanning) only for this site, only when asked; location never.
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), interest-cohort=()');
  res.setHeader('Cache-Control', 'no-store');
  if (PUBLIC_ORIGIN.startsWith('https://')) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  }
}

function originFor(req) {
  if (PUBLIC_ORIGIN) return PUBLIC_ORIGIN;
  const host = String(req.headers.host || `localhost:${PORT}`).replace(/[^A-Za-z0-9.:\-\[\]]/g, '');
  return `http://${host}`;
}

function peopleNow() {
  let n = 0;
  for (const room of rooms.values()) n += room.members.size;
  return n;
}
// ---------------------------------------------------------------- campaign counters
// Totals only, per "?ref=" tag on the landing link (e.g. /?ref=reddit-privacy). In memory, reset
// on restart. No addresses, no cookies, no timestamps per visit, nothing tied to a person or room.
// Tags look like "rd-k3f9a" (rd/ma/hn/ph = the agent's platforms, x = your own links).
const REF_RE = /^(rd|ma|hn|ph|x)-[a-z0-9]{1,16}$/;
const MAX_REFS = 1000;
const campaigns = new Map(); // tag -> { visits, rooms }
const totals = { since: new Date().toISOString(), visits: 0, rooms: 0, joins: 0 };
function countRef(v, field) {
  const t = String(v || '').toLowerCase();
  if (!REF_RE.test(t)) return;
  if (!campaigns.has(t)) {
    if (campaigns.size >= MAX_REFS) {
      // Full (someone made up lots of tags): drop the least-visited tag that never led to a room.
      let low = null;
      for (const [k, c] of campaigns) if (c.rooms === 0 && (!low || c.visits < campaigns.get(low).visits)) low = k;
      if (!low) return;
      campaigns.delete(low);
    }
    campaigns.set(t, { visits: 0, rooms: 0 });
  }
  campaigns.get(t)[field]++;
}
function campaignStats() {
  return { ...totals, peopleNow: peopleNow(), roomsNow: rooms.size, campaigns: Object.fromEntries(campaigns) };
}

function roundedPeople(n) {
  if (n < 10) return 0;
  if (n < 100) return Math.floor(n / 10) * 10;
  if (n < 1000) return Math.floor(n / 50) * 50;
  return Math.floor(n / 100) * 100;
}

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function handleCreate(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: 'origin' });
  const key = sha(rateSalt + clientAddr(req));
  const n = (createCounts.get(key) || 0) + 1;
  createCounts.set(key, n);
  if (n > CREATE_LIMIT) return json(res, 429, { error: 'slow' });
  if (rooms.size >= MAX_ROOMS) return json(res, 503, { error: 'full' });

  req.on('error', () => {}); // a client that aborts mid-request must not throw
  let body = '';
  req.on('data', (c) => {
    body += c;
    if (body.length > 1024) req.destroy();
  });
  req.on('end', () => {
    let input;
    try { input = JSON.parse(body || '{}'); } catch { return json(res, 400, { error: 'bad' }); }
    if (!input || typeof input !== 'object') return json(res, 400, { error: 'bad' });
    const seats = Number(input.seats);
    const ttl = Number(input.ttl);
    const single = input.mode === 'single';
    const approve = input.approve === true;
    const life = Number(input.life || 0);
    if (!Number.isInteger(seats) || seats < MIN_SEATS || seats > (single ? MAX_SINGLE_LINKS : MAX_SEATS)) return json(res, 400, { error: 'seats' });
    if (!TTL_CHOICES.includes(ttl)) return json(res, 400, { error: 'ttl' });
    if (!LIFE_CHOICES.includes(life)) return json(res, 400, { error: 'life' });
    totals.rooms++;
    countRef(input.ref, 'rooms');
    json(res, 201, createRoom({ seats, ttl, single, approve, life }));
  });
}

function pathOf(req) {
  try { return new URL(req.url, 'http://x').pathname; } catch { return null; }
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (PUBLIC_ORIGIN) return origin === PUBLIC_ORIGIN;
  // Without PUBLIC_ORIGIN, only local development is allowed (blocks DNS-rebinding tricks).
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && u.host === req.headers.host && LOCAL_HOST.test(u.host);
  } catch { return false; }
}

// Behind a reverse proxy every request comes from 127.0.0.1, so take the client address the
// proxy appended (the last X-Forwarded-For entry). Only used, hashed, for the creation rate limit.
function clientAddr(req) {
  if (process.env.TRUST_PROXY === '1') {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress || '';
}

const server = http.createServer((req, res) => {
  securityHeaders(res);
  const p = pathOf(req);
  if (p === null) { res.writeHead(400); return res.end(); }

  if (req.method === 'POST' && p === '/api/rooms') return handleCreate(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }

  if (p === '/' || /^\/j\/[A-Za-z0-9_-]{32,128}$/.test(p)) {
    if (p === '/' && req.method === 'GET') {
      totals.visits++;
      try { countRef(new URL(req.url, 'http://x').searchParams.get('ref'), 'visits'); } catch {}
    }
    // Opening a link never burns an invite (so link-preview bots are harmless). Only "Join" does.
    const html = lockAssets((DEV ? readPublic('index.html').toString('utf8') : indexTemplate).replaceAll('{{ORIGIN}}', originFor(req)));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : html);
  }
  if (p === '/api/pulse') {
    // Public, rounded count, so one person joining or leaving is rarely visible. 0 means "hide it".
    return json(res, 200, { n: roundedPeople(peopleNow()) });
  }
  if (PAGES[p] || p === '/verify') {
    const page = p === '/verify' ? verifyPage() : lockAssets(String(readPublic(PAGES[p]) || ''));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : page);
  }
  if (STATS_PATH && p === STATS_PATH + '.json') {
    // Same secret path, machine-readable: totals and per-campaign counts (used by the promo agent).
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return json(res, 200, campaignStats());
  }
  if (STATS_PATH && p === STATS_PATH) {
    // Just one number: people in rooms right now. No names, no rooms, no history.
    const people = peopleNow();
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><meta name="robots" content="noindex"><meta http-equiv="refresh" content="10"><title>.</title><h1>${people}</h1>`);
  }
  const file = DEV && STATIC[p] ? readPublic(STATIC[p][0]) : files[p];
  if (file) {
    res.writeHead(200, { 'Content-Type': STATIC[p][1] });
    return res.end(req.method === 'HEAD' ? undefined : file);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Nothing here.');
});

// ---------------------------------------------------------------- websocket
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  if (pathOf(req) !== '/ws' || !sameOrigin(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return socket.destroy();
  }
  if (wss.clients.size >= MAX_SOCKETS) { // refuse new sockets past the cap instead of exhausting memory/FDs
    socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.addrKey = sha(rateSalt + clientAddr(req)); // hashed with a rotating salt; the address itself isn't kept
    wss.emit('connection', ws);
  });
});

wss.on('connection', (ws) => {
  ws.member = null;
  ws.alive = true;
  ws.rateStart = Date.now();
  ws.rateCount = 0;
  const joinTimer = setTimeout(() => { if (!ws.member && !ws.waiting) ws.close(4003, 'timeout'); }, JOIN_TIMEOUT_MS);

  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let msg;
    try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (ws.waiting) return; // knocking: nothing to do but wait for the host
    if (!ws.member) {
      if (msg.type === 'join') onJoin(ws, msg);
      else if (msg.type === 'resume') onResume(ws, msg);
      else fail(ws, 'bad');
      if (ws.member || ws.waiting) clearTimeout(joinTimer);
      return;
    }
    if (msg.type === 'msg') onMessage(ws, msg);
    else if (msg.type === 'img') onImage(ws, msg);
    else if (msg.type === 'kx') onKx(ws, msg);
    else if (msg.type === 'epoch') onEpoch(ws, msg);
    else if (msg.type === 'admit') onAdmit(ws, msg);
    else if (msg.type === 'revoke') onRevoke(ws, msg);
    else if (msg.type === 'leave') onLeave(ws);
    else if (msg.type === 'destroy') onDestroy(ws);
  });
  ws.on('close', () => {
    clearTimeout(joinTimer);
    if (ws.waiting) {
      const room = rooms.get(ws.waiting.roomId);
      if (room) endKnock(room, ws.waiting.wid, 'gone');
    }
    onClose(ws);
  });
  ws.on('error', () => {});
});

// Drop dead connections so the 30 s grace / 5 min purge clocks start on time.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 20000).unref();

// Slowloris hardening: bound how long the headers, then the whole request, may take to arrive.
// Malformed requests are left to Node's default clientError handling, which already replies with a
// minimal 400/408/431 (no internal detail) and destroys the socket — stronger than a custom half-close.
server.headersTimeout = 15000;
server.requestTimeout = 20000;

server.listen(PORT, HOST, () => {
  // The only thing this server ever prints.
  console.log(`NeverSaved listening on http://${HOST}:${PORT}`);
});
