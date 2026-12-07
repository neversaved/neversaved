# NeverSaved promo agent

A small helper that finds places where NeverSaved honestly fits, drafts posts for the **official,
clearly named** NeverSaved accounts, and posts them **after you approve** them.

What it will never do: create accounts, pretend to be an ordinary user, post from several accounts,
send private messages, ask for votes, get around CAPTCHAs, or post where a community's rules say no.

## How it works

1. **Research** (every 24 hours by default, or "Research now"): Claude (`claude-opus-5-5`) searches
   the web and reads community rules, then writes up to 6 drafts with its reasons and the rule it checked.
2. **Approval queue**: you edit, approve or reject each draft on the dashboard.
   - Reddit: always waits for you.
   - Mastodon: may post low-risk drafts on its own, only if you choose that **and** the account's profile is marked as a bot.
   - Hacker News and Product Hunt have no posting API: you copy the text, post it yourself, and press "Mark posted".
3. **Posting**: approved drafts go out within your limits (posts per day, minutes between posts),
   never twice to the same thread or subreddit within 30 days, and nothing at all while paused.
4. **Results**: every link carries a tag like `?ref=rd-k3f9a`. NeverSaved counts visits and rooms opened
   per tag (plain totals, nothing about people). The dashboard shows which post brought how many.

Everything the agent does is in the activity log. It starts **paused**.

## Cost

A research run costs roughly $0.50–$1.50 of Claude usage (web searches included). The dashboard tracks
an estimate and stops researching when the monthly budget (default $30) is reached. Requests use
server-side fallback: if Claude declines a request, the API retries it on another suitable model.

## Set up (on the server)

```
sudo bash neversaved/deploy/agent-setup.sh neversaved.com
sudo nano /etc/neversaved-agent/secrets.env
sudo systemctl restart neversaved-agent
```

The setup prints the dashboard address (a secret path) and its password. Later NeverSaved deploys update
the agent automatically.

## Tests

```
cd agent && npm test
```
