'use strict';
// Small JSON storage in DATA_DIR. Every write goes to a temp file first, then a rename,
// so a crash never leaves a half-written file. Only the agent's own work is kept here:
// drafts, its action log, settings, and daily totals copied from NeverSaved's counters.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.AGENT_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const file = (name) => path.join(DATA_DIR, name);

function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return fallback; }
}
function exists(name) { return fs.existsSync(file(name)); }
function writeJson(name, value) {
  const tmp = file(`${name}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file(name));
}

const id = (n = 6) => crypto.randomBytes(n).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || id(n);

// ---------------------------------------------------------------- settings
const DEFAULT_SETTINGS = {
  paused: true,                 // starts paused: nothing runs until you press Resume
  researchEveryHours: 24,
  maxPendingDrafts: 12,
  monthlyBudgetUsd: 30,
  // "approve" = every post waits for you. "auto" = posts on its own, within the limits below.
  // Reddit is always "approve" (communities differ too much); Mastodon may be "auto" only
  // when the account is flagged as a bot on its profile.
  autonomy: { reddit: 'approve', mastodon: 'approve' },
  perDay: { reddit: 2, mastodon: 3 },
  minGapMinutes: { reddit: 180, mastodon: 120 },
  focus: '',                    // optional note from you to steer the next research run
  redditUser: '',               // your Reddit handle, so "post to your profile" links can point at it
};
function settings() {
  const s = readJson('settings.json', {});
  return {
    ...DEFAULT_SETTINGS, ...s,
    autonomy: { ...DEFAULT_SETTINGS.autonomy, ...(s.autonomy || {}), reddit: 'approve' },
    perDay: { ...DEFAULT_SETTINGS.perDay, ...(s.perDay || {}) },
    minGapMinutes: { ...DEFAULT_SETTINGS.minGapMinutes, ...(s.minGapMinutes || {}) },
  };
}
function saveSettings(patch) {
  const cur = settings();
  const next = { ...cur };
  if (typeof patch.paused === 'boolean') next.paused = patch.paused;
  const num = (v, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : undefined);
  const set = (k, v) => { if (v !== undefined) next[k] = v; };
  set('researchEveryHours', num(patch.researchEveryHours, 6, 168));
  set('maxPendingDrafts', num(patch.maxPendingDrafts, 1, 50));
  set('monthlyBudgetUsd', num(patch.monthlyBudgetUsd, 0, 1000));
  if (typeof patch.focus === 'string') next.focus = patch.focus.slice(0, 500);
  if (typeof patch.redditUser === 'string') next.redditUser = patch.redditUser.replace(/^\/?(u\/|user\/)?/i, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  if (patch.autonomy && ['approve', 'auto'].includes(patch.autonomy.mastodon)) {
    next.autonomy = { ...cur.autonomy, mastodon: patch.autonomy.mastodon, reddit: 'approve' };
  }
  for (const p of ['reddit', 'mastodon']) {
    if (patch.perDay && patch.perDay[p] !== undefined) next.perDay = { ...next.perDay, [p]: num(patch.perDay[p], 0, 10) };
    if (patch.minGapMinutes && patch.minGapMinutes[p] !== undefined) next.minGapMinutes = { ...next.minGapMinutes, [p]: num(patch.minGapMinutes[p], 30, 1440) };
  }
  writeJson('settings.json', next);
  return next;
}

// ---------------------------------------------------------------- drafts
// status: pending -> approved -> posted | failed ; or rejected. Manual platforms: pending -> posted (you mark it).
function drafts() { return readJson('drafts.json', []); }
function saveDrafts(list) {
  // Keep the newest 500, plus anything posted in the last 31 days (the duplicate guard needs those).
  const recent = Date.now() - 31 * 86400e3;
  const keep = new Set(list.slice(-500));
  writeJson('drafts.json', list.filter((d) => keep.has(d) || (d.postedAt && Date.parse(d.postedAt) > recent)));
}
function updateDraft(draftId, fn) {
  const list = drafts();
  const d = list.find((x) => x.id === draftId);
  if (!d) return null;
  fn(d);
  d.updatedAt = new Date().toISOString();
  saveDrafts(list);
  return d;
}

// ---------------------------------------------------------------- action log
function log(kind, msg, extra = {}) {
  const entry = { t: new Date().toISOString(), kind, msg: String(msg).slice(0, 1000), ...extra };
  try { if (fs.statSync(file('log.jsonl')).size > 2e6) fs.renameSync(file('log.jsonl'), file('log.old.jsonl')); } catch {}
  fs.appendFileSync(file('log.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600 });
  return entry;
}
function recentLog(n = 200) {
  try {
    const lines = fs.readFileSync(file('log.jsonl'), 'utf8').trim().split('\n');
    return lines.slice(-n).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// ---------------------------------------------------------------- spend (estimate)
function spend() { return readJson('spend.json', { months: {} }); }
function addSpend(usd, month) {
  const s = spend();
  s.months[month] = Math.round(((s.months[month] || 0) + usd) * 10000) / 10000;
  writeJson('spend.json', s);
}

module.exports = { DATA_DIR, exists, readJson, writeJson, id, settings, saveSettings, drafts, saveDrafts, updateDraft, log, recentLog, spend, addSpend };
