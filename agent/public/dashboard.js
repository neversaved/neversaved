'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const el = (tag, props = {}, kids = []) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of [].concat(kids)) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  };
  const link = (url, text) => (/^https:\/\//.test(url || '') ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: text || url }) : '');

  let S = null;
  let editing = new Set(); // drafts the user is typing in: don't overwrite them on refresh
  const fmt = (iso) => {
    if (!iso) return '';
    return new Intl.DateTimeFormat('en-GB', { timeZone: S.tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
  };
  const place = (d) => ({ reddit: d.target ? `Reddit r/${d.target}` : 'Reddit', mastodon: 'Mastodon', hackernews: 'Hacker News', producthunt: 'Product Hunt' }[d.platform]);
  const MANUAL_SUBMIT = { hackernews: 'https://news.ycombinator.com/submit', producthunt: 'https://www.producthunt.com/posts/new' };
  // Where to open to post a manual draft by hand. Reddit depends on the subreddit; a no-subreddit post
  // goes to your own profile when we know your handle (replies open the thread instead).
  const submitUrl = (d) => {
    if (d.platform !== 'reddit') return MANUAL_SUBMIT[d.platform] || '';
    if (d.kind === 'reply') return '';
    if (d.target) return `https://www.reddit.com/r/${d.target}/submit`;
    const u = S.settings.redditUser;
    return u ? `https://www.reddit.com/user/${u}/submit` : 'https://www.reddit.com/submit';
  };

  async function api(path, body) {
    const res = await fetch(`api/${path}`, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NS-Agent': '1' }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.why || data.error || res.status);
    return data;
  }

  // ---------------------------------------------------------------- header + cards
  function renderTop() {
    const paused = S.settings.paused;
    const pill = $('#state-pill');
    pill.textContent = S.running ? 'Researching…' : paused ? 'Paused' : 'Running';
    pill.className = `pill ${paused ? 'off' : 'on'}`;
    $('#btn-pause').textContent = paused ? 'Resume' : 'Pause';
    $('#btn-run').disabled = S.running;
    $('#btn-reddit').disabled = S.running;

    const t = S.days[0] || { visits: 0, rooms: 0, joins: 0 };
    const week = S.days.slice(0, 7).reduce((a, d) => ({ visits: a.visits + d.visits, rooms: a.rooms + d.rooms }), { visits: 0, rooms: 0 });
    const fromPosts = S.drafts.reduce((a, d) => ({ visits: a.visits + d.results.visits, rooms: a.rooms + d.results.rooms }), { visits: 0, rooms: 0 });
    const cards = [
      [S.live ? S.live.peopleNow : '–', 'people in rooms now'],
      [t.visits, 'visits today'],
      [t.rooms, 'rooms opened today'],
      [week.rooms, 'rooms opened, 7 days'],
      [fromPosts.visits, 'visits from our posts'],
      [fromPosts.rooms, 'rooms from our posts'],
      [`$${S.spend.usd.toFixed(2)}`, `Claude spend ${S.spend.month} (of $${S.settings.monthlyBudgetUsd})`, S.spend.usd >= S.settings.monthlyBudgetUsd],
      [`${S.postedToday.reddit}/${S.settings.perDay.reddit} · ${S.postedToday.mastodon}/${S.settings.perDay.mastodon}`, 'posted today: Reddit · Mastodon'],
    ];
    $('#cards').replaceChildren(...cards.map(([v, l, warn]) => el('div', { class: `card${warn ? ' warn' : ''}` }, [el('b', { text: v }), el('span', { text: l })])));
  }

  // ---------------------------------------------------------------- status lights + "needs you"
  function openTab(name) {
    if (name === 'status') return $('.status-panel').scrollIntoView({ behavior: 'smooth' });
    const b = document.querySelector(`[data-tab="${name}"]`);
    if (b) { b.click(); b.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }
  function renderHealth() {
    const h = S.health;
    $('#status-list').replaceChildren(...h.items.map((i) => el('li', { class: i.state }, [
      el('span', { class: `dot ${i.state}`, title: i.state }),
      el('span', { class: 'label', text: i.label }),
      el('span', { class: 'text', text: i.at ? `${i.text} ${fmt(i.at)}` : i.text }),
      i.fix && i.state !== 'ok' ? el('span', { class: 'fix', text: `→ ${i.fix}` }) : null,
    ])));
    $('#checked').textContent = h.checkedAt ? `Connections tested ${fmt(h.checkedAt)}` : 'Testing connections…';
    const box = $('#needs');
    if (!h.needs.length) {
      box.replaceChildren(el('div', { class: 'allgood' }, [el('span', { class: 'dot ok' }), 'All good. Nothing needs you right now.']));
    } else {
      box.replaceChildren(...h.needs.map((n) => el('button', { type: 'button', class: n.state, onclick: () => openTab(n.tab) }, [el('span', { class: `dot ${n.state}` }), n.text])));
    }
    const bad = h.items.some((i) => i.state === 'bad') || h.needs.length;
    document.title = `${bad ? `(${h.needs.length}) ` : ''}NeverSaved · promo agent`;
  }

  // ---------------------------------------------------------------- queue
  function draftCard(d) {
    const n = $('#draft-tpl').content.firstElementChild.cloneNode(true);
    n.dataset.id = d.id;
    // Manual = no posting API: other platforms, Mastodon replies, and Reddit until its API is connected.
    const manual = !['reddit', 'mastodon'].includes(d.platform)
      || (d.platform === 'mastodon' && d.kind === 'reply')
      || (d.platform === 'reddit' && !S.configured.reddit);
    $('.meta', n).append(...[
      el('span', { class: 'tag', text: place(d) }),
      el('span', { text: d.kind === 'reply' ? 'reply' : 'new post' }),
      el('span', { class: `risk-${d.risk}`, text: `${d.risk} risk` }),
      el('span', { text: d.ref }),
      el('span', { text: fmt(d.createdAt) }),
      d.replyToUrl ? link(d.replyToUrl, 'open thread') : null,
      d.status !== 'pending' ? el('span', { class: 'tag', text: d.status }) : null,
    ].filter(Boolean));
    const title = $('.title', n);
    if (d.title || (d.kind === 'post' && d.platform !== 'mastodon')) title.value = d.title; else title.hidden = true;
    $('.body', n).value = d.body;
    // Reddit: show where to post and the rule verdict up front — that's the guidance you need.
    if (d.platform === 'reddit') {
      const venue = d.kind === 'reply' ? 'reply to the linked thread' : d.target ? `r/${d.target}` : 'your own Reddit profile';
      const where = $('.where', n);
      where.hidden = false;
      where.append(el('b', { text: `Where to post: ${venue}` }));
      if (d.rulesCheck) where.append(` — ${d.rulesCheck}`);
    }
    $('.why', n).textContent = d.rationale;
    $('.rules', n).textContent = d.rulesCheck ? `Rules: ${d.rulesCheck}` : '';
    $('.sources', n).append(...d.sources.map((s) => el('li', {}, link(s))));
    for (const f of [title, $('.body', n)]) {
      f.addEventListener('input', () => editing.add(d.id));
      if (!['pending', 'failed'].includes(d.status)) f.readOnly = true;
    }
    // Image picker (Mastodon only — it posts native images; other platforms show the card via the link)
    const imgpick = $('.imgpick', n);
    const image = $('.image', n);
    const thumb = $('.thumb', n);
    const editable = ['pending', 'failed'].includes(d.status);
    if (d.platform === 'mastodon' && d.kind === 'post') {
      imgpick.hidden = false;
      image.value = d.image || '';
      const showThumb = () => { if (image.value) { thumb.src = `media/${image.value}.png`; thumb.hidden = false; } else thumb.hidden = true; };
      showThumb();
      image.disabled = !editable;
      image.addEventListener('change', () => { editing.add(d.id); showThumb(); });
    }
    const act = (label, fn, cls) => el('button', { type: 'button', class: cls || '', text: label, onclick: async (e) => {
      e.target.disabled = true;
      try { await fn(); editing.delete(d.id); await refresh(); } catch (err) { alert(err.message); e.target.disabled = false; }
    } });
    const save = () => api(`drafts/${d.id}/edit`, { title: title.value, body: $('.body', n).value, ...(d.platform === 'mastodon' ? { image: image.value } : {}) });
    const actions = $('.actions', n);
    const add = actions.append.bind(actions);
    actions.append = (...kids) => add(...kids.filter(Boolean)); // skip empty links
    if (d.error) actions.append(el('span', { class: 'err', text: d.error }));
    if (d.status === 'pending') {
      if (manual) {
        const openUrl = submitUrl(d);
        actions.append(
          act('Copy text', async () => { await save(); await navigator.clipboard.writeText([title.value, $('.body', n).value].filter(Boolean).join('\n\n')); }),
          openUrl ? link(openUrl, 'Open submit page') : (d.replyToUrl ? link(d.replyToUrl, 'Open thread') : null),
          act('Mark posted', async () => { await save(); const url = prompt('Link to your post (optional):') || ''; await api(`drafts/${d.id}/posted`, { url }); }, 'primary'),
        );
      } else {
        actions.append(act(`Approve for ${place(d)}`, async () => { await save(); await api(`drafts/${d.id}/approve`, {}); }, 'primary'));
      }
      actions.append(act('Save edits', save), act('Reject', () => api(`drafts/${d.id}/reject`, {}), 'danger'));
    } else if (d.status === 'approved') {
      actions.append(el('span', { class: 'hint', text: S.settings.paused ? 'Approved. Waiting: the agent is paused.' : 'Approved. Posts at the next free slot within your limits.' }),
        act('Cancel', () => api(`drafts/${d.id}/reject`, {}), 'danger'));
    } else if (d.status === 'failed') {
      actions.append(act('Try again', async () => { await save(); await api(`drafts/${d.id}/retry`, {}); }), act('Reject', () => api(`drafts/${d.id}/reject`, {}), 'danger'));
    }
    return n;
  }

  function renderQueue() {
    const list = S.drafts.filter((d) => ['pending', 'approved', 'posting', 'failed'].includes(d.status));
    $('#n-pending').textContent = list.length ? `(${list.length})` : '';
    const box = $('#tab-queue');
    if (!list.length) return box.replaceChildren(el('p', { class: 'empty', text: 'Nothing waiting. Press "Research now", or Resume to let it run on its schedule.' }));
    // keep cards the user is typing in
    const keep = new Map([...box.querySelectorAll('.draft')].filter((n) => editing.has(n.dataset.id)).map((n) => [n.dataset.id, n]));
    box.replaceChildren(...list.map((d) => keep.get(d.id) || draftCard(d)));
  }

  function renderDone() {
    const list = S.drafts.filter((d) => d.status === 'posted');
    if (!list.length) return $('#tab-done').replaceChildren(el('p', { class: 'empty', text: 'Nothing posted yet.' }));
    $('#tab-done').replaceChildren(el('table', {}, [
      el('tr', {}, ['When', 'Where', 'Post', 'Tag', 'Visits', 'Rooms'].map((h) => el('th', { text: h }))),
      ...list.map((d) => el('tr', {}, [
        el('td', { text: fmt(d.postedAt) }),
        el('td', { text: `${place(d)}${d.postedBy ? ' (by you)' : ''}` }),
        el('td', {}, d.postedUrl ? link(d.postedUrl, d.title || d.body.slice(0, 60)) : (d.title || d.body.slice(0, 60))),
        el('td', { text: d.ref }),
        el('td', { class: 'n', text: d.results.visits }),
        el('td', { class: 'n', text: d.results.rooms }),
      ])),
    ]));
  }

  function renderLog() {
    if (!S.log.length) return $('#tab-log').replaceChildren(el('p', { class: 'empty', text: 'No activity yet.' }));
    $('#tab-log').replaceChildren(el('table', {}, [
      el('tr', {}, ['When', 'What', ''].map((h) => el('th', { text: h }))),
      ...S.log.map((e) => el('tr', { class: `log-${e.kind}` }, [el('td', { text: fmt(e.t) }), el('td', { text: e.kind }), el('td', { text: e.msg })])),
    ]));
  }

  function renderDays() {
    if (!S.days.length) return $('#tab-days').replaceChildren(el('p', { class: 'empty', text: 'No totals yet. They appear once the agent can read NeverSaved\'s counters.' }));
    $('#tab-days').replaceChildren(
      el('p', { class: 'hint', text: `Days in ${S.tz} time. All of NeverSaved, not only visits from posts.` }),
      el('table', {}, [
        el('tr', {}, ['Day', 'Visits', 'Rooms opened', 'People let in'].map((h) => el('th', { text: h }))),
        ...S.days.map((d) => el('tr', {}, [el('td', { text: d.day }), el('td', { class: 'n', text: d.visits }), el('td', { class: 'n', text: d.rooms }), el('td', { class: 'n', text: d.joins })])),
      ]),
    );
  }

  let settingsFilled = false;
  function fillSettings() {
    if (settingsFilled) return;
    settingsFilled = true;
    const f = $('#settings');
    for (const input of f.elements) {
      if (!input.name) continue;
      const v = input.name.split('.').reduce((o, k) => (o == null ? o : o[k]), S.settings);
      if (v !== undefined) input.value = v;
    }
  }

  async function refresh() {
    S = await api('state');
    renderTop(); renderHealth(); renderQueue(); renderDone(); renderLog(); renderDays(); fillSettings();
  }

  // ---------------------------------------------------------------- events
  for (const b of document.querySelectorAll('[data-tab]')) {
    b.addEventListener('click', () => {
      for (const x of document.querySelectorAll('[data-tab]')) x.classList.toggle('on', x === b);
      for (const t of document.querySelectorAll('.tab')) t.hidden = t.id !== `tab-${b.dataset.tab}`;
    });
  }
  $('#btn-check').addEventListener('click', async (e) => {
    e.target.disabled = true;
    $('#checked').textContent = 'Testing connections…';
    try { await api('check', {}); await refresh(); } catch (err) { alert(err.message); }
    e.target.disabled = false;
  });
  $('#btn-pause').addEventListener('click', async () => { await api('settings', { paused: !S.settings.paused }); refresh(); });
  $('#btn-run').addEventListener('click', async () => {
    $('#btn-run').disabled = true;
    try { await api('run', {}); } catch (err) { alert(err.message); }
    setTimeout(refresh, 800);
  });
  $('#btn-reddit').addEventListener('click', async () => {
    $('#btn-reddit').disabled = true;
    try { await api('run', { only: 'reddit' }); } catch (err) { alert(err.message); }
    setTimeout(refresh, 800);
  });
  $('#settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = { perDay: {}, minGapMinutes: {}, autonomy: {} };
    for (const input of e.target.elements) {
      if (!input.name) continue;
      const [a, b] = input.name.split('.');
      const v = input.type === 'number' ? Number(input.value) : input.value;
      if (b) out[a][b] = v; else out[a] = v;
    }
    await api('settings', out);
    $('#saved').hidden = false;
    setTimeout(() => { $('#saved').hidden = true; }, 2000);
    settingsFilled = false;
    refresh();
  });

  refresh().catch((err) => document.body.prepend(el('p', { class: 'err', text: `Couldn't load: ${err.message}` })));
  setInterval(() => { if (!document.hidden) refresh().catch(() => {}); }, 15000);
})();
