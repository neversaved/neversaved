'use strict';
// The agent's "brain": one research pass (Claude with web search + web fetch, run on
// Anthropic's servers), then one drafting pass that returns drafts as strict JSON.
// It never posts anything itself; drafts go to the queue for you (or, where you allowed it,
// for the auto-poster within your limits).
const sdk = require('@anthropic-ai/sdk');
const Anthropic = sdk.default || sdk;

const MODEL = process.env.AGENT_MODEL || 'claude-opus-5-5';
// Rough prices in USD per million tokens, for the budget guard only (Claude Opus 5.5).
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, perSearch: 0.01 };

const SITE = (process.env.SITE_URL || 'https://neversaved.com').replace(/\/+$/, '');

const SYSTEM = `You help the team behind NeverSaved (${SITE}) tell people about it, honestly.

What NeverSaved is: a free, open-source (AGPL-3.0) chat in the browser. No accounts, no app to install.
Someone opens a room and shares a link; each link has a fixed number of uses and is burned as people join.
Messages, photos (metadata stripped) and voice notes are end-to-end encrypted in the browser
(per-person keys, a fresh room key whenever someone joins or leaves); the server only relays scrambled data,
keeps rooms in memory only and wipes them 5 minutes after the last person leaves, or when the host destroys the room.
There's knock-to-join, QR invites, view-once photos, a panic button, Arabic and Hebrew. Anyone can check the
running code against GitHub (github.com/neversaved/neversaved) on ${SITE}/verify.
Honest limits: it is not anonymous against a global network observer, it doesn't stop screenshots or a
participant copying messages, the people in the room must trust each other, and it is new and not audited.

Rules you never break:
- Every post is from NeverSaved's official, clearly named account and says so in plain words ("I help build
  NeverSaved", "we made this"). Never pretend to be a neutral user, never invent testimonials or users,
  never suggest using several accounts, never ask people to upvote.
- Only suggest a community when its rules allow it. Read the rules (subreddit sidebar/rules page, wiki,
  pinned "self-promotion" posts, HN guidelines) before suggesting it and say what you found. If self-promotion
  is banned, or only allowed in a weekly thread, say so and target that thread or skip the community.
- Prefer replies to recent threads (last ~2 weeks) where someone is actually asking for a private,
  account-free or disappearing chat. Never reply to old threads, never reply to people who didn't ask,
  never write private messages.
- Be useful first: answer the person's question, name the honest limits, mention alternatives when they fit
  better (Signal for ongoing chats with contacts, for example).
- No hype, no fear-mongering, no claims you can't support from the description above.
- Write like a person: short, specific, no emoji walls, no hashtags spam (Mastodon: at most 3 relevant hashtags).`;

let client = null;
function anthropic() {
  if (!client) client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment
  return client;
}

function costOf(usage) {
  if (!usage) return 0;
  const searches = (usage.server_tool_use && usage.server_tool_use.web_search_requests) || 0;
  return (
    ((usage.input_tokens || 0) * PRICE.input +
      (usage.output_tokens || 0) * PRICE.output +
      (usage.cache_read_input_tokens || 0) * PRICE.cacheRead +
      (usage.cache_creation_input_tokens || 0) * PRICE.cacheWrite) / 1e6 +
    searches * PRICE.perSearch
  );
}

function textOf(message) {
  return message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
}

class Refused extends Error {}

// Common request options. Server-side fallback: if the model declines a request on a safety
// classifier, the API retries it on a suitable model inside the same call.
const common = () => ({
  model: MODEL,
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  thinking: { type: 'adaptive' },
  system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
});

// ---------------------------------------------------------------- research
async function research({ focus, history, today, only, meter }) {
  const messages = [{
    role: 'user',
    content: `Today is ${today}. Find the best few places to mention NeverSaved this week.
${only === 'reddit' ? 'This run is Reddit-only: look only for Reddit threads and subreddits (skip Mastodon, Hacker News and Product Hunt). The team member does not know Reddit and needs to be told WHERE to post, so list a few candidate subreddits even if promotion is only allowed in a weekly thread — note each one\'s self-promotion rule — and remember that posting to their own profile is always allowed as a safe default.\n' : ''}
Look for:
1. Recent Reddit threads (last ~2 weeks) where people ask for a private / no-account / disappearing /
   encrypted way to chat or share something once, in communities whose rules allow a maker to answer.
   For each, open the thread and the community rules. Note the exact thread URL.
2. Subreddits where a single, rule-abiding "we made this" post fits (check rules for self-promotion,
   flair, and weekly promo threads).
3. Mastodon: one or two useful posts for the official account (topics people there care about:
   privacy, open source, no tracking).
4. Hacker News "Show HN" and Product Hunt: whether now is a good time, and what to write.
${focus ? `\nNote from the team: ${focus}\n` : ''}
Already done (don't repeat these places or angles):
${history || '(nothing yet)'}

Finish with compact research notes: for each candidate place give the URL, what you found in its rules
(quote the relevant rule briefly), why it fits, and the thread's question if it's a reply. Skip anything
where the rules are unclear or against it.`,
  }];

  for (let round = 0; round < 6; round++) {
    const msg = await anthropic().beta.messages.stream({
      ...common(),
      max_tokens: 32000,
      output_config: { effort: 'high' },
      tools: [
        { type: 'web_search_20260209', name: 'web_search', max_uses: 12 },
        { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 15 },
      ],
      messages,
    }).finalMessage();
    meter.usd += costOf(msg.usage);
    if (msg.stop_reason === 'refusal') throw new Refused('The model declined the research request.');
    if (msg.stop_reason === 'max_tokens') throw new Error('Research notes were cut off (output limit).');
    if (msg.stop_reason === 'pause_turn') { // long server-tool turn: send it back to continue
      messages.push({ role: 'assistant', content: msg.content });
      continue;
    }
    return { notes: textOf(msg) };
  }
  return { notes: '' };
}

// ---------------------------------------------------------------- drafting
const DRAFT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['drafts'],
  properties: {
    drafts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['platform', 'target', 'kind', 'replyToUrl', 'title', 'body', 'rationale', 'rulesCheck', 'risk', 'sources'],
        properties: {
          platform: { type: 'string', enum: ['reddit', 'mastodon', 'hackernews', 'producthunt'] },
          target: { type: 'string', description: 'Subreddit name without r/, or empty for other platforms' },
          kind: { type: 'string', enum: ['post', 'reply'] },
          replyToUrl: { type: 'string', description: 'Full URL of the thread being answered, or empty for a new post' },
          title: { type: 'string', description: 'Title for Reddit/HN/Product Hunt posts; empty for replies and Mastodon' },
          body: { type: 'string', description: 'The text. Must contain {{LINK}} exactly once where the link goes.' },
          rationale: { type: 'string' },
          rulesCheck: { type: 'string', description: 'What the community rules say about this, quoted briefly' },
          risk: { type: 'string', enum: ['low', 'medium', 'high'] },
          sources: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

async function draft({ notes, max, only, meter }) {
  const msg = await anthropic().beta.messages.create({
    ...common(),
    max_tokens: 16000,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: DRAFT_SCHEMA } },
    messages: [{
      role: 'user',
      content: (only === 'reddit'
        ? `From these research notes, write ${Math.min(max, 3)} Reddit options for the team to post by hand, best first.
The team member doesn't know Reddit, so this is guidance on WHERE to post, not only the text. Rules:
- Every option is platform "reddit". For a subreddit, put its name (no "r/") in "target"; summarise that
  subreddit's self-promotion rule in "rulesCheck" with a plain verdict: "OK to post", "only in the weekly
  promo thread" (say which), or "needs a mod's OK first". Never claim a rule allows something it doesn't.
- Make at least one option a post to the team's OWN Reddit profile: leave "target" empty, and in "rationale"
  say it's the safe default that always works while they learn which subreddits fit. (A reply option must
  still have a real thread URL in "replyToUrl".)
- Each "body" says plainly it's from the NeverSaved team, names an honest limit, and contains {{LINK}} exactly
  once (it becomes a tracked link to ${SITE}). Give a clear "title" for every post.
- Prefer subreddits the notes actually checked. If the notes found no clearly-allowed subreddit, still give
  the profile option plus 1–2 subreddits worth checking, each with its rule verdict so they can decide.`
        : `From these research notes, write at most ${max} drafts, best first. Only places the notes show
are allowed by their rules. Each body says plainly that it's from the NeverSaved team, and contains {{LINK}}
exactly once (it becomes a tracked link to ${SITE}). Mastodon bodies stay under 480 characters including
the link. Reddit replies answer the person's actual question first.`) + `

Research notes:
${notes}`,
    }],
  });
  meter.usd += costOf(msg.usage);
  if (msg.stop_reason === 'refusal') throw new Refused('The model declined the drafting request.');
  if (msg.stop_reason === 'max_tokens') throw new Error('Drafts were cut off (output limit).');
  let parsed;
  try { parsed = JSON.parse(textOf(msg)); } catch { throw new Error('Drafts came back in an unreadable form.'); }
  return { drafts: Array.isArray(parsed.drafts) ? parsed.drafts : [] };
}

// Free check that the key works and can use the model (no tokens are spent).
async function checkKey() {
  try {
    await anthropic().models.retrieve(MODEL);
    return { ok: true };
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return { ok: false, why: 'The key was rejected. Make a new key and paste it into the secrets file.' };
    if (err instanceof Anthropic.PermissionDeniedError) return { ok: false, why: 'The key works but has no access to this model.' };
    if (err instanceof Anthropic.NotFoundError) return { ok: false, why: `Model ${MODEL} not found for this key.` };
    return { ok: null, why: `Couldn't reach Claude just now (${err.status || err.message}). Will check again.` };
  }
}

module.exports = { research, draft, checkKey, Refused, MODEL, SITE, costOf };
