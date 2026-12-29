'use strict';
// NeverSaved promotion agent: researches where NeverSaved honestly fits, drafts posts for the
// official accounts, and (after your approval, or on its own only where you allowed it) posts
// them within daily limits. Private dashboard on 127.0.0.1; Caddy adds a password and a secret path.
const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./lib/store');
const stats = require('./lib/stats');
const brain = require('./lib/brain');
const connectors = require('./lib/connectors');

const PORT = Number(process.env.AGENT_PORT) || 8090;
const HOST = '127.0.0.1';
const BASE_OK = /^\/[A-Za-z0-9_-]{16,128}$/.test(process.env.AGENT_BASE_PATH || '');
const BASE = BASE_OK ? process.env.AGENT_BASE_PATH : '/agent';
if (!BASE_OK && process.env.NODE_ENV === 'production') {
  console.error('AGENT_BASE_PATH must be a long random path (see deploy/agent-setup.sh).');
  process.exit(1);
}
const MASTODON_MAX = 500;
const PREFIX = { reddit: 'rd', mastodon: 'ma', hackernews: 'hn', producthunt: 'ph' };
const AUTO_PLATFORMS = ['reddit', 'mastodon'];

// ---------------------------------------------------------------- research run
let running = false;
const month = () => stats.dayKey().slice(0, 7);

function historyText() {
  return store.drafts().filter((d) => d.status !== 'rejected').slice(-40)
    .map((d) => `- ${d.platform}${d.target ? ' r/' + d.target : ''} ${d.kind}${d.replyToUrl ? ' ' + d.replyToUrl : ''}: ${d.title || d.body.slice(0, 80)}`)
    .join('\n');
}

function normalize(raw) {
  const platform = PREFIX[raw.platform] ? raw.platform : null;
  if (!platform || typeof raw.body !== 'string' || !raw.body.trim()) return null;
  const id = store.id();
  const ref = `${PREFIX[platform]}-${id}`;
  const link = `${brain.SITE}/?ref=${ref}`;
  let body = raw.body.trim().slice(0, 10000);
  if (!body.includes('{{LINK}}')) body = `${body}\n\n{{LINK}}`;
  body = body.replace('{{LINK}}', '\u0000').replaceAll('{{LINK}}', '');
  if (platform === 'mastodon') {
    // Mastodon counts any link as 23 characters; keep the whole link and trim the words instead.
    const room = MASTODON_MAX - 23;
    const [before, after] = body.split('\u0000');
    if (before.length + after.length > room) {
      const cut = before.slice(0, Math.max(0, room - after.length - 2)).replace(/\s+\S*$/, '');
      body = `${cut}… \u0000${after}`;
    }
  }
  body = body.replace('\u0000', link);
  const kind = raw.kind === 'reply' ? 'reply' : 'post';
  const replyToUrl = /^https:\/\//.test(raw.replyToUrl || '') ? raw.replyToUrl.slice(0, 500) : '';
  if (kind === 'reply' && !replyToUrl) return null;
  return {
    id, ref, link, platform, kind, replyToUrl,
    target: String(raw.target || '').replace(/^\/?r\//, '').slice(0, 40),
    title: String(raw.title || '').slice(0, 300),
    body,
    rationale: String(raw.rationale || '').slice(0, 2000),
    rulesCheck: String(raw.rulesCheck || '').slice(0, 2000),
    risk: ['low', 'medium', 'high'].includes(raw.risk) ? raw.risk : 'medium',
    sources: (Array.isArray(raw.sources) ? raw.sources : []).filter((s) => /^https:\/\//.test(s)).slice(0, 8),
    // Mastodon posts carry the "Let's chat" card by default; you can switch to the bare logo or none.
    image: platform === 'mastodon' && kind === 'post' ? (connectors.IMAGE_KEYS.includes(raw.image) ? raw.image : 'card') : '',
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
}

// Auto-posting only for plain text with our own link: no other links, no @mentions,
// nothing that a page the model read could have slipped in to reach people.
function safeForAuto(d) {
  const links = d.body.match(/https?:\/\/\S+/g) || [];
  return links.length === 1 && links[0] === d.link && !/@\w/.test(d.body) && d.body.length <= MASTODON_MAX;
}

async function runResearch(trigger, opts = {}) {
  const only = Object.hasOwn(PREFIX, opts.only) ? opts.only : null; // a platform-focused run (e.g. Reddit only)
  if (running) return { ok: false, why: 'A run is already going.' };
  const s = store.settings();
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, why: 'No ANTHROPIC_API_KEY in the secrets file.' };
  const spent = store.spend().months[month()] || 0;
  if (spent >= s.monthlyBudgetUsd) {
    store.log('budget', `Skipped research: this month's estimate $${spent.toFixed(2)} reached the $${s.monthlyBudgetUsd} budget.`);
    return { ok: false, why: 'Monthly budget reached.' };
  }
  const pending = store.drafts().filter((d) => d.status === 'pending').length;
  const room = s.maxPendingDrafts - pending;
  if (room <= 0) {
    store.log('research', 'Skipped research: the approval queue is full.');
    return { ok: false, why: 'Approval queue is full. Approve or reject some drafts first.' };
  }
  running = true;
  store.log('research', `Research started (${trigger}${only ? ', ' + only + ' only' : ''}).`);
  const meter = { usd: 0 };
  try {
    const r = await brain.research({ focus: s.focus, history: historyText(), today: stats.dayKey(), only, meter });
    if (!r.notes) throw new Error('No research notes came back.');
    const d = await brain.draft({ notes: r.notes, max: Math.min(room, 6), only, meter });
    let fresh = d.drafts.map(normalize).filter(Boolean);
    if (only) fresh = fresh.filter((x) => x.platform === only); // keep a focused run on-topic
    // A Reddit-only run must always hand you something: if nothing passed, fall back to a safe
    // intro you can post to your own profile (always allowed) while you pick a subreddit.
    if (only === 'reddit' && fresh.length === 0) {
      const safe = normalize({
        platform: 'reddit', kind: 'post', target: '',
        title: 'NeverSaved: a no-account browser chat that keeps nothing',
        body: `I help build NeverSaved, a free, open-source browser chat. No account, no app: you open a room, share a link, and it's gone when everyone leaves. Messages, photos and voice notes are end-to-end encrypted in your browser — the server only relays scrambled data and wipes rooms from memory 5 minutes after the last person leaves.

Honest limits: it's new and not audited, it can't stop screenshots, and everyone in a room has to trust each other. For ongoing chats with saved contacts, Signal is a better fit.

Open source (AGPL-3.0): {{LINK}}`,
        rationale: 'Safe default: post this to your own Reddit profile (always allowed) while you get a feel for which subreddits fit. To post in a subreddit, read its self-promotion rule first.',
        rulesCheck: 'Your own profile always allows this. For a subreddit, check the sidebar/rules for self-promotion before posting (r/privacy, r/privacytoolsIO, r/opensource are worth a look — many only allow maker posts in a weekly thread).',
        risk: 'low', sources: [],
      });
      if (safe) fresh = [safe];
    }
    const autoMasto = s.autonomy.mastodon === 'auto' && connectors.configured().mastodon && (await connectors.mastodonIsBot().catch(() => false));
    for (const x of fresh) {
      if (autoMasto && x.platform === 'mastodon' && x.kind === 'post' && x.risk === 'low' && safeForAuto(x)) {
        x.status = 'approved';
        x.approvedBy = 'agent (auto, bot account)';
      }
    }
    store.saveDrafts([...store.drafts(), ...fresh]);
    for (const x of fresh) store.log('draft', `Drafted ${x.platform}${x.target ? ' r/' + x.target : ''} ${x.kind} [${x.ref}]${x.status === 'approved' ? ' (auto-approved)' : ''}`, { draft: x.id });
    store.log('research', `Research finished: ${fresh.length} new draft(s), about $${meter.usd.toFixed(2)}.`);
    return { ok: true, drafts: fresh.length };
  } catch (err) {
    store.log('error', `Research failed: ${err.message} (spent about $${meter.usd.toFixed(2)})`);
    return { ok: false, why: err.message };
  } finally {
    store.addSpend(meter.usd, month());
    running = false;
  }
}

// ---------------------------------------------------------------- posting (approved drafts only)
function postedToday(platform) {
  const today = stats.dayKey();
  return store.drafts().filter((d) => d.platform === platform && d.status === 'posted' && d.postedAt && stats.dayKey(new Date(d.postedAt)) === today).length;
}
function lastPostAt(platform) {
  // Only real posts space out the next one — a failed attempt must not hold the queue.
  const t = store.drafts().filter((d) => d.platform === platform && d.status === 'posted' && d.postedAt).map((d) => Date.parse(d.postedAt));
  return t.length ? Math.max(...t) : 0;
}
function duplicate(d) {
  const month = Date.now() - 30 * 86400e3;
  return store.drafts().some((x) => x.id !== d.id && x.status === 'posted' && x.platform === d.platform && Date.parse(x.postedAt) > month &&
    ((d.replyToUrl && x.replyToUrl === d.replyToUrl) || (d.kind === 'post' && x.kind === 'post' && d.platform === 'reddit' && x.target.toLowerCase() === d.target.toLowerCase())));
}

let posting = false;
async function postDue() {
  if (posting) return;
  const s = store.settings();
  if (s.paused) return;
  posting = true;
  try {
    const ready = connectors.configured();
    for (const platform of AUTO_PLATFORMS) {
      if (!ready[platform]) continue;
      if (postedToday(platform) >= s.perDay[platform]) continue;
      if (Date.now() - lastPostAt(platform) < s.minGapMinutes[platform] * 60e3) continue;
      const d = store.drafts().find((x) => x.platform === platform && x.status === 'approved');
      if (!d) continue;
      if (duplicate(d)) {
        store.updateDraft(d.id, (x) => { x.status = 'failed'; x.error = 'Already posted there in the last 30 days'; });
        store.log('skip', `Skipped [${d.ref}]: already posted to the same place in the last 30 days.`, { draft: d.id });
        continue;
      }
      store.updateDraft(d.id, (x) => { x.status = 'posting'; });
      try {
        const url = await connectors.POSTERS[platform](d, d.body);
        store.updateDraft(d.id, (x) => { x.status = 'posted'; x.postedAt = new Date().toISOString(); x.postedUrl = url || ''; });
        store.log('posted', `Posted to ${platform}${d.target ? ' r/' + d.target : ''} [${d.ref}] ${url || ''}`, { draft: d.id });
      } catch (err) {
        store.updateDraft(d.id, (x) => { x.status = 'failed'; x.error = err.message; x.postedAt = new Date().toISOString(); });
        store.log('error', `Posting [${d.ref}] to ${platform} failed: ${err.message}`, { draft: d.id });
      }
    }
  } finally {
    posting = false;
  }
}

// ---------------------------------------------------------------- schedule
function lastResearchAt() {
  const e = store.recentLog(5000).find((x) => x.kind === 'research' && /^Research started/.test(x.msg));
  return e ? Date.parse(e.t) : 0;
}
// ---------------------------------------------------------------- health (what the status panel shows)
// Each item: state "ok" (green), "warn" (yellow: works, but look), "bad" (red: broken), "off" (grey: not set up, optional).
const checks = { at: null, claude: null, reddit: null, mastodon: null };
let lastStatsOk = 0;
let lastStatsError = '';

let checking = null;
function runChecks() {
  // One run at a time, and at most every 30 s, so a stuck button can't get the accounts rate-limited.
  if (checking) return checking;
  if (checks.at && Date.now() - Date.parse(checks.at) < 30e3) return Promise.resolve(checks);
  checking = doChecks().finally(() => { checking = null; });
  return checking;
}
async function doChecks() {
  const out = { at: new Date().toISOString() };
  if (!process.env.ANTHROPIC_API_KEY) out.claude = { state: 'bad', text: 'No key yet', fix: 'Add ANTHROPIC_API_KEY to the secrets file, then restart the agent.' };
  else {
    const r = await brain.checkKey();
    out.claude = r.ok ? { state: 'ok', text: `Connected (${brain.MODEL})` } : r.ok === false ? { state: 'bad', text: 'Not working', fix: r.why } : { state: 'warn', text: 'Couldn\'t check', fix: r.why };
  }
  const ready = connectors.configured();
  if (!ready.reddit) out.reddit = { state: 'off', text: 'Posting by hand (no API)', fix: 'Reddit drafts come with "Copy text" and "Mark posted" — post them yourself. Set up a "script" app and the four REDDIT_ lines only if you want the agent to post approved Reddit drafts for you.' };
  else {
    try { await connectors.checkReddit(); out.reddit = { state: 'ok', text: `Signed in as u/${process.env.REDDIT_USERNAME}` }; }
    catch (err) { out.reddit = { state: 'bad', text: 'Sign-in failed', fix: `${err.message}. Check the REDDIT_ lines in the secrets file (app id, secret, user name, password).` }; }
  }
  if (!ready.mastodon) out.mastodon = { state: 'off', text: 'Not set up (optional)', fix: 'Create the official Mastodon account and an app token, then add MASTODON_INSTANCE and MASTODON_TOKEN to the secrets file.' };
  else {
    try {
      const me = await connectors.mastodonAccount();
      const wantsAuto = store.settings().autonomy.mastodon === 'auto';
      out.mastodon = wantsAuto && !me.bot
        ? { state: 'warn', text: `Signed in as ${me.name}, but auto-posting is off`, fix: 'Auto-posting only works when the profile is marked "This is an automated account" (Mastodon → Preferences → Profile).' }
        : { state: 'ok', text: `Signed in as ${me.name}${me.bot ? ' (bot account)' : ''}` };
    } catch (err) { out.mastodon = { state: 'bad', text: 'Sign-in failed', fix: `${err.message}. Check MASTODON_INSTANCE and MASTODON_TOKEN in the secrets file.` }; }
  }
  Object.assign(checks, out);
  return checks;
}

function health() {
  const s = store.settings();
  const items = [];
  const push = (key, label, v) => items.push({ key, label, ...(v || { state: 'warn', text: 'Checking…' }) });

  push('neversaved', 'NeverSaved totals', !process.env.NEVERSAVED_STATS_URL
    ? { state: 'bad', text: 'Not linked', fix: 'Run deploy/agent-setup.sh again on the server.' }
    : Date.now() - lastStatsOk < 15 * 60e3
      ? { state: 'ok', text: 'Reading live totals. Last read', at: new Date(lastStatsOk).toISOString() }
      : { state: 'bad', text: 'Can\'t read the totals', fix: `${lastStatsError || 'No answer from NeverSaved'}. Is NeverSaved running? On the server: sudo systemctl status neversaved` });
  push('claude', 'Claude (research & drafts)', checks.claude);
  push('reddit', 'Reddit account', checks.reddit);
  push('mastodon', 'Mastodon account', checks.mastodon);

  const last = store.recentLog(5000).find((e) => (e.kind === 'research' && /^Research (finished|started)/.test(e.msg)) || (e.kind === 'error' && /^Research failed/.test(e.msg)));
  const nextAt = Math.max(lastResearchAt(), lastAttempt) + s.researchEveryHours * 3600e3;
  push('schedule', 'Schedule', running ? { state: 'ok', text: 'Researching right now…' }
    : s.paused ? { state: 'warn', text: 'Paused: it only researches when you press "Research now"', fix: 'Press Resume to let it research on its own every ' + s.researchEveryHours + ' hours.' }
      : { state: 'ok', text: 'Running. Next research around', at: new Date(Math.max(nextAt, Date.now())).toISOString() });
  push('lastrun', 'Last research', !last ? { state: 'off', text: 'Never run yet', fix: 'Press "Research now".' }
    : last.kind === 'error' ? { state: 'bad', text: last.msg.replace(/^Research failed: /, 'Failed: '), fix: 'See the Activity log. If it mentions the key or credit, check console.anthropic.com → Billing.', at: last.t }
      : /^Research started/.test(last.msg) && !running ? { state: 'warn', text: 'Started but never finished (the agent restarted?)', fix: 'Press "Research now" again.', at: last.t }
        : { state: 'ok', text: last.msg, at: last.t });
  const spent = store.spend().months[month()] || 0;
  const cap = s.monthlyBudgetUsd;
  push('budget', 'Monthly budget', spent >= cap ? { state: 'bad', text: `$${spent.toFixed(2)} of $${cap}: limit reached, research is stopped`, fix: 'Raise the budget in Settings, or wait for next month.' }
    : spent >= cap * 0.8 ? { state: 'warn', text: `$${spent.toFixed(2)} of $${cap} used (over 80%)` }
      : { state: 'ok', text: `$${spent.toFixed(2)} of $${cap} used this month` });

  const drafts = store.drafts();
  const needs = [];
  const pending = drafts.filter((d) => d.status === 'pending').length;
  const failed = drafts.filter((d) => d.status === 'failed').length;
  const approvedWaiting = drafts.filter((d) => d.status === 'approved').length;
  if (pending) needs.push({ state: 'warn', text: `${pending} draft${pending > 1 ? 's' : ''} waiting for your approval`, tab: 'queue' });
  if (failed) needs.push({ state: 'bad', text: `${failed} post${failed > 1 ? 's' : ''} failed: open it to see why`, tab: 'queue' });
  if (approvedWaiting && s.paused) needs.push({ state: 'warn', text: `${approvedWaiting} approved post${approvedWaiting > 1 ? 's are' : ' is'} waiting because the agent is paused`, tab: 'queue' });
  for (const i of items) if (i.state === 'bad') needs.push({ state: 'bad', text: `${i.label}: ${i.text}`, tab: 'status' });
  return { items, needs, checkedAt: checks.at };
}

let lastAttempt = 0; // a skipped run (budget, full queue) waits a full period too, instead of retrying every 5 min
let statsFailing = false;
function tick() {
  stats.poll().then(() => { statsFailing = false; lastStatsOk = Date.now(); lastStatsError = ''; }).catch((err) => {
    lastStatsError = err.message;
    if (!statsFailing) store.log('error', `Reading NeverSaved totals failed: ${err.message}`);
    statsFailing = true;
  });
  const s = store.settings();
  if (!s.paused && Date.now() - Math.max(lastResearchAt(), lastAttempt) > s.researchEveryHours * 3600e3) {
    lastAttempt = Date.now();
    runResearch('scheduled');
  }
  postDue().catch(() => {});
}

// ---------------------------------------------------------------- http
const PUBLIC = path.join(__dirname, 'public');
const ASSETS = { '/': ['dashboard.html', 'text/html; charset=utf-8'], '/app.js': ['dashboard.js', 'text/javascript; charset=utf-8'], '/style.css': ['dashboard.css', 'text/css; charset=utf-8'] };

function headers(res) {
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 65536) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(e); } });
  });
}
// Writes need a custom header (browsers can't send it cross-site without a preflight we never
// answer) and, when an Origin is sent, it must be this host.
function trustedWrite(req) {
  if (req.headers['x-ns-agent'] !== '1') return false;
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

function state() {
  const s = store.readJson('stats.json', { days: {}, live: null });
  const tags = stats.byTag();
  return {
    tz: stats.TZ,
    model: brain.MODEL,
    running,
    settings: store.settings(),
    configured: { ...connectors.configured(), anthropic: !!process.env.ANTHROPIC_API_KEY, stats: !!process.env.NEVERSAVED_STATS_URL },
    spend: { month: month(), usd: store.spend().months[month()] || 0 },
    drafts: store.drafts().slice(-150).reverse().map((d) => ({ ...d, results: tags[d.ref] || { visits: 0, rooms: 0 } })),
    log: store.recentLog(150),
    days: Object.entries(s.days).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 30).map(([day, v]) => ({ day, visits: v.visits, rooms: v.rooms, joins: v.joins })),
    live: s.live,
    postedToday: Object.fromEntries(AUTO_PLATFORMS.map((p) => [p, postedToday(p)])),
    health: health(),
  };
}

async function handleApi(req, res, p) {
  if (req.method === 'GET' && p === '/api/state') return json(res, 200, state());
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  if (!trustedWrite(req)) return json(res, 403, { error: 'origin' });
  let body;
  try { body = (await readBody(req)) || {}; } catch { return json(res, 400, { error: 'bad' }); }
  if (typeof body !== 'object') return json(res, 400, { error: 'bad' });

  if (p === '/api/settings') {
    const before = store.settings();
    const after = store.saveSettings(body || {});
    if (before.paused !== after.paused) store.log('settings', after.paused ? 'Paused by you.' : 'Resumed by you.');
    else store.log('settings', 'Settings changed by you.');
    return json(res, 200, { ok: true });
  }
  if (p === '/api/check') {
    await runChecks();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/run') {
    runResearch('by you', { only: body.only }); // runs in the background; the dashboard polls
    return json(res, 202, { ok: true });
  }
  const m = p.match(/^\/api\/drafts\/([a-z0-9]{1,16})\/(approve|reject|edit|posted|retry)$/);
  if (!m) return json(res, 404, { error: 'none' });
  const [, draftId, action] = m;
  const d = store.drafts().find((x) => x.id === draftId);
  if (!d) return json(res, 404, { error: 'none' });

  if (action === 'edit') {
    if (!['pending', 'failed'].includes(d.status)) return json(res, 409, { error: 'state' });
    store.updateDraft(draftId, (x) => {
      if (typeof body.body === 'string') x.body = body.body.slice(0, 10000);
      if (typeof body.title === 'string') x.title = body.title.slice(0, 300);
      if (typeof body.target === 'string' && x.platform === 'reddit') x.target = body.target.replace(/^\/?r\//, '').slice(0, 40);
      if (x.platform === 'mastodon' && x.kind === 'post' && (body.image === '' || connectors.IMAGE_KEYS.includes(body.image))) x.image = body.image;
      x.edited = true;
    });
    store.log('edit', `You edited [${d.ref}].`, { draft: draftId });
  } else if (action === 'approve') {
    if (d.status !== 'pending') return json(res, 409, { error: 'state' });
    // Manual when there's no posting API for it: other platforms, Mastodon replies, and Reddit
    // whenever the Reddit API isn't connected (you post those by hand, then "Mark posted").
    const redditManual = d.platform === 'reddit' && !connectors.configured().reddit;
    if (!AUTO_PLATFORMS.includes(d.platform) || (d.platform === 'mastodon' && d.kind === 'reply') || redditManual) {
      return json(res, 400, { error: 'manual', why: 'Post this one yourself, then press "Mark posted".' });
    }
    store.updateDraft(draftId, (x) => { x.status = 'approved'; x.approvedBy = 'you'; });
    store.log('approve', `You approved [${d.ref}] for ${d.platform}.`, { draft: draftId });
    postDue().catch(() => {});
  } else if (action === 'reject') {
    if (!['pending', 'approved', 'failed'].includes(d.status)) return json(res, 409, { error: 'state' });
    store.updateDraft(draftId, (x) => { x.status = 'rejected'; });
    store.log('reject', `You rejected [${d.ref}].`, { draft: draftId });
  } else if (action === 'retry') {
    if (d.status !== 'failed') return json(res, 409, { error: 'state' });
    store.updateDraft(draftId, (x) => { x.status = 'approved'; x.error = ''; });
    store.log('approve', `You re-queued [${d.ref}].`, { draft: draftId });
  } else if (action === 'posted') {
    if (!['pending', 'failed'].includes(d.status)) return json(res, 409, { error: 'state' });
    const url = /^https:\/\//.test(body.url || '') ? String(body.url).slice(0, 500) : '';
    store.updateDraft(draftId, (x) => { x.status = 'posted'; x.postedAt = new Date().toISOString(); x.postedUrl = url; x.postedBy = 'you'; });
    store.log('posted', `You posted [${d.ref}] by hand on ${d.platform} ${url}`, { draft: draftId });
  }
  return json(res, 200, { ok: true });
}

const server = http.createServer((req, res) => {
  headers(res);
  let p;
  try { p = new URL(req.url, 'http://x').pathname; } catch { res.writeHead(400); return res.end(); }
  if (p === BASE) { res.writeHead(302, { Location: BASE + '/' }); return res.end(); }
  if (!p.startsWith(BASE + '/')) { res.writeHead(404); return res.end('Nothing here.'); }
  p = p.slice(BASE.length) || '/';
  if (p.startsWith('/api/')) {
    return handleApi(req, res, p).catch((err) => { store.log('error', `Dashboard request failed: ${err.message}`); json(res, 500, { error: 'server' }); });
  }
  const a = ASSETS[p];
  if (a && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': a[1] });
    return res.end(fs.readFileSync(path.join(PUBLIC, a[0])));
  }
  const img = p.match(/^\/media\/([a-z]+)\.png$/);
  if (img && req.method === 'GET') {
    try { const f = connectors.imageFile(img[1]); if (f) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(fs.readFileSync(f.path)); } } catch { /* fall through to 404 */ }
  }
  res.writeHead(404);
  res.end('Nothing here.');
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    // A post interrupted by a restart may or may not have gone out: never resend it by itself.
    for (const d of store.drafts().filter((x) => x.status === 'posting')) {
      store.updateDraft(d.id, (x) => { x.status = 'failed'; x.postedAt = x.postedAt || new Date().toISOString(); x.error = 'Interrupted while posting. Check the account before "Try again", or it may post twice.'; });
      store.log('error', `Posting [${d.ref}] was interrupted by a restart.`, { draft: d.id });
    }
    store.log('start', `Agent started (model ${brain.MODEL}). Dashboard on ${HOST}:${PORT}${BASE}/`);
    tick();
    runChecks().catch(() => {});
    setInterval(() => runChecks().catch(() => {}), 60 * 60e3); // re-test the connections every hour
    setInterval(tick, 5 * 60e3);
  });
}

module.exports = { server, health, runChecks, safeForAuto, normalize, runResearch, postDue, duplicate, lastPostAt, state, BASE };
