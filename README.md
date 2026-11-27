# NeverSaved

Anonymous, end-to-end encrypted chat rooms that forget everything.

## Run it

```
npm install
npm start          # http://127.0.0.1:8080
npm test           # checks the room rules
```

## How it works

1. **Create:** your browser makes a random 256-bit key. The server makes a 256-bit invite code and a separate owner secret.
2. **Share:** the link is `https://<host>/j/<invite>#<key>`. Browsers never send the part after `#`, so **the server never sees the key**.
3. **Join:** opening the link costs nothing (link-preview bots are harmless). Clicking **Join** burns one invite, including when the same person joins twice. At 0 the invite code is deleted.
4. **Chat:** messages are encrypted in the browser with AES-256-GCM. The server only relays ciphertext.
5. **Leave = gone.** A refresh or a dropped connection gets 30 seconds to come back. After that the seat is lost.
6. **Purge:** 5 minutes after the last person leaves, the room is erased from memory. Rooms never live more than 24 hours.
7. **Destroy:** only the creator can destroy the room. Everyone is disconnected and the room is wiped at once.

### Since v1

- **Per-person keys:** each browser makes its own key pair. The host (or the longest-present member) hands out a fresh message key whenever someone joins, leaves or reconnects, so people who leave can't read what follows and recorded traffic stays unreadable even if a link leaks. A unique id is sealed inside every message, so replays are dropped.
- **Invites:** one shared link or one-time links per person (each can be cancelled), QR codes drawn on the device, and an optional **knock to join** where the host allows or denies each person.
- **Room self-destruct timer** (15m, 1h, 6h or the 24h maximum), **Panic** (Esc twice), and a quiet unread count in the tab title.
- **Photos** (location and camera data stripped, with a checklist showing what was removed), **view once**, **voice notes**, and **emoji**, all end-to-end encrypted.
- **English and Arabic** (right-to-left), the **Ghost** light and dark look, and **install as an app**.
- `/how`, `/transparency` (the warrant canary is a template until you fill it in), and `/verify` with per-file fingerprints, a release code (`npm run fingerprint`), and integrity locks on every script and style file.

Nothing touches disk. There is no database and no message storage, and the server never prints or logs IPs, names or messages.

### Screenshot deterrents (a browser can't fully block screenshots)

- The chat blurs when the window loses focus, the tab is hidden, the mouse leaves, or Print Screen / Win+Shift+S / Cmd+Shift is pressed.
- Each person's screen carries a faint watermark of their own random name.
- Chat text can't be selected, copied, dragged, right-clicked or printed.
- Messages vanish after 30s, 1m or 5m (the creator chooses), or when the room ends.

Real blocking needs the native app wrappers planned for v2.

## Deploying (must be HTTPS)

**Quick way (Ubuntu 24.04 VPS):** run `deploy/pack.ps1` on Windows, copy `neversaved.tgz` to the server, unpack it, and run `bash deploy/setup.sh your-domain.com` as root. That script installs everything, applies the privacy hardening, and starts the app. Re-run it to update.

Manual details:

The browser's encryption APIs only work on HTTPS (or localhost).

```
PUBLIC_ORIGIN=https://neversaved.com PORT=8080 node server.js
```

Put it behind Caddy with access logs **off** (Caddy doesn't log requests unless you turn it on):

```
neversaved.com {
    reverse_proxy 127.0.0.1:8080
}
```

- Set `PUBLIC_ORIGIN` (required off localhost). It locks requests to your domain and builds the link-preview image URL.
- Set `TRUST_PROXY=1` behind Caddy so the room-creation limit counts each visitor separately.
- Turn off swap on the server so memory is never written to disk.
- Don't add analytics, CDNs or outside fonts. The strict security policy blocks them anyway.
- To regenerate the share-card image, run `powershell -File tools/make-og.ps1` (Windows).

## Honest limits

- The server sees connecting IP addresses (it doesn't store them). Users who need more can use Tor or a VPN.
- Anyone in the room can photograph the screen with another device.
- With any web app, users are trusting the code the server sends them. Publishing the source and comparing the room **key fingerprint** helps.
- The sender's name is sealed inside each message, so the server can't relabel who said what. Replaying old messages isn't blocked yet (planned for v2).
- Everyone who has the link has the key. If a link leaks while invites remain, a stranger can join (they'll show up in the room).

## Security

Found a problem? Please see [SECURITY.md](SECURITY.md) and report it privately.

## License

NeverSaved is free software under the **GNU Affero General Public License v3.0** (see `LICENSE`).
You may use, study, change and share it. If you run a modified version as a public service,
you must publish your changes under the same license.

### Third-party code

- **jsQR 1.4.0** (Apache-2.0), unmodified, served as `public/jsqr.js`. It's only loaded when someone scans a QR code on a device without a built-in QR reader. License: `third_party/jsqr/LICENSE`.
