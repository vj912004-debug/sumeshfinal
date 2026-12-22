#!/bin/sh
# Free Let's Encrypt certificate.
#   First time:  sh deploy/ssl.sh erp.example.com you@example.com   (port 80 must be free or served by this nginx)
#   Weekly cron: sh deploy/ssl.sh renew
set -eu
cd "$(dirname "$0")/.."
mkdir -p deploy/acme deploy/certs
bot() { docker run --rm "$@"; }
vol="-v erp_letsencrypt:/etc/letsencrypt -v $PWD/deploy/acme:/var/www/acme" # paths with spaces are not supported
if [ "${1:-}" = renew ]; then
  bot $vol certbot/certbot renew --webroot -w /var/www/acme --quiet
else
  [ $# -eq 2 ] || { echo "Usage: sh deploy/ssl.sh <domain> <email>   or   sh deploy/ssl.sh renew" >&2; exit 1; }
  if [ -n "$(docker compose ps -q nginx 2>/dev/null)" ]; then bot $vol certbot/certbot certonly --webroot -w /var/www/acme --cert-name erp -d "$1" -m "$2" --agree-tos -n
  else bot -p 80:80 $vol certbot/certbot certonly --standalone --cert-name erp -d "$1" -m "$2" --agree-tos -n; fi
fi
umask 077
for f in fullchain privkey; do bot -v erp_letsencrypt:/le:ro --entrypoint cat certbot/certbot "/le/live/erp/$f.pem" > "deploy/certs/$f.new"; [ -s "deploy/certs/$f.new" ]; done
for f in fullchain privkey; do mv "deploy/certs/$f.new" "deploy/certs/$f.pem"; done
[ -z "$(docker compose ps -q nginx 2>/dev/null)" ] || docker compose exec -T nginx nginx -s reload
echo "Certificate is in place"
