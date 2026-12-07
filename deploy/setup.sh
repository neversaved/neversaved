#!/usr/bin/env bash
# NeverSaved: one-shot server setup for a fresh Ubuntu 24.04 VPS. Safe to re-run for updates.
# Usage (on the server, as root):  bash deploy/setup.sh your-domain.com
#
# What it does:
#   - installs Node.js 22 and Caddy (automatic HTTPS)
#   - copies the app to /opt/neversaved and runs it as an unprivileged "neversaved" user
#   - privacy hardening: swap off, no core dumps, system logs kept in RAM only, Caddy access logs off
#   - firewall: only SSH, HTTP and HTTPS open
set -euo pipefail

DOMAIN="${1:?Usage: bash deploy/setup.sh your-domain.com}"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
APP_DIR=/opt/neversaved
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

[ "$(id -u)" -eq 0 ] || { echo "Run as root (or with sudo)."; exit 1; }
echo "==> Setting up NeverSaved for https://$DOMAIN"

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https ufw

# ---- Node.js 22
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "==> Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi

# ---- Caddy (official repository)
if ! command -v caddy >/dev/null; then
  echo "==> Installing Caddy"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

# ---- privacy hardening
echo "==> Privacy hardening"
swapoff -a || true
sed -i -E '/\sswap\s/ s/^([^#])/# \1/' /etc/fstab            # memory is never written to a swap file
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=32M\n' > /etc/systemd/journald.conf.d/neversaved-volatile.conf
systemctl restart systemd-journald
rm -rf /var/log/journal                                        # drop any logs already on disk
mkdir -p /etc/systemd/coredump.conf.d
printf '[Coredump]\nStorage=none\nProcessSizeMax=0\n' > /etc/systemd/coredump.conf.d/neversaved-nocore.conf

# ---- app
echo "==> Installing app to $APP_DIR"
id neversaved >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin neversaved
mkdir -p "$APP_DIR"
cp "$SRC_DIR/server.js" "$SRC_DIR/package.json" "$SRC_DIR/package-lock.json" "$APP_DIR/"
rm -rf "$APP_DIR/public"
cp -r "$SRC_DIR/public" "$APP_DIR/public"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
chown -R root:root "$APP_DIR"
chmod -R a+rX "$APP_DIR"

# Secret counter page: a random 128-bit path, made once and kept across updates.
mkdir -p /etc/neversaved
if [ ! -f /etc/neversaved/stats.env ]; then
  echo "STATS_PATH=/$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')" > /etc/neversaved/stats.env
fi
chmod 600 /etc/neversaved/stats.env
STATS_PATH="$(sed -n 's/^STATS_PATH=//p' /etc/neversaved/stats.env)"

sed "s/__DOMAIN__/$DOMAIN/g" "$SRC_DIR/deploy/neversaved.service" > /etc/systemd/system/neversaved.service
sed "s/__DOMAIN__/$DOMAIN/g" "$SRC_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile

# ---- firewall
echo "==> Firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# ---- start
echo "==> Starting"
mkdir -p /etc/caddy/agent.d   # the Caddyfile imports the agent's route from here (empty if not installed)

systemctl daemon-reload
systemctl enable neversaved >/dev/null 2>&1
systemctl restart neversaved       # note: a restart wipes all rooms in memory, by design
systemctl reload caddy || systemctl restart caddy

# If the promo agent is installed, update it with this release too.
if [ -f /etc/neversaved-agent/agent.env ] && [ -d "$SRC_DIR/agent" ]; then
  bash "$SRC_DIR/deploy/agent-setup.sh" "$DOMAIN" --update
fi

sleep 2
if curl -fsS -o /dev/null http://127.0.0.1:8080/; then
  echo
  echo "NeverSaved is running. Open https://$DOMAIN"
  echo "Secret counter (keep private): https://$DOMAIN$STATS_PATH"
  echo "To see it again later: cat /etc/neversaved/stats.env"
  echo "(The first visit can take up to a minute while Caddy gets the HTTPS certificate.)"
else
  echo "NeverSaved did not start. Check: journalctl -u neversaved -n 50"
  exit 1
fi
