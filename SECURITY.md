# Security

NeverSaved exists to protect people, so security reports are very welcome.

## Reporting a problem

Please **don't open a public issue** for anything that could put users at risk.
Instead, use GitHub's **"Report a vulnerability"** button (Security tab → Advisories) on this repository.
It's private between you and the maintainers.

Helpful to include:

- what you found and why it matters
- steps to reproduce (a short script or proof of concept is great)
- which release code you tested (shown on `https://neversaved.com/verify`)

We aim to reply within a few days and to credit reporters who want it.

## In scope

- the encryption design (per-person keys, rotating message keys, replay protection)
- anything that leaks message content, keys, photo or voice data, or identifies users
- ways around invite limits, knock-to-join, room destruction or the purge timers
- XSS, CSP bypasses, integrity-lock (SRI) bypasses
- server crashes or resource exhaustion from a single client

## Known limits (by design, documented)

- Anyone in a room can screenshot or photograph their screen.
- The server sees connecting IP addresses (it does not store them).
- With any web app, users trust the code the server sends; compare the release code on `/verify` with the one published here.
- Anyone holding an invite link holds the room key; share links only over end-to-end encrypted channels.

## Verifying the code you're running

```
npm run fingerprint
```

prints the SHA-256 of every file the server sends and a release code. It should match `https://neversaved.com/verify`.
