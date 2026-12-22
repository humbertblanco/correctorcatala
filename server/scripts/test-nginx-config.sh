#!/usr/bin/env bash
# Valida amb `nginx -t` les DUES configuracions de nginx del repo, renderitzades
# com ho farien en producció, dins d'un contenidor nginx (per defecte el mateix
# nginx:1.27-alpine del mode standalone):
#   1. standalone: nginx/templates/api.conf.template (+ snippets)
#   2. Plesk:      plesk/cc-shared.conf + plesk/cc-corrector.conf.template
# Els fragments no es poden validar sols (`nginx -t` necessita un nginx.conf
# complet), així que els embolcallem en un nginx.conf mínim amb un bloc http{}
# i certificats autosignats d'un sol ús.
#
# Ús: ./scripts/test-nginx-config.sh      (CI i local; cal docker, envsubst, openssl)
# NGINX_IMAGE=nginx:1.26-alpine ./scripts/test-nginx-config.sh   per provar una altra versió
set -euo pipefail

SERVER_DIR=$(cd -- "$(dirname -- "$0")/.." && pwd)
NGINX_IMAGE=${NGINX_IMAGE:-nginx:1.27-alpine}

for cmd in docker envsubst openssl; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Falta '$cmd'." >&2; exit 1; }
done

WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT
mkdir -p "$WORK/standalone/le/live/example.test" "$WORK/plesk/conf.d" "$WORK/plesk/logs" "$WORK/plesk/landing"
chmod -R a+rwX "$WORK"

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=example.test" \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" >/dev/null 2>&1
cp "$WORK/cert.pem" "$WORK/standalone/le/live/example.test/fullchain.pem"
cp "$WORK/key.pem"  "$WORK/standalone/le/live/example.test/privkey.pem"
cat "$WORK/key.pem" "$WORK/cert.pem" >"$WORK/plesk/cert.pem"   # Plesk: clau + cert al mateix fitxer
chmod a+r "$WORK"/standalone/le/live/example.test/*.pem "$WORK/plesk/cert.pem"

no_leftovers() { # fitxer → falla si queda algun placeholder ${MAJÚSCULES}
  if grep -nE '\$\{[A-Z_]+\}' "$1"; then
    echo "Placeholders sense substituir a $1" >&2
    exit 1
  fi
}

echo "== standalone: nginx/templates/api.conf.template =="
# shellcheck disable=SC2016  # literal placeholder list for envsubst
DOMAIN=example.test envsubst '${DOMAIN}' \
  <"$SERVER_DIR/nginx/templates/api.conf.template" >"$WORK/standalone/api.conf"
no_leftovers "$WORK/standalone/api.conf"
cat >"$WORK/standalone/nginx.conf" <<'EOF'
events {}
http {
    include /etc/nginx/mime.types;
    include /work/api.conf;
}
EOF
docker run --rm \
  --add-host languagetool:127.0.0.1 \
  -v "$WORK/standalone:/work:ro" \
  -v "$WORK/standalone/le:/etc/letsencrypt:ro" \
  -v "$SERVER_DIR/nginx/snippets:/etc/nginx/snippets:ro" \
  "$NGINX_IMAGE" nginx -t -c /work/nginx.conf

echo "== Plesk: plesk/cc-shared.conf + plesk/cc-corrector.conf.template =="
# Same file names and the same `conf.d/*.conf` glob as on the server, so the
# load order is the real one (cc-corrector.conf BEFORE cc-shared.conf): a
# directive that needs something defined in cc-shared.conf first fails here too.
# shellcheck disable=SC2016  # literal placeholder list for envsubst
DOMAIN=corrector.example.test LISTEN_IP=127.0.0.1 CERT_FILE=/work/cert.pem \
UPSTREAM_PORT=8011 LOG_DIR=/work/logs LANDING_DIR=/work/landing CONFIG_ID=citest \
  envsubst '${DOMAIN} ${LISTEN_IP} ${CERT_FILE} ${UPSTREAM_PORT} ${LOG_DIR} ${LANDING_DIR} ${CONFIG_ID}' \
  <"$SERVER_DIR/plesk/cc-corrector.conf.template" >"$WORK/plesk/conf.d/cc-corrector.conf"
no_leftovers "$WORK/plesk/conf.d/cc-corrector.conf"
cp "$SERVER_DIR/plesk/cc-shared.conf" "$WORK/plesk/conf.d/cc-shared.conf"
cat >"$WORK/plesk/nginx.conf" <<'EOF'
events {}
http {
    include /etc/nginx/mime.types;
    include /work/conf.d/*.conf;
}
EOF
docker run --rm -v "$WORK/plesk:/work" "$NGINX_IMAGE" nginx -t -c /work/nginx.conf

echo "OK: les dues configuracions passen nginx -t amb $NGINX_IMAGE"
