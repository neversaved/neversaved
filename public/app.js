(() => {
  'use strict';

  // ------------------------------------------------------------ helpers
  const $ = (s) => document.querySelector(s);
  // Language (English / Arabic). i18n.js loads first; this fallback keeps the app working in English if it is missing.
  const I18N = window.NSI18N || { lang: 'en', t: (k, en, v) => String(en).replace(/\{(\w+)\}/g, (m, n) => (v && n in v ? v[n] : m)), apply() {}, set() {} };
  const T = (key, en, vars) => I18N.t(key, en, vars);
  const R = (spec) => (Array.isArray(spec) ? T(...spec) : spec); // spec: plain text or [key, english, vars]
  I18N.apply(document);
  const te = new TextEncoder();
  const td = new TextDecoder();
  const SESSION = 'neversaved.s';
  const RECONNECT_FOR_MS = 25000;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Install-as-app helper (stores only the app's own files; see sw.js).
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});

  // Theme is set by mode.js before the page draws (Ghost by default). Each look has its own headline.
  const theme = document.documentElement.dataset.theme || 'terminal';
  const HEADLINES = {
    ghost: ['h.ghost', 'Private conversations that disappear.'],
    midnight: ['h.midnight', 'Talk freely. Leave no trace.'],
    terminal: ['h.terminal', 'Open a room that forgets.'],
  };
  function paintHeadline() {
    if (!HEADLINES[theme]) return;
    const h = document.querySelector('#v-create h1');
    const s = T(...HEADLINES[theme]);
    h.textContent = s;
    h.dataset.text = s;
  }
  paintHeadline();

  // Ghost light/dark: follows the device setting until the toggle is used (remembered for this tab only).
  let repaintMode = () => {};
  if (theme === 'ghost') {
    const btn = document.querySelector('#mode-toggle');
    const applyMode = (mode) => {
      document.documentElement.dataset.mode = mode;
      btn.setAttribute('aria-label', mode === 'dark' ? T('mode.light', 'Switch to light mode') : T('mode.dark', 'Switch to dark mode'));
      document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = mode === 'dark' ? '#0e0e10' : '#fafafa'; });
    };
    const system = matchMedia('(prefers-color-scheme: dark)');
    applyMode(sessionStorage.getItem('neversaved.mode') || (system.matches ? 'dark' : 'light'));
    repaintMode = () => applyMode(document.documentElement.dataset.mode || 'light');
    system.addEventListener('change', (e) => { if (!sessionStorage.getItem('neversaved.mode')) applyMode(e.matches ? 'dark' : 'light'); });
    btn.hidden = false;
    btn.addEventListener('click', () => {
      const mode = document.documentElement.dataset.mode === 'dark' ? 'light' : 'dark';
      sessionStorage.setItem('neversaved.mode', mode);
      applyMode(mode);
      if (state.name) paintWatermark(state.name); // watermark colour follows the mode
    });
  }

  // Chunked so large photos don't overflow the call stack.
  const b64u = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const unb64u = (s) => {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  const saveSession = (obj) => sessionStorage.setItem(SESSION, JSON.stringify(obj));
  const loadSession = () => { try { return JSON.parse(sessionStorage.getItem(SESSION)) || null; } catch { return null; } };
  const clearSession = () => sessionStorage.removeItem(SESSION);

  function show(id) {
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== id; });
    document.body.dataset.view = id;
    if (id === 'v-create') pulse();
    const h = document.querySelector(`#${id} .scramble`);
    if (h) scramble(h, h.dataset.text || h.textContent);
  }

  // ------------------------------------------------------------ state (memory + this tab only)
  const state = {
    s: null,          // session: { k: key b64u, inv?: invite, o?: owner token, l?: link, t?: ticket }
    key: null,        // CryptoKey (non-extractable)
    ws: null,
    name: '',
    owner: false,
    ttl: 60,
    joined: false,
    ending: false,
    lostAt: 0,
    retry: null,
  };

  // ------------------------------------------------------------ crypto (AES-256-GCM, key never leaves the browser)
  async function setKey(k) {
    const raw = unb64u(k);
    if (raw.length !== 32) throw new Error('bad key');
    state.key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const fp = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...te.encode('neversaved/fp'), ...raw])));
    raw.fill(0);
    const hex = [...fp.slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    $('#fingerprint').textContent = hex.match(/.{4}/g).join(' ');
  }

  // ------------------------------------------------------------ per-person keys + a message key that keeps changing
  // How it fits together:
  //  - The link key (state.key) is only used to seal each member's PUBLIC key, so the server can't swap them,
  //    and for the fingerprint. It never encrypts messages.
  //  - Every member makes an ECDH key pair in this tab. The private half never leaves memory and can't be exported.
  //  - The "leader" (host, or longest-present member) makes a fresh random message key ("epoch") whenever someone
  //    joins, leaves or reconnects, and wraps a copy for each member using ECDH, so only that member can open it.
  //  - Old message keys are deleted shortly after a change. Someone who left can't read what comes next, and
  //    recorded traffic can't be decrypted later even if the link leaks.
  //  - Every message carries a random id inside the encryption; repeats are dropped (replay block).
  const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
  const AAD_KX = te.encode('neversaved/v2/kx');
  const g = {
    pid: '', leader: null,
    priv: null, pubRaw: null,   // my key pair
    pubs: new Map(),            // pid -> verified public key of each other member
    epochs: new Map(),          // epoch id -> message key (current, plus the previous one for a few seconds)
    pending: new Map(),         // key I just handed out, waiting for the server's echo
    kxSeen: new Map(),          // pid -> last sealed public key seen (ignore exact repeats)
    rotating: false, rotateAgain: false,
    current: null,
    seen: new Set(),            // message ids already shown
    rotateTimer: null,
  };

  async function announceKey() {
    if (!g.priv) {
      const kp = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
      g.priv = kp.privateKey;
      g.pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = te.encode(JSON.stringify({ pid: g.pid, pub: b64u(g.pubRaw) }));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD_KX }, state.key, body);
    send({ type: 'kx', iv: b64u(iv), ct: b64u(new Uint8Array(ct)) });
  }

  async function learnKey(pid, kx) {
    if (!kx || !pid || pid === g.pid) return false;
    if (g.kxSeen.get(pid) === kx.ct && g.pubs.has(pid)) return false; // same key again: nothing to do
    g.kxSeen.set(pid, kx.ct);
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(kx.iv), additionalData: AAD_KX }, state.key, unb64u(kx.ct));
      const o = JSON.parse(td.decode(pt));
      if (o.pid !== pid) return false; // a key sealed for one person can't be passed off as someone else's
      g.pubs.set(pid, await crypto.subtle.importKey('raw', unb64u(o.pub), ECDH, false, []));
      return true;
    } catch { return false; }
  }

  async function wrapKey(pub, epoch) {
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, g.priv, 256);
    const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: te.encode(epoch), info: te.encode('neversaved/v2/wrap') },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  const isLeader = () => !!g.pid && g.leader === g.pid && !!g.priv;
  function scheduleRotate() {
    if (!isLeader()) return;
    clearTimeout(g.rotateTimer);
    g.rotateTimer = setTimeout(rotate, 150); // several changes at once → one new key
  }
  // One rotation at a time: if another change arrives mid-way, run once more afterwards with everyone included.
  async function rotate() {
    if (g.rotating) { g.rotateAgain = true; return; }
    g.rotating = true;
    try { await rotateOnce(); } finally {
      g.rotating = false;
      if (g.rotateAgain) { g.rotateAgain = false; scheduleRotate(); }
    }
  }
  async function rotateOnce() {
    if (!isLeader() || !state.key || state.ending) return;
    const e = b64u(crypto.getRandomValues(new Uint8Array(12)));
    const raw = crypto.getRandomValues(new Uint8Array(32));
    try {
      const wraps = {};
      for (const [pid, pub] of g.pubs) {
        const wk = await wrapKey(pub, e);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(pid) }, wk, raw);
        wraps[pid] = { iv: b64u(iv), ct: b64u(new Uint8Array(ct)) };
      }
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      if (!isLeader()) return;
      // Use it only once the server has passed it on to everyone (it echoes it back), so a leader that
      // just lost leadership never ends up on a key nobody else has.
      g.pending.clear();
      g.pending.set(e, key);
      send({ type: 'epoch', e, wraps });
    } finally {
      raw.fill(0);
    }
  }
  async function receiveEpoch(msg) {
    if (g.epochs.has(msg.e)) return; // an epoch id is never reused
    if (msg.from === g.pid) {
      const key = g.pending.get(msg.e);
      g.pending.delete(msg.e);
      if (key) useEpoch(msg.e, key);
      return;
    }
    if (msg.from !== g.leader || !g.priv) return;
    const w = msg.wraps && msg.wraps[g.pid];
    const pub = g.pubs.get(msg.from);
    if (!w || !pub) return;
    try {
      const wk = await wrapKey(pub, msg.e);
      const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(w.iv), additionalData: te.encode(g.pid) }, wk, unb64u(w.ct)));
      const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      raw.fill(0);
      useEpoch(msg.e, key);
    } catch { /* not for us, or tampered */ }
  }
  function useEpoch(e, key) {
    g.epochs.set(e, key);
    g.current = e;
    // Keep older keys only briefly, for messages that were already on their way.
    for (const id of g.epochs.keys()) {
      if (id !== e) setTimeout(() => { if (g.current !== id) g.epochs.delete(id); }, 8000);
    }
    setSecure(true);
  }

  // Message encryption with the current message key. Every message gets a unique id inside the seal.
  function newMsgId() { return b64u(crypto.getRandomValues(new Uint8Array(12))); }
  async function sealWith(kind, bytes) {
    const key = g.epochs.get(g.current);
    if (!key) return null;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(`neversaved/v2/${kind}|${g.current}`) }, key, bytes);
    return { e: g.current, iv: b64u(iv), ct: b64u(new Uint8Array(ct)) };
  }
  async function openWith(kind, msg) {
    const key = g.epochs.get(msg.e);
    if (!key) return null;
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(msg.iv), additionalData: te.encode(`neversaved/v2/${kind}|${msg.e}`) }, key, unb64u(msg.ct)));
    } catch { return null; }
  }
  // Rejects repeats (replays) and checks the sender inside the seal matches who the server says sent it.
  function accept(inner, msg) {
    if (!inner || typeof inner.i !== 'string' || g.seen.has(inner.i)) return false;
    g.seen.add(inner.i);
    if (g.seen.size > 20000) g.seen = new Set([...g.seen].slice(-10000));
    return inner.p === msg.pid;
  }

  async function sealText(text) {
    return sealWith('msg', te.encode(JSON.stringify({ t: text, n: state.name, p: g.pid, i: newMsgId() })));
  }
  async function openText(msg) {
    const pt = await openWith('msg', msg);
    try { return pt ? JSON.parse(td.decode(pt)) : null; } catch { return null; }
  }

  // Photos: [4-byte label length][label JSON][image bytes], sealed together.
  async function sealPhoto(meta, bytes) {
    const m = te.encode(JSON.stringify({ ...meta, p: g.pid, i: newMsgId() }));
    const buf = new Uint8Array(4 + m.length + bytes.length);
    new DataView(buf.buffer).setUint32(0, m.length);
    buf.set(m, 4);
    buf.set(bytes, 4 + m.length);
    try { return await sealWith('img', buf); } finally { buf.fill(0); }
  }
  async function unsealPhoto(msg) {
    const buf = await openWith('img', msg);
    if (!buf) return null;
    try {
      const len = new DataView(buf.buffer).getUint32(0);
      if (len > 2000 || 4 + len > buf.length) return null;
      const meta = JSON.parse(td.decode(buf.subarray(4, 4 + len)));
      const voice = meta.kind === 'voice';
      if (voice ? !VOICE_TYPES.includes(meta.mime) : !PHOTO_TYPES.includes(meta.mime)) return null;
      return { meta, bytes: buf.subarray(4 + len) };
    } catch { return null; }
  }
  const PHOTO_TYPES = ['image/jpeg', 'image/gif'];
  const VOICE_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg'];

  // Until this device has the current message key, sending is paused.
  let secureNow = true;
  const paintPlaceholder = () => { $('#input').placeholder = secureNow ? T('ph.msg', 'Encrypted message…') : T('ph.securing', 'Securing the room…'); };
  function setSecure(ok) {
    const inp = $('#input');
    inp.disabled = !ok;
    secureNow = ok;
    paintPlaceholder();
    $('#btn-photo').disabled = !ok;
    $('#btn-voice').disabled = !ok;
  }
  function wipeKeys() {
    clearTimeout(g.rotateTimer);
    g.pid = ''; g.leader = null; g.priv = null;
    if (g.pubRaw) g.pubRaw.fill(0);
    g.pubRaw = null;
    g.pubs.clear(); g.epochs.clear(); g.current = null; g.seen.clear();
    g.pending.clear(); g.kxSeen.clear(); g.rotating = false; g.rotateAgain = false;
  }

  // ------------------------------------------------------------ boot
  async function boot() {
    const s = loadSession();
    const m = location.pathname.match(/^\/j\/([A-Za-z0-9_-]{32,128})$/);
    const frag = location.hash.slice(1);

    // Strip the key and invite out of the address bar (and history) right away.
    if (m || frag) history.replaceState(null, '', '/');

    if (m) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(frag)) return ended(['end.broken.t', 'Broken link.'], ['end.nokey.x', 'This link is missing its key. Ask for the full link, including everything after the #.']);
      state.s = { k: frag, inv: m[1] };
      saveSession(state.s);
      await setKey(frag);
      return show('v-join');
    }
    if (s && s.k) {
      state.s = s;
      await setKey(s.k);
      if (s.t) return connect({ type: 'resume', ticket: s.t });
      if (s.o) { renderShare(); return show('v-share'); }
      if (s.inv) return show('v-join');
    }
    clearSession();
    show('v-create');
  }

  // ------------------------------------------------------------ live (rounded) count on the create page
  async function pulse() {
    if (document.body.dataset.view !== 'v-create' || document.hidden) return;
    try {
      const { n } = await (await fetch('/api/pulse', { credentials: 'omit', cache: 'no-store' })).json();
      $('#pulse-n').textContent = n > 0 ? `${n.toLocaleString('en-US')}+` : '';
      $('#pulse').hidden = !(n > 0);
    } catch { $('#pulse').hidden = true; }
  }
  setInterval(pulse, 30000);
  document.addEventListener('visibilitychange', pulse);

  // ------------------------------------------------------------ create
  let seats = 3;
  const createMode = () => new FormData($('#create-form')).get('mode');
  const maxSeats = () => (createMode() === 'single' ? 20 : 50);
  document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    seats = Math.min(maxSeats(), Math.max(1, seats + Number(b.dataset.step)));
    $('#seats-out').textContent = seats;
  }));
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => {
    seats = Math.min(seats, maxSeats());
    $('#seats-out').textContent = seats;
    paintModeHint();
  }));
  function paintModeHint() {
    $('#mode-hint').textContent = createMode() === 'single'
      ? T('mode.hint.single', 'A separate link for each person. Each works once, and you can cancel any of them.')
      : T('mode.hint.shared', 'One link for everyone. Each join uses one invite.');
  }
  paintModeHint();

  // Campaign tag from a shared link (/?ref=reddit-x). Kept for this tab only, sent once with
  // "Open a room" so the totals can say which post helped. Removed from the address bar at once,
  // so a link copied from here doesn't carry it on.
  const REF_KEY = 'neversaved.ref';
  try {
    const u = new URL(location.href);
    const r = (u.searchParams.get('ref') || '').toLowerCase();
    if (/^(rd|ma|hn|ph|x)-[a-z0-9]{1,16}$/.test(r)) sessionStorage.setItem(REF_KEY, r);
    if (u.searchParams.has('ref')) { u.searchParams.delete('ref'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); }
  } catch {}
  function campaignRef() {
    try { const r = sessionStorage.getItem(REF_KEY); sessionStorage.removeItem(REF_KEY); return r || undefined; } catch { return undefined; }
  }

  $('#create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#btn-create');
    btn.disabled = true;
    $('#create-err').hidden = true;
    try {
      const form = new FormData(e.target);
      const mode = form.get('mode');
      const raw = crypto.getRandomValues(new Uint8Array(32));
      const k = b64u(raw);
      raw.fill(0);
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seats, ttl: Number(form.get('ttl')), mode, approve: $('#approve').checked, life: Number(form.get('life')), ref: campaignRef() }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!res.ok) throw new Error(res.status === 429 ? T('err.slow', 'Too many rooms from here. Wait a few minutes.') : T('err.open', 'Could not open a room. Try again.'));
      const { invites, owner } = await res.json();
      const ls = invites.map((code) => ({ code, url: `${location.origin}/j/${code}#${k}` }));
      state.s = { k, o: owner, ls, single: mode === 'single' };
      saveSession(state.s);
      await setKey(k);
      renderShare();
      show('v-share');
    } catch (err) {
      $('#create-err').textContent = err.message || T('err.generic', 'Something went wrong.');
      $('#create-err').hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // One row per invite link: copy, QR code, share (and cancel, inside the room).
  function linkRows(withCancel) {
    const box = document.createElement('div');
    box.className = 'links';
    const ls = (state.s && state.s.ls) || [];
    ls.forEach((link, i) => {
      const row = document.createElement('div');
      row.className = 'link-row';
      const label = document.createElement('p');
      label.className = 'link-label';
      label.textContent = state.s.single ? T('link.n', 'Link {n} · works once', { n: i + 1 }) : T('link.shared', 'Shared link');
      const code = document.createElement('code');
      code.className = 'linkbox';
      code.textContent = link.url;
      const actions = document.createElement('div');
      actions.className = 'row';
      actions.append(
        button(T('btn.copy', 'Copy'), (b) => copyText(link.url, b, code)),
        button(T('btn.qr', 'QR code'), () => showQR(link.url)),
      );
      if (navigator.share) actions.append(button(T('btn.share', 'Share…'), () => navigator.share({ title: T('share.title', "Let's chat"), text: T('share.text', "Let's chat on NeverSaved. Anonymous, encrypted, never saved."), url: link.url }).catch(() => {})));
      if (withCancel) actions.append(button(T('btn.cancel.link', 'Cancel link'), () => cancelLink(link), 'danger'));
      row.append(label, code, actions);
      box.append(row);
    });
    if (!ls.length) {
      const p = document.createElement('p');
      p.className = 'link-label';
      p.textContent = T('link.none', 'No invite links left.');
      box.append(p);
    }
    return box;
  }
  function button(text, onClick, cls) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    if (cls) b.className = cls;
    b.addEventListener('click', () => onClick(b));
    return b;
  }
  function renderShare() {
    $('#share-links').replaceChildren(linkRows(false));
  }
  async function copyText(text, btn, node) {
    try {
      await navigator.clipboard.writeText(text);
      flash(btn, T('copied', 'Copied'));
    } catch {
      const r = document.createRange();
      r.selectNodeContents(node);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      flash(btn, T('copy.ctrl', 'Press Ctrl+C'));
    }
  }
  function flash(btn, text) {
    const old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old;
    btn.textContent = text;
    setTimeout(() => { btn.textContent = old; }, 1600);
  }

  // QR code drawn locally (qr.js), so the link never goes to any QR website.
  function showQR(url) {
    const wrap = document.createElement('div');
    wrap.className = 'qr';
    try {
      const doc = new DOMParser().parseFromString(window.NSQR.svg(url, { margin: 4 }), 'image/svg+xml');
      wrap.append(document.importNode(doc.documentElement, true));
    } catch {
      wrap.textContent = T('qr.long', 'This link is too long for a QR code.');
    }
    ask(T('qr.t', 'Scan to join'), T('qr.x', 'Show this to someone in person. Their phone camera opens the invite: the link never passes through a chat app.'), T('btn.done', 'Done'), false, wrap, true);
  }

  function cancelLink(link) {
    send({ type: 'revoke', invite: link.code });
    state.s.ls = state.s.ls.filter((l) => l !== link);
    saveSession(state.s);
    settleDialog(false);
    system(state.s.single ? T('sys.cancel.one', 'That link is cancelled. Nobody can use it now.') : T('sys.cancel.shared', 'The shared link is cancelled. Nobody else can join with it.'));
  }

  $('#btn-enter').addEventListener('click', () => connect({ type: 'join', owner: state.s.o }));

  // ------------------------------------------------------------ join chime + mute (bell button by the mic)
  // A soft two-note chime when someone joins or knocks. Made on the fly with Web Audio, so no sound file is
  // loaded. On by default; the bell turns it off for this tab only (sessionStorage, nothing kept long-term).
  const MUTE_KEY = 'neversaved.mute';
  const tm = (k, en) => (window.NSI18N ? window.NSI18N.t(k, en) : en);
  let chimeCtx = null;
  const chimeMuted = () => { try { return sessionStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } };
  function chimeAudio() {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    chimeCtx = chimeCtx || new C();
    return chimeCtx;
  }
  // Browsers only allow sound after the person has tapped the page; get ready on the first tap or key.
  const unlockSound = () => { const c = chimeAudio(); if (c && c.state === 'suspended') c.resume().catch(() => {}); };
  document.addEventListener('pointerdown', unlockSound, { passive: true });
  document.addEventListener('keydown', unlockSound);
  function joinChime() {
    if (chimeMuted()) return;
    const c = chimeAudio();
    if (!c) return;
    if (c.state === 'suspended') c.resume().catch(() => {});
    const t0 = c.currentTime + 0.03;
    for (const [freq, at] of [[659.25, 0], [880, 0.14]]) { // E5 then A5, gentle sine
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(0.07, t0 + at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.45);
      o.connect(g);
      g.connect(c.destination);
      o.start(t0 + at);
      o.stop(t0 + at + 0.5);
    }
  }
  function paintMute() {
    const b = $('#btn-mute');
    const m = chimeMuted();
    const label = m ? tm('mute.off', 'Turn the join sound on') : tm('mute.on', 'Mute the join sound');
    b.classList.toggle('muted', m);
    b.setAttribute('aria-pressed', String(m));
    b.setAttribute('aria-label', label);
    b.title = label;
  }
  $('#btn-mute').addEventListener('click', () => {
    try { sessionStorage.setItem(MUTE_KEY, chimeMuted() ? '0' : '1'); } catch { /* ignore */ }
    paintMute();
    if (!chimeMuted()) joinChime(); // a quick preview so you know what it sounds like
  });
  paintMute();
  window.addEventListener('nsi18n', paintMute);

  // ------------------------------------------------------------ scan a QR code to join
  // The camera picture is read on this device only (never sent, never saved), and the camera turns off as soon
  // as a code is found or the scanner closes. Only a real NeverSaved invite for THIS site is ever opened.
  const scanner = $('#scanner');
  const scanVideo = $('#scan-video');
  const scanNote = $('#scan-note');
  const tq = (k, en) => (window.NSI18N ? window.NSI18N.t(k, en) : en);
  const NO_CAMERA = () => tq('scan.noCamera', 'This browser can’t use the camera here. Open your phone’s camera app and point it at the QR code instead.');
  let scan = null; // { stream, timer, detector, canvas }
  $('#btn-scan').addEventListener('click', startScan);
  $('#scan-close').addEventListener('click', () => stopScan());
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopScan(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && scan) stopScan(); });

  // A NeverSaved invite looks like https://<this site>/j/<invite code>#<room key>. Anything else is refused.
  function inviteFrom(text) {
    try {
      const u = new URL(String(text).trim());
      if (u.origin !== location.origin) return null;
      if (!/^\/j\/[A-Za-z0-9_-]{32,128}$/.test(u.pathname)) return null;
      if (!/^#[A-Za-z0-9_-]{43}$/.test(u.hash)) return null;
      return u.pathname + u.hash;
    } catch { return null; }
  }

  function scanError(msg) {
    const el = $('#create-err');
    el.textContent = msg;
    el.hidden = false;
  }

  async function startScan() {
    if (scan) return;
    $('#create-err').hidden = true;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return scanError(NO_CAMERA());
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch (e) {
      return scanError(e && e.name === 'NotAllowedError'
        ? tq('scan.denied', 'Camera access is blocked. Allow it for this site, or use your phone’s camera app instead.')
        : NO_CAMERA());
    }
    scan = { stream, timer: null, detector: null, canvas: document.createElement('canvas') };
    scanVideo.srcObject = stream;
    scanner.classList.remove('found');
    scanNote.classList.remove('warn');
    scanNote.textContent = tq('scan.note', 'Camera stays on this phone · nothing is saved');
    scanner.hidden = false;
    try { await scanVideo.play(); } catch { /* autoplay attribute covers it */ }
    // Use the phone's own QR reader if it has one (Android/Chrome); otherwise the bundled jsQR decoder.
    if ('BarcodeDetector' in window) {
      try {
        const formats = await window.BarcodeDetector.getSupportedFormats();
        if (scan && formats.includes('qr_code')) scan.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch { /* fall back to jsQR */ }
    }
    if (!scan) return; // closed while starting
    if (!scan.detector) {
      try { await loadDecoder(); } catch { stopScan(); return scanError(NO_CAMERA()); }
    }
    tick();
  }

  // jsQR is only downloaded when someone actually scans. The page carries its integrity lock, so the browser
  // refuses the file if it was altered in any way.
  let decoderLoading = null;
  function loadDecoder() {
    if (window.jsQR) return Promise.resolve();
    if (decoderLoading) return decoderLoading;
    decoderLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      const lock = document.querySelector('meta[name="ns-jsqr"]');
      if (lock && /^sha384-[A-Za-z0-9+/=]+$/.test(lock.content)) s.integrity = lock.content;
      s.src = '/jsqr.js';
      s.onload = () => (window.jsQR ? resolve() : reject(new Error('decoder')));
      s.onerror = () => { decoderLoading = null; reject(new Error('decoder')); };
      document.head.appendChild(s);
    });
    return decoderLoading;
  }

  async function tick() {
    if (!scan) return;
    let text = null;
    try {
      if (scanVideo.readyState >= 2 && scanVideo.videoWidth) {
        if (scan.detector) {
          const codes = await scan.detector.detect(scanVideo);
          if (codes && codes[0]) text = codes[0].rawValue;
        } else if (window.jsQR) {
          const vw = scanVideo.videoWidth, vh = scanVideo.videoHeight;
          const k = Math.min(1, 720 / Math.max(vw, vh));
          const w = Math.round(vw * k), h = Math.round(vh * k), c = scan.canvas;
          if (c.width !== w) c.width = w;
          if (c.height !== h) c.height = h;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(scanVideo, 0, 0, w, h);
          const r = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
          if (r) text = r.data;
        }
      }
    } catch { /* a bad frame: try the next one */ }
    if (!scan) return;
    if (text) {
      const path = inviteFrom(text);
      if (path) {
        scanner.classList.add('found');
        stopScan();
        location.assign(path); // same site: opens the normal Join screen
        return;
      }
      scanNote.classList.add('warn');
      scanNote.textContent = tq('scan.notInvite', 'That’s not a NeverSaved invite. Only NeverSaved codes can be opened here.');
    }
    scan.timer = setTimeout(tick, 180);
  }

  function stopScan() {
    if (!scan) return;
    clearTimeout(scan.timer);
    scan.stream.getTracks().forEach((t) => t.stop()); // camera off straight away
    scan.canvas.width = scan.canvas.height = 0;
    scan = null;
    scanVideo.srcObject = null;
    scanner.hidden = true;
  }

  // ------------------------------------------------------------ join
  $('#btn-join').addEventListener('click', () => {
    $('#btn-join').disabled = true;
    connect({ type: 'join', invite: state.s.inv });
  });

  // ------------------------------------------------------------ socket
  function connect(hello) {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    state.ws = ws;
    state.ending = false;
    ws.onopen = () => ws.send(JSON.stringify(hello));
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      // Strictly one at a time, in order: key changes must be applied before the messages that use them.
      inbox = inbox.then(() => handle(msg)).catch(() => {});
    };
    ws.onclose = () => {
      if (state.ws !== ws || state.ending) return;
      if (state.s && state.s.t) return reconnectSoon();
      // Never got in.
      $('#btn-join').disabled = false;
      if (document.body.dataset.view === 'v-join') return showJoinError(T('err.reach', 'Could not reach the room. Check your connection and try again.'));
      ended(['end.conn.t', 'Could not connect.'], ['end.conn.x', 'The connection dropped before you got in. If you opened this room, its owner link may already be used. Open a new one.']);
    };
  }

  function reconnectSoon() {
    if (!state.lostAt) state.lostAt = Date.now();
    if (document.body.dataset.view !== 'v-room') show('v-room'); // e.g. reopening after a refresh
    $('#reconnect').hidden = false;
    if (Date.now() - state.lostAt > RECONNECT_FOR_MS) {
      return ended(['end.lost.t', 'Signal lost.'], ['end.lost.x', 'You were away too long and lost your seat. The room is still sealed. You just can’t get back in.']);
    }
    clearTimeout(state.retry);
    state.retry = setTimeout(() => connect({ type: 'resume', ticket: state.s.t }), 1500);
  }

  // Returns true only if the message actually went out.
  const send = (obj) => {
    if (!state.ws || state.ws.readyState !== 1) return false;
    state.ws.send(JSON.stringify(obj));
    return true;
  };

  let inbox = Promise.resolve();
  async function handle(msg) {
    if (state.ending) return;
    switch (msg.type) {
      case 'joined': {
        const first = !state.joined;
        state.joined = true;
        state.lostAt = 0;
        $('#reconnect').hidden = true;
        state.name = msg.name;
        state.owner = !!msg.owner;
        state.ttl = msg.ttl;
        // Invite + owner secret are single-use: forget them. Keep only key + resume ticket (+ link for the owner).
        state.s = { k: state.s.k, t: msg.ticket, ls: state.owner ? state.s.ls : undefined, single: state.s.single };
        state.endsAt = Date.now() + (msg.endsIn || 0);
        if (state.owner) (msg.knocks || []).forEach(showKnock);
        saveSession(state.s);
        g.pid = msg.pid;
        g.leader = msg.leader;
        g.pubs.clear();
        for (const m of msg.members || []) await learnKey(m.pid, m.kx);
        if (!g.current) setSecure(false);
        enterRoom(msg, first);
        await announceKey(); // the leader answers with a fresh message key that includes us
        break;
      }
      case 'kx':
        if (await learnKey(msg.pid, msg.kx)) scheduleRotate();
        break;
      case 'leader':
        g.leader = msg.pid;
        scheduleRotate();
        break;
      case 'epoch':
        await receiveEpoch(msg);
        break;
      case 'presence':
        updateCounts(msg);
        if (msg.event === 'join') joinChime();
        if (msg.event !== 'join') { g.pubs.delete(msg.pid); scheduleRotate(); }
        system(msg.event === 'join' ? T('sys.join', '{name} joined.', { name: msg.name }) : msg.event === 'drop' ? T('sys.drop', '{name} lost connection and is gone.', { name: msg.name }) : T('sys.left', '{name} left.', { name: msg.name }));
        break;
      case 'msg': {
        const body = await openText(msg);
        if (state.ending) return; // room ended while decrypting: show nothing
        if (!body || typeof body.t !== 'string') return g.epochs.has(msg.e) && system(T('sys.nodecrypt', 'A message arrived that could not be decrypted.'));
        if (!accept(body, msg)) return;
        // The sender's name is also sealed inside the message, so the server can't relabel it.
        const verified = body.n === msg.from;
        addMessage(verified ? msg.from : T('unverified', '{name} ⚠ unverified', { name: msg.from }), body.t, verified && msg.pid === g.pid, msg.c);
        break;
      }
      case 'img': {
        const photo = await unsealPhoto(msg);
        if (state.ending) return;
        if (!photo) return g.epochs.has(msg.e) && system(T('sys.nodecrypt.photo', 'A photo arrived that could not be decrypted.'));
        if (!accept(photo.meta, msg)) return;
        const verified = photo.meta.n === msg.from;
        const label = verified ? msg.from : T('unverified', '{name} ⚠ unverified', { name: msg.from });
        if (photo.meta.kind === 'voice') addVoice(label, verified && msg.pid === g.pid, msg.c, photo);
        else addPhoto(label, verified && msg.pid === g.pid, msg.c, photo);
        break;
      }
      case 'error':
        if (msg.code === 'slow') return system(T('sys.slow', 'Slow down a little.'));
        if (msg.code === 'big') return system(T('sys.big', 'That was too large and was not sent.'));
        if (msg.code === 'gone') return ended(['end.gone.t', 'No way in.'], ['end.gone.x', 'This invite is used up, or the room no longer exists. Either way, there is nothing left to open.']);
        if (msg.code === 'left') return ended(['end.seat.t', 'Seat released.'], ['end.seat.x', 'You left this room, so you can’t come back. That’s the point.']);
        if (msg.code === 'denied') return ended(['end.denied.t', 'Not let in.'], ['end.denied.x', 'The host didn’t let you in. Nothing about you was kept.']);
        if (msg.code === 'timeout') return ended(['end.timeout.t', 'No answer.'], ['end.timeout.x', 'The host didn’t answer in 3 minutes. Ask them for a new invite.']);
        if (msg.code === 'nohost') return ended(['end.nohost.t', 'Host not here.'], ['end.nohost.x', 'This room needs the host to let people in, and the host isn’t in the room.']);
        if (msg.code === 'busy') return ended(['end.busy.t', 'Too many waiting.'], ['end.busy.x', 'Several people are already waiting to be let in. Try again in a minute.']);
        if (msg.code === 'forbidden') return system(T('sys.forbidden', 'Only the host can do that.'));
        return ended(['end.broke.t', 'Something broke.'], ['end.broke.x', 'The connection was refused.']);
      case 'waiting':
        $('#join-wait').hidden = false;
        $('#btn-join').hidden = true;
        break;
      case 'knock':
        showKnock(msg);
        joinChime(); // someone is at the door
        break;
      case 'knock-gone':
        document.querySelectorAll(`.knock[data-wid="${CSS.escape(String(msg.wid))}"]`).forEach((k) => k.remove());
        break;
      case 'revoked':
        updateCounts(msg);
        break;
      case 'end': {
        const why = {
          destroyed: [['end.destroyed.t', 'Destroyed.'], ['end.destroyed.x', 'The owner burned the room. Everyone was disconnected and everything was wiped.']],
          expired: [['end.gone.t2', 'Gone.'], ['end.expired.x', 'The room sat empty for 5 minutes and was purged.']],
          lifetime: [['end.life.t', 'Time’s up.'], ['end.life.x', 'The room reached its self-destruct time and was wiped.']],
          moved: [['end.moved.t', 'Opened elsewhere.'], ['end.moved.x', 'This seat was picked up in another tab.']],
        }[msg.reason] || [['end.gone.t2', 'Gone.'], ['end.over.x', 'The room has ended.']];
        return ended(...why);
      }
    }
  }

  // Host only: someone is waiting at the door.
  function showKnock({ wid, slot }) {
    if (!wid || document.querySelector(`.knock[data-wid="${CSS.escape(String(wid))}"]`)) return;
    const box = document.createElement('div');
    box.className = 'knock';
    box.dataset.wid = wid;
    const text = document.createElement('span');
    text.textContent = Number.isInteger(slot) ? T('knock.slot', 'Someone with link {n} wants to join.', { n: slot + 1 }) : T('knock.one', 'Someone wants to join.');
    const answer = (ok) => { send({ type: 'admit', wid, ok }); box.remove(); };
    box.append(text, button(T('btn.deny', 'Deny'), () => answer(false)), button(T('btn.allow', 'Allow'), () => answer(true), 'primary'));
    $('#knocks').append(box);
  }

  // Self-destruct countdown in the room bar (only for rooms with a short timer).
  let timerTick = null;
  let redrawTimer = () => {};
  function startTimer() {
    clearInterval(timerTick);
    const el = $('#room-timer');
    const draw = () => {
      const left = Math.max(0, state.endsAt - Date.now());
      if (!state.endsAt || left > 6 * 3600e3 + 60e3) { el.hidden = true; return; }
      const s = Math.floor(left / 1000);
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
      const ss = String(s % 60).padStart(2, '0');
      el.textContent = T('timer', 'self-destructs in {t}', { t: `${h ? `${h}:` : ''}${mm}:${ss}` });
      el.hidden = false;
      el.classList.toggle('soon', left < 60e3);
    };
    redrawTimer = draw;
    draw();
    timerTick = setInterval(draw, 1000);
  }

  function showJoinError(text) {
    const el = $('#join-err');
    el.textContent = text;
    el.hidden = false;
  }

  // ------------------------------------------------------------ room
  function enterRoom(msg, first) {
    $('#me-name').textContent = state.name;
    $('#btn-destroy').hidden = !state.owner;
    $('#btn-invite').hidden = !state.owner || !(state.s.ls && state.s.ls.length);
    paintTtl();
    paintWatermark(state.name);
    updateCounts(msg);
    startTimer();
    if (first) {
      show('v-room');
      system(T('sys.sealed', 'Sealed. You are {name}. Messages are end-to-end encrypted. Nothing is stored.', { name: state.name }));
      if (msg.members.length > 1) system(T('sys.here', 'Here: {names}.', { names: msg.members.map((m) => m.name).join(T('sep', ', ')) }));
    } else {
      system(T('sys.reconnected', 'Reconnected.'));
    }
    $('#input').focus();
  }

  function paintTtl() {
    $('#room-ttl').textContent = state.ttl
      ? T('ttl.after', 'messages vanish after {t}', { t: state.ttl < 60 ? T('unit.s', '{n}s', { n: state.ttl }) : T('unit.m', '{n}m', { n: state.ttl / 60 }) })
      : T('ttl.end', 'messages last until the room ends');
  }
  function paintCount() {
    $('#room-count').textContent = T('count.here', '{n} here', { n: state.count || 1 });
  }
  function updateCounts(msg) {
    state.count = msg.count;
    paintCount();
    $('#seats-left').textContent = msg.seatsLeft;
    if (state.owner && msg.seatsLeft === 0) $('#btn-invite').hidden = true;
  }

  const log = $('#log');
  function system(text) {
    const li = document.createElement('li');
    li.className = 'sys';
    li.textContent = text;
    append(li);
  }

  // Picks one of 8 name colours from the name itself, so every screen agrees.
  function colorIndex(name) {
    let h = 2166136261;
    for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 16777619); }
    return String((h >>> 0) % 8);
  }

  // Bubble frame shared by text and photos: name on top, content, then the vanish timer.
  function bubble(from, mine, color) {
    const li = document.createElement('li');
    li.className = mine ? 'msg mine' : 'msg';
    // The server gives each person a colour no one else in the room has; fall back to one from the name.
    li.dataset.c = Number.isInteger(color) && color >= 0 && color < 8 ? String(color) : colorIndex(from);
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = from;
    if (mine) {
      const you = document.createElement('span');
      you.className = 'you';
      you.textContent = T('you', ' (you)');
      who.append(you);
    }
    li.append(who);
    return li;
  }
  function finish(li) {
    if (state.ttl) {
      const bar = document.createElement('span');
      bar.className = 'fuse';
      bar.style.animationDuration = `${state.ttl}s`;
      li.append(bar);
      const id = setTimeout(() => { vanishTimers.delete(id); vanish(li); }, state.ttl * 1000);
      vanishTimers.add(id);
    }
    append(li);
    if (!li.classList.contains('mine')) noteUnread();
  }

  // ------------------------------------------------------------ quiet alerts: a count in the tab title, never text
  let unread = 0;
  let BASE_TITLE = document.title;
  function noteUnread() {
    if (!document.hidden) return;
    unread += 1;
    document.title = `(${unread}) NeverSaved`;
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && unread) { unread = 0; document.title = BASE_TITLE; }
  });

  // ------------------------------------------------------------ panic: Esc twice (or the Panic button)
  // Instantly tells the server we left, wipes everything in this tab, and reloads to a blank start page.
  let lastEsc = 0;
  function panic() {
    if (!['v-room', 'v-share', 'v-join'].includes(document.body.dataset.view)) return;
    try { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify({ type: 'leave' })); } catch {}
    document.body.classList.add('veiled');
    ended('', '');
    // Wipe everything except look-and-language preferences (they say nothing about the chat).
    try {
      const keep = ['neversaved.lang', 'neversaved.theme', 'neversaved.mode', 'neversaved.mute'].map((k) => [k, sessionStorage.getItem(k)]);
      sessionStorage.clear();
      keep.forEach(([k, v]) => { if (v) sessionStorage.setItem(k, v); });
    } catch {}
    location.replace('/');
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const now = Date.now();
    if (now - lastEsc < 700) panic();
    lastEsc = now;
  }, true);
  $('#btn-panic').addEventListener('click', panic);

  function addMessage(from, text, mine, color) {
    const li = bubble(from, mine, color);
    const body = document.createElement('p');
    body.className = 'body';
    body.dir = 'auto'; // Arabic and English messages each read in their own direction
    li.append(body);
    finish(li);
    scramble(body, text);
  }

  // Photos live only as a temporary in-memory link (blob URL) that is destroyed when they vanish.
  const photoUrls = new Set();
  const VIEW_ONCE_MS = 10000;
  function addPhoto(from, mine, color, { meta, bytes }) {
    const li = bubble(from, mine, color);
    li.classList.add('photo');
    if (meta.once && mine) {
      bytes.fill(0);
      li.append(note(T('photo.sent', 'View-once photo sent.')));
      return finish(li);
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: meta.mime }));
    bytes.fill(0);
    photoUrls.add(url);
    li.dataset.url = url;
    if (meta.once) {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'once';
      open.textContent = T('photo.once', 'View-once photo · tap to open');
      open.addEventListener('click', () => {
        open.replaceWith(picture(url));
        const id = setTimeout(() => { vanishTimers.delete(id); burnPhoto(li, T('photo.viewed', 'Photo viewed. It’s gone.')); }, VIEW_ONCE_MS);
        vanishTimers.add(id);
      }, { once: true });
      li.append(open);
    } else {
      li.append(picture(url));
    }
    finish(li);
  }
  // Voice notes: same encryption and vanish timer as photos, played from memory.
  function addVoice(from, mine, color, { meta, bytes }) {
    const li = bubble(from, mine, color);
    li.classList.add('photo', 'voice');
    const original = new Blob([bytes], { type: meta.mime }); // the Blob keeps its own copy
    bytes.fill(0);
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'auto';
    audio.setAttribute('controlsList', 'nodownload noplaybackrate');
    li.append(audio);
    finish(li);
    // Browser recordings (WebM) carry no length, so phones often play silence until you scrub.
    // Convert to plain WAV here, on this device, so it has an exact length and plays first time.
    playableVoice(original).then(({ blob, converted }) => {
      if (!li.isConnected || state.ending) return; // vanished or room ended meanwhile
      const url = URL.createObjectURL(blob);
      photoUrls.add(url);
      li.dataset.url = url;
      if (!converted) fixUnknownLength(audio);
      audio.src = url;
    });
  }

  // Decodes the voice note and re-encodes it as 16-bit mono WAV at 24 kHz (clear speech, ~3 MB per minute,
  // memory only). Falls back to the original file if this browser can't decode it.
  let voiceCtx = null;
  async function playableVoice(blob) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('no audio');
      voiceCtx = voiceCtx || new Ctx();
      const data = await blob.arrayBuffer();
      const buf = await new Promise((res, rej) => {
        const p = voiceCtx.decodeAudioData(data, res, rej);
        if (p && p.then) p.then(res, rej);
      });
      if (!buf || !buf.length) throw new Error('empty');
      return { blob: toWav(buf, 24000), converted: true };
    } catch {
      return { blob, converted: false };
    }
  }
  function toWav(buf, rate) {
    // Mix to mono, then resample with linear interpolation.
    const src = new Float32Array(buf.length);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < d.length; i++) src[i] += d[i] / buf.numberOfChannels;
    }
    const n = Math.max(1, Math.round(buf.duration * rate));
    const step = buf.length / n;
    const out = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
    out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
    str(36, 'data'); out.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const p = i * step, j = Math.floor(p), f = p - j;
      const v = (src[j] || 0) * (1 - f) + (src[j + 1] || 0) * f;
      const s = Math.max(-1, Math.min(1, v));
      out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    src.fill(0);
    return new Blob([out.buffer], { type: 'audio/wav' });
  }
  // Fallback for files without a length: jumping far ahead makes the player work the length out, then rewind.
  function fixUnknownLength(audio) {
    audio.addEventListener('loadedmetadata', () => {
      if (audio.duration !== Infinity && !Number.isNaN(audio.duration)) return;
      const back = () => { audio.removeEventListener('timeupdate', back); audio.currentTime = 0; };
      audio.addEventListener('timeupdate', back);
      audio.currentTime = 1e101;
    }, { once: true });
  }

  function picture(url) {
    const img = document.createElement('img');
    img.className = 'pic';
    img.src = url;
    img.alt = T('photo.alt', 'Photo');
    img.draggable = false;
    img.addEventListener('load', () => { if (log.scrollHeight - log.scrollTop - log.clientHeight < 400) log.scrollTop = log.scrollHeight; });
    return img;
  }
  function note(text) {
    const p = document.createElement('p');
    p.className = 'body note';
    p.textContent = text;
    return p;
  }
  function burnPhoto(li, text) {
    const url = li.dataset.url;
    if (url) { URL.revokeObjectURL(url); photoUrls.delete(url); delete li.dataset.url; }
    li.querySelectorAll('img, audio, .once').forEach((el) => { if (el.pause) el.pause(); el.remove(); });
    if (text && li.isConnected) li.querySelector('.who').after(note(text));
  }

  const vanishTimers = new Set();
  function vanish(li) {
    li.classList.add('gone');
    setTimeout(() => { burnPhoto(li); li.querySelectorAll('.body').forEach((b) => { b.textContent = ''; }); li.remove(); }, 600);
  }

  function append(li) {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    log.append(li);
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  const input = $('#input');
  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !state.key) return;
    if (!state.ws || state.ws.readyState !== 1) return system(T('sys.notconn', 'Not connected. Your message was not sent.'));
    const sealed = await sealText(text);
    if (!sealed) return system(T('sys.securing', 'Still securing the room. Try again in a moment.'));
    if (sealed.ct.length > 12000) return system(T('sys.toolong', 'That message is too long. Try splitting it up.'));
    send({ type: 'msg', ...sealed });
    input.value = '';
    autosize();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; };
  input.addEventListener('input', autosize);

  // ------------------------------------------------------------ emoji (built in, nothing loaded from elsewhere)
  const EMOJI = ('😀 😂 🤣 😊 😍 😘 😎 🤔 🙄 😏 😴 😭 😡 🥺 😳 🤯 🥳 😇 🤫 🤐 😬 🫣 😅 😉 ' +
    '👻 💀 👽 🤖 🙈 🙉 🙊 🕵️ 🧠 💭 👀 👁️ 🕶️ 🔒 🔑 🗝️ 💬 🤝 👍 👎 👏 🙏 💪 ✌️ 🤞 👌 🫡 👋 ' +
    '❤️ 🖤 🤍 💔 🔥 ✨ ⭐ 🌙 ⚡ 💯 ✅ ❌ ⚠️ 🎉 🍻 ☕ 🍕 🌹 🌊 🎧 📷 🚀').split(' ');
  const emojiPanel = $('#emoji-panel');
  const emojiBtn = $('#btn-emoji');
  for (const e of EMOJI) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = e;
    b.setAttribute('aria-label', e);
    b.addEventListener('click', () => {
      input.setRangeText(e, input.selectionStart, input.selectionEnd, 'end');
      input.focus();
      autosize();
    });
    emojiPanel.append(b);
  }
  const toggleEmoji = (open) => {
    emojiPanel.hidden = !open;
    emojiBtn.setAttribute('aria-expanded', String(open));
  };
  emojiBtn.addEventListener('click', () => toggleEmoji(emojiPanel.hidden));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !emojiPanel.hidden) toggleEmoji(false); });
  $('#composer').addEventListener('submit', () => toggleEmoji(false));

  // ------------------------------------------------------------ photos
  const MAX_SIDE = 1600;          // longest edge after shrinking
  const MAX_GIF_BYTES = 1000000;  // animated GIFs are sent as-is, up to 1 MB
  const MAX_PHOTO_CHARS = 1500000;
  const photoInput = $('#photo-input');
  $('#btn-photo').addEventListener('click', () => photoInput.click());
  photoInput.addEventListener('change', async () => {
    const file = photoInput.files && photoInput.files[0];
    photoInput.value = '';
    if (!file || !state.key) return;
    if (!state.ws || state.ws.readyState !== 1) return system(T('sys.notconn.photo', 'Not connected. Your photo was not sent.'));
    const started = Date.now();
    let prepared;
    let found;
    try {
      photoStatus(T('ps.check', 'Checking for hidden data…'));
      found = await scanMetadata(file);
      photoStatus(T('ps.remove', 'Removing location and hidden data…'));
      prepared = await preparePhoto(file);
      if (prepared.gifTrimmed) found.add('extra');
      // Keep the steps on screen long enough to read.
      await new Promise((r) => setTimeout(r, Math.max(0, 1100 - (Date.now() - started))));
    } catch (err) {
      return system(err.message || T('err.read', 'That image could not be read. Try a JPEG or PNG.'));
    } finally {
      photoStatus('');
    }
    if (!state.key) { prepared.bytes.fill(0); return; }

    // Preview, what was removed, and the "view once" choice, before anything is sent.
    const previewUrl = URL.createObjectURL(new Blob([prepared.bytes], { type: prepared.mime }));
    try {
      const box = document.createElement('div');
      box.className = 'photo-confirm';
      const img = document.createElement('img');
      img.src = previewUrl;
      img.alt = T('photo.preview', 'Photo preview');
      const label = document.createElement('label');
      const once = document.createElement('input');
      once.type = 'checkbox';
      label.append(once, document.createTextNode(' ' + T('photo.viewonce', 'View once (opens for 10 seconds, then it’s gone)')));
      box.append(img, scrubReport(found), label);
      const ok = await ask(T('photo.ask.t', 'Send this photo?'), T('photo.ask.x', 'It’s encrypted on this device before it’s sent.'), T('btn.send', 'Send'), false, box);
      if (!ok || !state.key) return;
      photoStatus(T('ps.enc', 'Encrypting…'));
      const sealed = await sealPhoto({ n: state.name, mime: prepared.mime, once: once.checked }, prepared.bytes);
      if (!sealed) return system(T('sys.securing.photo', 'Still securing the room. Your photo was not sent.'));
      if (sealed.ct.length > MAX_PHOTO_CHARS) return system(T('sys.photo.big', 'That photo is too large to send.'));
      if (!send({ type: 'img', ...sealed })) system(T('sys.drop.photo', 'Connection dropped. Your photo was not sent.'));
    } finally {
      photoStatus('');
      URL.revokeObjectURL(previewUrl);
      prepared.bytes.fill(0);
    }
  });

  // ------------------------------------------------------------ voice notes (tap mic → recording bar → Send)
  const MAX_VOICE_SECONDS = 60;
  let rec = null;
  $('#btn-voice').addEventListener('click', startVoice);
  $('#rec-cancel').addEventListener('click', () => stopVoice(false));
  $('#rec-send').addEventListener('click', () => stopVoice(true));
  async function startVoice() {
    if (rec || !g.current) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      return system(T('voice.unsupported', 'Voice notes aren’t supported in this browser.'));
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return system(T('voice.mic', 'Microphone access is blocked. Allow it for this site to send voice notes.'));
    }
    if (rec || state.ending) { stream.getTracks().forEach((t) => t.stop()); return; }
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
    rec = { mr, stream, chunks: [], started: Date.now(), send: false, tick: null };
    mr.ondataavailable = (e) => { if (rec && e.data.size) rec.chunks.push(e.data); };
    mr.onstop = finishVoice;
    mr.start(250);
    $('#rec-bar').hidden = false;
    $('#btn-voice').setAttribute('aria-pressed', 'true');
    rec.tick = setInterval(() => {
      const s = Math.floor((Date.now() - rec.started) / 1000);
      $('#rec-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      if (s >= MAX_VOICE_SECONDS) stopVoice(true);
    }, 250);
  }
  function stopVoice(sendIt) {
    if (!rec) return;
    rec.send = sendIt;
    clearInterval(rec.tick);
    if (rec.mr.state !== 'inactive') rec.mr.stop();
    else finishVoice();
  }
  async function finishVoice() {
    const r = rec;
    if (!r) return;
    rec = null;
    r.stream.getTracks().forEach((t) => t.stop()); // microphone off straight away
    $('#rec-bar').hidden = true;
    $('#rec-time').textContent = '0:00';
    $('#btn-voice').removeAttribute('aria-pressed');
    if (!r.send || state.ending) return;
    const mime = (r.mr.mimeType || 'audio/webm').split(';')[0];
    if (!VOICE_TYPES.includes(mime)) return system(T('voice.format', 'This browser records in a format that can’t be sent.'));
    const bytes = new Uint8Array(await new Blob(r.chunks, { type: mime }).arrayBuffer());
    r.chunks.length = 0;
    try {
      if (bytes.length < 200) return system(T('voice.empty', 'That voice note was empty.'));
      const sealed = await sealPhoto({ n: state.name, mime, kind: 'voice' }, bytes);
      if (!sealed) return system(T('sys.securing.voice', 'Still securing the room. Your voice note was not sent.'));
      if (sealed.ct.length > MAX_PHOTO_CHARS) return system(T('voice.long', 'That voice note is too long.'));
      if (!send({ type: 'img', ...sealed })) system(T('sys.drop.voice', 'Connection dropped. Your voice note was not sent.'));
    } finally {
      bytes.fill(0);
    }
  }

  // Loader line above the message bar.
  function photoStatus(text) {
    const el = $('#photo-status');
    $('#photo-status-text').textContent = text;
    el.hidden = !text;
  }

  // What the preview says was removed. Values themselves are never read or shown.
  const SCRUB_LABELS = {
    gps: ['scrub.gps', 'Location (GPS)'],
    device: ['scrub.device', 'Phone or camera model'],
    date: ['scrub.date', 'Date and time taken'],
    software: ['scrub.software', 'Editing app details'],
    exif: ['scrub.exif', 'Camera settings'],
    comment: ['scrub.comment', 'Hidden comments'],
    extra: ['scrub.extra', 'Other hidden data'],
    unknown: ['scrub.unknown', 'Any hidden data this file type can carry'],
  };
  function scrubReport(found) {
    const wrap = document.createElement('div');
    wrap.className = 'scrub';
    const title = document.createElement('p');
    title.className = 'scrub-title';
    const list = document.createElement('ul');
    const keys = Object.keys(SCRUB_LABELS).filter((k) => found.has(k));
    if (keys.length) {
      title.textContent = T('scrub.removed', 'Removed before sending');
      for (const k of keys) {
        const li = document.createElement('li');
        li.textContent = T(...SCRUB_LABELS[k]);
        list.append(li);
      }
    } else {
      title.textContent = T('scrub.none', 'No hidden data found');
      const li = document.createElement('li');
      li.textContent = T('scrub.resaved', 'Re-saved clean anyway');
      list.append(li);
    }
    wrap.append(title, list);
    return wrap;
  }

  // Looks (read-only) at the original file to report what hidden data it carries.
  async function scanMetadata(file) {
    const found = new Set();
    const b = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
    const str = (o, n) => String.fromCharCode(...b.subarray(o, Math.min(b.length, o + n)));
    try {
      if (b[0] === 0xff && b[1] === 0xd8) {                    // JPEG: walk the header segments
        let p = 2;
        while (p + 4 <= b.length && b[p] === 0xff) {
          const m = b[p + 1];
          if (m === 0xda || m === 0xd9) break;                 // image data starts
          const len = (b[p + 2] << 8) | b[p + 3];
          const s = p + 4;
          if (m === 0xe1 && str(s, 6) === 'Exif\0\0') readExif(b, s + 6, found);
          else if (m === 0xe1 && str(s, 29).startsWith('http://ns.adobe.com/xap')) found.add('extra');
          else if (m === 0xed || m === 0xe2 && str(s, 4) === 'MPF\0') found.add('extra');
          else if (m === 0xfe) found.add('comment');
          p += 2 + len;
        }
      } else if (str(1, 3) === 'PNG') {                       // PNG: walk the chunks
        let p = 8;
        while (p + 8 <= b.length) {
          const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
          const type = str(p + 4, 4);
          if (type === 'eXIf') readExif(b, p + 8, found);
          else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') found.add('extra');
          else if (type === 'tIME') found.add('date');
          if (type === 'IEND') break;
          p += 12 + len;
        }
      } else if (str(0, 4) !== 'GIF8') {
        found.add('unknown');                                  // HEIC, WebP, …: can't inspect, cleaned anyway
      }
    } catch { found.add('unknown'); }
    return found;
  }
  function readExif(b, t, found) {
    found.add('exif');
    const le = b[t] === 0x49;                                  // "II" = little-endian
    const u16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
    const u32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3])) >>> 0;
    const ifd = (off, depth) => {
      const o = t + off;
      if (depth > 2 || o + 2 > b.length) return;
      const n = u16(o);
      for (let i = 0; i < n && o + 14 + i * 12 <= b.length; i++) {
        const e = o + 2 + i * 12;
        const tag = u16(e);
        if (tag === 0x8825) found.add('gps');
        else if (tag === 0x010f || tag === 0x0110 || tag === 0xa433 || tag === 0xa434) found.add('device');
        else if (tag === 0x0132 || tag === 0x9003 || tag === 0x9004) found.add('date');
        else if (tag === 0x0131) found.add('software');
        else if (tag === 0x8769) ifd(u32(e + 8), depth + 1);   // camera sub-section
      }
    };
    if (t + 8 <= b.length) ifd(u32(t + 4), 0);
  }

  async function preparePhoto(file) {
    if (!file.type.startsWith('image/')) throw new Error(T('err.notimage', 'That file isn’t an image.'));
    // Trust the file's contents, not its name: a renamed photo must still be cleaned.
    const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
    if (String.fromCharCode(...head.subarray(0, 4)) === 'GIF8') {
      if (file.size > MAX_GIF_BYTES) throw new Error(T('err.gifbig', 'That GIF is over 1 MB. Try a smaller one.'));
      const original = new Uint8Array(await file.arrayBuffer());
      const clean = cleanGif(original);
      if (!clean) throw new Error(T('err.gifread', 'That GIF couldn’t be read.'));
      return { mime: 'image/gif', bytes: clean, gifTrimmed: clean.length < original.length };
    }
    // Redrawing onto a blank canvas drops all hidden data (GPS location, phone model, date).
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
    if (!bmp) throw new Error(T('err.imgtype', 'That image type isn’t supported here. Try a JPEG or PNG.'));
    try {
      // Shrink until it fits: lower quality first, then smaller size.
      for (const [side, quality] of [[MAX_SIDE, 0.82], [MAX_SIDE, 0.7], [1280, 0.7], [1024, 0.65], [800, 0.6]]) {
        const bytes = await drawJpeg(bmp, side, quality);
        if (bytes.length <= MAX_JPEG_BYTES) return { mime: 'image/jpeg', bytes };
        bytes.fill(0);
      }
      throw new Error(T('err.detailed', 'That photo is too detailed to send. Try a smaller one.'));
    } finally {
      if (bmp.close) bmp.close();
    }
  }
  const MAX_JPEG_BYTES = 1000000;
  async function drawJpeg(bmp, maxSide, quality) {
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error(T('err.prepare', 'That image could not be prepared.'));
    return new Uint8Array(await blob.arrayBuffer());
  }

  // Rebuilds a GIF keeping only what's needed to show it: the picture data, frame timing and the
  // looping flag. Comments, XMP and any other embedded metadata are dropped. Returns null if malformed.
  function cleanGif(src) {
    const out = [];
    let p = 0;
    const need = (n) => { if (p + n > src.length) throw new Error('short'); };
    const copy = (n) => { need(n); for (let i = 0; i < n; i++) out.push(src[p++]); };
    const copySubBlocks = () => { for (;;) { need(1); const n = src[p]; copy(1); if (n === 0) return; copy(n); } };
    const skipSubBlocks = () => { for (;;) { need(1); const n = src[p++]; if (n === 0) return; need(n); p += n; } };
    try {
      copy(6);                                   // "GIF87a" / "GIF89a"
      need(7);
      const packed = src[p + 4];
      copy(7);                                   // logical screen descriptor
      if (packed & 0x80) copy(3 * (1 << ((packed & 7) + 1))); // global colour table
      for (;;) {
        need(1);
        const b = src[p];
        if (b === 0x3b) { copy(1); break; }      // trailer
        if (b === 0x2c) {                        // image: descriptor, optional local table, data
          need(10);
          const lp = src[p + 9];
          copy(10);
          if (lp & 0x80) copy(3 * (1 << ((lp & 7) + 1)));
          copy(1);                               // LZW minimum code size
          copySubBlocks();
        } else if (b === 0x21) {                 // extension
          need(2);
          const label = src[p + 1];
          const isLoop = label === 0xff && p + 14 <= src.length &&
            String.fromCharCode(...src.subarray(p + 3, p + 14)) === 'NETSCAPE2.0';
          if (label === 0xf9 || isLoop) { copy(2); copySubBlocks(); } // frame timing / looping: keep
          else { p += 2; skipSubBlocks(); }      // comments, XMP, anything else: drop
        } else {
          return null;
        }
      }
      return new Uint8Array(out);
    } catch { return null; }
  }

  // ------------------------------------------------------------ leave / destroy / invite
  $('#btn-leave').addEventListener('click', async () => {
    const ok = await ask(T('leave.t', 'Leave the room?'), state.owner
      ? T('leave.x.owner', 'You can’t come back, and you lose the power to destroy the room. It will be purged 5 minutes after the last person leaves.')
      : T('leave.x', 'You can’t come back. Getting back in would need a new invite.'), T('btn.leave', 'Leave'));
    if (!ok) return;
    send({ type: 'leave' });
    ended(['end.left.t', 'You left.'], ['end.left.x', 'Your seat is released. Nothing you saw here was saved on this device or on the server.']);
  });

  $('#btn-destroy').addEventListener('click', async () => {
    const ok = await ask(T('destroy.t', 'Destroy this room?'), T('destroy.x', 'Everyone is disconnected now and the room is wiped from the server. This can’t be undone.'), T('btn.destroy', 'Destroy'), true);
    if (ok) send({ type: 'destroy' });
  });

  $('#btn-invite').addEventListener('click', () => {
    const left = $('#seats-left').textContent;
    ask(left === '1' ? T('inv.left.one', '1 invite left') : T('inv.left.many', '{n} invites left', { n: left }),
      state.s.single ? T('inv.x.single', 'Each link works once. Cancel any you no longer want used.') : T('inv.x.shared', 'Same link as before. Each join uses one invite.'),
      T('btn.done', 'Done'), false, linkRows(true), true);
  });

  $('#fp-btn').addEventListener('click', () => ask(T('fp.t', 'Room key fingerprint'), T('fp.x', 'Everyone in this room should see {fp}. Compare it out loud or by another channel. If it differs, someone has a different link.', { fp: $('#fingerprint').textContent }), T('btn.ok', 'OK'), false, null, true));

  // ------------------------------------------------------------ end: wipe everything
  let endSpec = null;
  function paintEnded() {
    if (!endSpec) return;
    const title = R(endSpec[0]);
    $('#end-title').textContent = title;
    $('#end-title').dataset.text = title;
    $('#end-text').textContent = R(endSpec[1]);
  }
  function ended(title, text) {
    state.ending = true;
    clearTimeout(state.retry);
    try { if (state.ws) state.ws.close(); } catch {}
    state.ws = null;
    state.key = null;
    wipeKeys();
    state.s = null;
    state.name = '';
    state.owner = false;
    state.joined = false;
    state.lostAt = 0;
    clearSession();
    vanishTimers.forEach(clearTimeout);
    vanishTimers.clear();
    photoUrls.forEach((u) => URL.revokeObjectURL(u));
    photoUrls.clear();
    log.replaceChildren();
    input.value = '';
    toggleEmoji(false);
    $('#me-name').textContent = '';
    $('#watermark').style.backgroundImage = 'none';
    $('#dlg-extra').replaceChildren();
    $('#dlg-text').textContent = '';
    $('#reconnect').hidden = true;
    $('#fingerprint').textContent = '····';
    stopVoice(false);
    $('#share-links').replaceChildren();
    $('#knocks').replaceChildren();
    clearInterval(timerTick);
    $('#room-timer').hidden = true;
    if (navigator.clipboard && document.hasFocus()) navigator.clipboard.writeText('').catch(() => {});
    endSpec = [title, text];
    paintEnded();
    settleDialog(false);
    show('v-ended');
  }

  // ------------------------------------------------------------ dialog
  function ask(title, text, okLabel, danger = false, extra = null, noCancel = false) {
    const dlg = $('#dlg');
    $('#dlg-title').textContent = title;
    $('#dlg-text').textContent = text;
    $('#dlg-extra').replaceChildren(...(extra ? [extra] : []));
    $('#dlg-ok').textContent = okLabel;
    $('#dlg-ok').classList.toggle('danger', danger);
    $('#dlg-cancel').hidden = noCancel;
    if (dlg.open || dialogResolve) settleDialog(false); // a new question cancels any open one
    dlg.showModal();
    return new Promise((resolve) => { dialogResolve = resolve; });
  }
  let dialogResolve = null;
  function settleDialog(ok) {
    const dlg = $('#dlg');
    if (dlg.open) dlg.close();
    const r = dialogResolve;
    dialogResolve = null;
    if (r) r(ok);
  }
  $('#dlg-ok').addEventListener('click', () => settleDialog(true));
  $('#dlg-cancel').addEventListener('click', () => settleDialog(false));
  $('#dlg').addEventListener('cancel', (e) => { e.preventDefault(); settleDialog(false); }); // Esc

  // ------------------------------------------------------------ screenshot deterrents (browser can't fully block)
  const shield = $('#shield');
  const inRoom = () => document.body.dataset.view === 'v-room';
  function veil() {
    if (!inRoom()) return;
    document.body.classList.add('veiled');
    shield.hidden = false;
  }
  function unveil() {
    document.body.classList.remove('veiled');
    shield.hidden = true;
  }
  window.addEventListener('blur', veil);
  window.addEventListener('focus', unveil);
  document.addEventListener('visibilitychange', () => { if (document.hidden) veil(); });
  shield.addEventListener('click', unveil);
  document.addEventListener('mouseleave', veil);
  document.addEventListener('mouseenter', () => { if (document.hasFocus()) unveil(); });
  document.addEventListener('keydown', (e) => {
    // Print Screen, Win+Shift+S, Cmd+Shift+3/4/5: hide first, ask questions later.
    if (e.key === 'PrintScreen' || (e.shiftKey && (e.metaKey || e.key === 'Meta' || e.key === 'OS'))) {
      veil();
      if (navigator.clipboard) navigator.clipboard.writeText('').catch(() => {});
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'PrintScreen') { veil(); if (navigator.clipboard) navigator.clipboard.writeText('').catch(() => {}); }
  });
  // No copying, dragging, or right-clicking chat text (the message box still works normally).
  for (const ev of ['copy', 'cut', 'dragstart', 'contextmenu']) {
    log.addEventListener(ev, (e) => e.preventDefault());
  }
  window.addEventListener('beforeprint', veil);

  function paintWatermark(name) {
    const safe = name.replace(/[^A-Za-z0-9 ]/g, '');
    const wmColor = (getComputedStyle(document.documentElement).getPropertyValue('--wm').trim().match(/^#[0-9a-fA-F]{3,8}$/) || ['#9fffc9'])[0];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="150"><text x="10" y="90" transform="rotate(-24 130 75)" font-family="monospace" font-size="15" fill="${wmColor}" fill-opacity="0.07">${safe} · ${safe}</text></svg>`;
    $('#watermark').style.backgroundImage = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
  }

  // ------------------------------------------------------------ "decrypt" reveal effect
  const GLYPHS = '░▒▓█<>/\\|=+*#%&@$01ABCDEF';
  function scramble(el, text) {
    el.dataset.text = text;
    if (reducedMotion || document.hidden || theme === 'ghost' || text.length > 400) { el.textContent = text; return; }
    const frames = 14;
    let f = 0;
    const tick = () => {
      if (!el.isConnected && f > 0) return;
      const reveal = Math.floor((f / frames) * text.length);
      let out = text.slice(0, reveal);
      for (let i = reveal; i < text.length; i++) {
        out += /\s/.test(text[i]) ? text[i] : GLYPHS[(Math.random() * GLYPHS.length) | 0];
      }
      el.textContent = out;
      if (++f <= frames) setTimeout(tick, 28);
      else el.textContent = text;
    };
    tick();
  }

  // Language switched (no reload): repaint everything that JS wrote into the page.
  window.addEventListener('nsi18n', () => {
    paintHeadline();
    paintModeHint();
    repaintMode();
    paintPlaceholder();
    if (state.name) { paintTtl(); paintCount(); redrawTimer(); }
    if (document.body.dataset.view === 'v-share' && state.s) renderShare();
    if (document.body.dataset.view === 'v-ended') paintEnded();
    if (!unread) BASE_TITLE = document.title;
  });

  boot().catch(() => ended(['end.broken.t', 'Broken link.'], ['end.open.x', 'This link could not be opened.']));
})();
