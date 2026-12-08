'use strict';
// Posting to the official accounts. Credentials come only from the environment (the server's
// secrets file); they are never shown on the dashboard, logged, or sent anywhere but the
// platform they belong to.
const fs = require('fs');
const path = require('path');
const UA = process.env.REDDIT_USER_AGENT || 'server:neversaved-promo:1.0 (by /u/' + (process.env.REDDIT_USERNAME || 'unknown') + ')';

// Images a post can carry. Bundled with the agent, each with alt text for screen readers.
const MEDIA_DIR = path.join(__dirname, '..', 'public', 'media');
const IMAGES = {
  logo: { file: 'logo.png', alt: 'The NeverSaved logo: an eye with a line through it.' },
  card: { file: 'card.png', alt: "NeverSaved — Let's chat. Anonymous, encrypted, never saved." },
};
const IMAGE_KEYS = Object.keys(IMAGES);
function imageFile(key) {
  if (!Object.prototype.hasOwnProperty.call(IMAGES, key)) return null;
  const m = IMAGES[key];
  const p = path.join(MEDIA_DIR, m.file);
  return fs.existsSync(p) ? { path: p, alt: m.alt } : null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function configured() {
  const e = process.env;
  return {
    reddit: !!(e.REDDIT_CLIENT_ID && e.REDDIT_CLIENT_SECRET && e.REDDIT_USERNAME && e.REDDIT_PASSWORD),
    mastodon: !!(e.MASTODON_INSTANCE && e.MASTODON_TOKEN),
  };
}

const T = () => AbortSignal.timeout(30000); // never let a hung platform block posting

async function readJson(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 300) }; }
}

// ---------------------------------------------------------------- reddit (script app, official account)
let redditToken = null;
async function redditAuth() {
  if (redditToken && redditToken.until > Date.now() + 60e3) return redditToken.value;
  const e = process.env;
  const res = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${e.REDDIT_CLIENT_ID}:${e.REDDIT_CLIENT_SECRET}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': UA,
    },
    signal: T(),
    body: new URLSearchParams({ grant_type: 'password', username: e.REDDIT_USERNAME, password: e.REDDIT_PASSWORD }),
  });
  const data = await readJson(res);
  if (!res.ok || !data.access_token) throw new Error(`Reddit sign-in failed (${res.status})`);
  redditToken = { value: data.access_token, until: Date.now() + (data.expires_in || 3600) * 1000 };
  return redditToken.value;
}

function redditThingFromUrl(url) {
  // https://www.reddit.com/r/x/comments/<post>/<slug>/<comment?>/
  const m = String(url).match(/^https:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\/[A-Za-z0-9_]+\/comments\/([a-z0-9]+)(?:\/[^/]*\/([a-z0-9]+))?/i);
  if (!m) return null;
  return m[2] ? `t1_${m[2]}` : `t3_${m[1]}`;
}

async function redditCall(path, params) {
  const token = await redditAuth();
  const res = await fetch(`https://oauth.reddit.com${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
    signal: T(),
    body: new URLSearchParams({ ...params, api_type: 'json' }),
  });
  const data = await readJson(res);
  const errors = data && data.json && data.json.errors;
  if (!res.ok || (errors && errors.length)) {
    throw new Error(`Reddit said no (${res.status}): ${JSON.stringify(errors || data).slice(0, 300)}`);
  }
  return data.json && data.json.data;
}

async function postReddit(d, text) {
  if (d.kind === 'reply') {
    const thing = redditThingFromUrl(d.replyToUrl);
    if (!thing) throw new Error('Not a Reddit thread link');
    const out = await redditCall('/api/comment', { thing_id: thing, text });
    const c = out && out.things && out.things[0] && out.things[0].data;
    return c && c.permalink ? `https://www.reddit.com${c.permalink}` : d.replyToUrl;
  }
  if (!/^[A-Za-z0-9_]{2,21}$/.test(d.target || '')) throw new Error('Missing subreddit');
  const out = await redditCall('/api/submit', { sr: d.target, kind: 'self', title: d.title.slice(0, 300), text, resubmit: 'true' });
  return (out && out.url) || `https://www.reddit.com/r/${d.target}`;
}

// ---------------------------------------------------------------- mastodon (official account)
function mastoBase() {
  const inst = String(process.env.MASTODON_INSTANCE || '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(inst)) throw new Error('MASTODON_INSTANCE must look like https://mastodon.social');
  return inst;
}

async function checkReddit() {
  const cached = redditToken;
  redditToken = null; // sign in fresh, so a changed password shows up
  try { await redditAuth(); } catch (err) { redditToken = cached; throw err; }
  return { ok: true };
}

async function mastodonAccount() {
  const res = await fetch(`${mastoBase()}/api/v1/accounts/verify_credentials`, {
    headers: { Authorization: `Bearer ${process.env.MASTODON_TOKEN}` },
    signal: T(),
  });
  if (!res.ok) throw new Error(res.status === 401 ? 'The token was rejected' : `Mastodon answered ${res.status}`);
  const me = await res.json();
  return { name: `@${me.acct}`, bot: me.bot === true };
}

async function mastodonIsBot() {
  return (await mastodonAccount()).bot;
}

// Upload an image to Mastodon and return its media id (small images finish at once; a larger
// one answers 202 and we wait for it to process).
async function uploadMastodonMedia(key) {
  const img = imageFile(key);
  if (!img) throw new Error(`The "${key}" image is missing on the server`);
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(img.path)], { type: 'image/png' }), 'neversaved.png');
  form.append('description', img.alt);
  const res = await fetch(`${mastoBase()}/api/v2/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.MASTODON_TOKEN}` },
    signal: T(),
    body: form,
  });
  const data = await readJson(res);
  if (res.status !== 200 && res.status !== 202) throw new Error(`Mastodon wouldn't take the image (${res.status})`);
  if (res.status === 202) { // still processing
    let ready = false;
    for (let i = 0; i < 15 && !ready; i++) {
      await sleep(1000);
      const r = await fetch(`${mastoBase()}/api/v1/media/${data.id}`, { headers: { Authorization: `Bearer ${process.env.MASTODON_TOKEN}` }, signal: T() });
      if (r.status === 200) ready = true;
    }
    if (!ready) throw new Error('Mastodon is still processing the image; try again in a moment');
  }
  return data.id;
}

async function postMastodon(d, text) {
  if (d.kind === 'reply') throw new Error('Mastodon replies are posted by hand from the dashboard');
  const body = new URLSearchParams({ status: text, visibility: 'public', language: 'en' });
  if (d.image) {
    const id = await uploadMastodonMedia(d.image);
    if (id) body.append('media_ids[]', id);
  }
  const res = await fetch(`${mastoBase()}/api/v1/statuses`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.MASTODON_TOKEN}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': `neversaved-${d.id}`, // a retry never double-posts
    },
    signal: T(),
    body,
  });
  const data = await readJson(res);
  if (!res.ok) throw new Error(`Mastodon said no (${res.status}): ${JSON.stringify(data).slice(0, 300)}`);
  return data.url;
}

const POSTERS = { reddit: postReddit, mastodon: postMastodon };

module.exports = { configured, POSTERS, mastodonIsBot, mastodonAccount, checkReddit, redditThingFromUrl, IMAGE_KEYS, imageFile };
