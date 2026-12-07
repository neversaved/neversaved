#!/usr/bin/env bash
# Installs or updates the NeverSaved promo agent on the same server as NeverSaved.
#   First time:  sudo bash neversaved/deploy/agent-setup.sh neversaved.com
#   Updates happen automatically when setup.sh runs (it calls this with --update).
# It runs as its own user, can't read NeverSaved's files, and its dashboard sits behind a
# secret path AND a password. Your API keys go in /etc/neversaved-agent/secrets.env (root only).
set -euo pipefail

DOMAIN="${1:?Usage: sudo bash deploy/agent-setup.sh your-domain.com}"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%%/*}"
MODE="${2:-}"
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
[ -d "$SRC_DIR/agent" ] || { echo "No agent folder in $SRC_DIR"; exit 1; }
[ -f /etc/neversaved/stats.env ] || { echo "Run deploy/setup.sh first (NeverSaved itself)."; exit 1; }

echo "==> Promo agent: installing code"
id neversaved-agent >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin neversaved-agent
mkdir -p /opt/neversaved-agent
rm -rf /opt/neversaved-agent/lib /opt/neversaved-agent/public
cp -r "$SRC_DIR/agent/server.js" "$SRC_DIR/agent/package.json" "$SRC_DIR/agent/package-lock.json" "$SRC_DIR/agent/lib" "$SRC_DIR/agent/public" /opt/neversaved-agent/
(cd /opt/neversaved-agent && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
chown -R root:root /opt/neversaved-agent
chmod -R go-w /opt/neversaved-agent

mkdir -p /etc/neversaved-agent
chmod 700 /etc/neversaved-agent

# ---- secret dashboard path + where to read NeverSaved's counters (local only, never public)
STATS_PATH="$(sed -n 's/^STATS_PATH=//p' /etc/neversaved/stats.env)"
[[ "$STATS_PATH" =~ ^/[A-Za-z0-9_-]{16,128}$ ]] || { echo "STATS_PATH in /etc/neversaved/stats.env looks wrong; not installing the agent."; exit 1; }
if [ ! -f /etc/neversaved-agent/agent.env ]; then
  echo "AGENT_BASE_PATH=/$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')" > /etc/neversaved-agent/agent.env
fi
AGENT_BASE_PATH="$(sed -n 's/^AGENT_BASE_PATH=//p' /etc/neversaved-agent/agent.env)"
if ! [[ "$AGENT_BASE_PATH" =~ ^/[A-Za-z0-9_-]{16,128}$ ]]; then
  AGENT_BASE_PATH="/$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"   # missing or damaged: make a new one
fi
cat > /etc/neversaved-agent/agent.env <<EOF
AGENT_BASE_PATH=$AGENT_BASE_PATH
NEVERSAVED_STATS_URL=http://127.0.0.1:8080$STATS_PATH.json
EOF
chmod 600 /etc/neversaved-agent/agent.env

# ---- secrets file template (you fill it in; kept on updates)
if [ ! -f /etc/neversaved-agent/secrets.env ]; then
  cat > /etc/neversaved-agent/secrets.env <<'EOF'
# NeverSaved promo agent secrets. Root-only. After editing:  sudo systemctl restart neversaved-agent
# Claude API key (console.anthropic.com -> API keys). Required for research and drafts.
ANTHROPIC_API_KEY=

# Reddit: the OFFICIAL NeverSaved account. Create a "script" app at reddit.com/prefs/apps
# while signed in as that account. Leave empty to skip Reddit.
REDDIT_CLIENT_ID=
REDDIT_CLIENT_SECRET=
REDDIT_USERNAME=
REDDIT_PASSWORD=

# Mastodon: the OFFICIAL account. Preferences -> Development -> New application,
# scopes read:accounts + write:statuses. Leave empty to skip Mastodon.
MASTODON_INSTANCE=https://mastodon.social
MASTODON_TOKEN=
EOF
fi
chmod 600 /etc/neversaved-agent/secrets.env
chown root:root /etc/neversaved-agent/*

# ---- dashboard password (created once; Caddy stores only its hash)
NEW_PASSWORD=""
if [ ! -f /etc/neversaved-agent/dashboard-password ]; then
  NEW_PASSWORD="$(od -An -tx1 -N12 /dev/urandom | tr -d ' \n')"
  echo "$NEW_PASSWORD" > /etc/neversaved-agent/dashboard-password
  chmod 600 /etc/neversaved-agent/dashboard-password
fi
HASH="$(caddy hash-password --plaintext "$(cat /etc/neversaved-agent/dashboard-password)")"
mkdir -p /etc/caddy/agent.d
cat > /etc/caddy/agent.d/agent.caddy <<EOF
handle ${AGENT_BASE_PATH}* {
	basic_auth {
		neversaved $HASH
	}
	header X-Robots-Tag "noindex, nofollow"
	reverse_proxy 127.0.0.1:8090
}
EOF
chmod 644 /etc/caddy/agent.d/agent.caddy
# Never leave Caddy with a config it can't load (that would take NeverSaved down on the next restart).
if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  rm -f /etc/caddy/agent.d/agent.caddy
  echo "Caddy rejected the dashboard route, so it was left out. NeverSaved is unaffected."
  echo "Check with: caddy validate --config /etc/caddy/Caddyfile"
  [ "$MODE" = "--update" ] && exit 0 || exit 1
fi

sed "s/__DOMAIN__/$DOMAIN/g" "$SRC_DIR/deploy/neversaved-agent.service" > /etc/systemd/system/neversaved-agent.service
systemctl daemon-reload
systemctl enable neversaved-agent >/dev/null 2>&1
systemctl restart neversaved-agent
systemctl reload caddy || systemctl restart caddy

[ "$MODE" = "--update" ] && { echo "==> Promo agent updated."; exit 0; }

echo
echo "Promo agent installed. It starts PAUSED and posts nothing until you approve drafts."
echo "Dashboard:  https://$DOMAIN$AGENT_BASE_PATH/"
echo "User name:  neversaved"
if [ -n "$NEW_PASSWORD" ]; then echo "Password:   $NEW_PASSWORD"; fi
echo "To see them again later:  sudo cat /etc/neversaved-agent/agent.env /etc/neversaved-agent/dashboard-password"
echo "Next: add your keys with  sudo nano /etc/neversaved-agent/secrets.env  then  sudo systemctl restart neversaved-agent"
