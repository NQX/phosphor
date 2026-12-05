#!/bin/sh
# Build the port and copy it to the VPS (https://phosphor.nqxdev.com): the game to /opt/phosphor/www,
# the relay to /opt/phosphor/server (systemd unit phosphor-mu, behind Caddy), then restart the relay.
# Usage: tools/deploy-vps.sh   (SSH key ~/.ssh/ionos_homelab)
set -e
HOST=root@87.106.160.83
SSH="ssh -i $HOME/.ssh/ionos_homelab -o IdentitiesOnly=yes"
cd "$(dirname "$0")/../app"
npm run build
rsync -az --delete -e "$SSH" dist/ "$HOST:/opt/phosphor/www/"
rsync -az -e "$SSH" server/mu-server.mjs "$HOST:/opt/phosphor/server/"
rsync -az --delete -e "$SSH" node_modules/ws "$HOST:/opt/phosphor/server/node_modules/"
$SSH "$HOST" 'chown -R root:root /opt/phosphor && chmod -R a+rX /opt/phosphor && systemctl restart phosphor-mu && systemctl is-active phosphor-mu'
