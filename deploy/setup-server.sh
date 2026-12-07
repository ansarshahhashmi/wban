#!/bin/bash
# Installs (or updates) the LMS on a fresh Ubuntu server, such as a free
# Oracle Cloud instance. Run it as root, e.g. from the instance's cloud-init:
#
#   #!/bin/bash
#   export ADMIN_PASSWORD='your-strong-password'
#   curl -fsSL https://raw.githubusercontent.com/ansarshahhashmi/wban/master/deploy/setup-server.sh | bash
#
# Running it again later updates the LMS to the newest code; data is kept.
# The site is served over HTTPS at https://<public-ip-with-dashes>.sslip.io
# (or at $DOMAIN if set). Log: /var/log/lms-setup.log
set -euo pipefail
exec > >(tee -a /var/log/lms-setup.log) 2>&1
export HOME=${HOME:-/root} DEBIAN_FRONTEND=noninteractive

REPO=${REPO:-https://github.com/ansarshahhashmi/wban.git}
BRANCH=${BRANCH:-master}
APP_DIR=/opt/lms
DATA_DIR=/var/lib/lms
ENV_FILE=/etc/lms.env

echo "== LMS setup started $(date)"

# A little swap helps on 1 GB servers.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update -y
apt-get install -y ca-certificates curl gnupg git debian-keyring debian-archive-keyring apt-transport-https iptables-persistent

# Node.js 22
if ! command -v node >/dev/null || ! node -v | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# Caddy web server (gets the free HTTPS certificate automatically)
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

# Open the web ports in the server's own firewall (Oracle images block them).
for port in 80 443; do
  iptables -C INPUT -p tcp --dport $port -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport $port -j ACCEPT
done
netfilter-persistent save || true

# App code
id lms >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin lms
mkdir -p "$DATA_DIR" && chown lms:lms "$DATA_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH" && git -C "$APP_DIR" reset --hard FETCH_HEAD
else
  git clone --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR"
fi
(cd "$APP_DIR" && npm ci --omit=dev)

# Settings (written once; edit /etc/lms.env to change them)
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<ENV
PORT=3000
DATA_DIR=$DATA_DIR
COOKIE_SECURE=1
SESSION_SECRET=$(openssl rand -hex 32)
ENV
  chmod 600 "$ENV_FILE"
fi

# First admin account (only created if none exists yet)
if [ -n "${ADMIN_PASSWORD:-}" ]; then
  (cd "$APP_DIR" && sudo -u lms env DATA_DIR="$DATA_DIR" ADMIN_PASSWORD="$ADMIN_PASSWORD" node src/seed.js)
else
  (cd "$APP_DIR" && sudo -u lms env DATA_DIR="$DATA_DIR" node src/seed.js)
fi

cat > /etc/systemd/system/lms.service <<UNIT
[Unit]
Description=Times University LMS
After=network-online.target

[Service]
User=lms
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node src/server.js
Restart=always

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable lms
systemctl restart lms

# Web address
if [ -z "${DOMAIN:-}" ]; then
  IP=$(curl -fsS https://api.ipify.org || curl -fsS https://checkip.amazonaws.com)
  DOMAIN="$(echo "$IP" | tr -d '[:space:]' | tr . -).sslip.io"
fi
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}

# Anyone who opens the bare IP address is sent to the proper address.
http:// {
	redir https://$DOMAIN{uri}
}
CADDY
systemctl restart caddy

echo "$DOMAIN" > /etc/lms-address
echo "== LMS is ready at https://$DOMAIN  (setup finished $(date))"
