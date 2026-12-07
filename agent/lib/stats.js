'use strict';
// Copies NeverSaved's in-memory totals (visits, rooms opened, people let in; overall and per
// ?ref= tag) into daily buckets. NeverSaved resets its counters on restart, so this keeps the
// last reading and adds only the increase; a drop means a restart and the new value counts in full.
const store = require('./store');

const STATS_URL = process.env.NEVERSAVED_STATS_URL || ''; // e.g. http://127.0.0.1:8080/<secret>.json
const TZ = process.env.DISPLAY_TZ || 'Asia/Kuwait';

const dayKey = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

function delta(now, before) {
  const n = Number(now) || 0;
  const b = Number(before) || 0;
  return n >= b ? n - b : n;
}

function record(reading) {
  const saved = store.readJson('stats.json', null);
  if (!saved && store.exists('stats.json')) {
    // Damaged file: start over from this reading rather than count everything again.
    store.log('error', 'stats.json was unreadable; daily totals restart from now.');
    store.writeJson('stats.json', { last: { ...reading }, days: {}, live: null });
    return null;
  }
  const s = saved || { last: null, days: {}, live: null };
  const last = s.last || { visits: 0, rooms: 0, joins: 0, campaigns: {}, since: null };
  const restarted = last.since && reading.since !== last.since;
  const base = restarted ? { visits: 0, rooms: 0, joins: 0, campaigns: {} } : last;
  const day = (s.days[dayKey()] ||= { visits: 0, rooms: 0, joins: 0, campaigns: {} });
  for (const k of ['visits', 'rooms', 'joins']) day[k] += delta(reading[k], base[k]);
  for (const [tag, c] of Object.entries(reading.campaigns || {})) {
    const prev = (base.campaigns || {})[tag] || {};
    const cur = (day.campaigns[tag] ||= { visits: 0, rooms: 0 });
    cur.visits += delta(c.visits, prev.visits);
    cur.rooms += delta(c.rooms, prev.rooms);
  }
  s.last = { since: reading.since, visits: reading.visits, rooms: reading.rooms, joins: reading.joins, campaigns: reading.campaigns || {} };
  s.live = { at: new Date().toISOString(), peopleNow: reading.peopleNow, roomsNow: reading.roomsNow };
  // keep a year
  const keys = Object.keys(s.days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 366))) delete s.days[k];
  store.writeJson('stats.json', s);
  return s;
}

async function poll() {
  if (!STATS_URL) return null;
  const res = await fetch(STATS_URL, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`NeverSaved stats ${res.status}`);
  return record(await res.json());
}

// Totals per tag across all days (for the dashboard's "which post helped" column).
function byTag() {
  const s = store.readJson('stats.json', { days: {} });
  const out = {};
  for (const day of Object.values(s.days)) {
    for (const [tag, c] of Object.entries(day.campaigns || {})) {
      const o = (out[tag] ||= { visits: 0, rooms: 0 });
      o.visits += c.visits;
      o.rooms += c.rooms;
    }
  }
  return out;
}

module.exports = { poll, record, byTag, dayKey, TZ };
