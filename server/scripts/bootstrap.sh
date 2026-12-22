#!/usr/bin/env bash
# Mode standalone (VPS net, Docker és amo dels ports 80/443): primera emissió
# del certificat Let's Encrypt i arrencada de LT + nginx + certbot.
# Idempotent: si el certificat ja existeix, salta l'emissió i només aixeca o
# actualitza els serveis. (Per a Plesk fes servir plesk/plesk-deploy.sh.)
set -euo pipefail

cd "$(dirname "$0")/.."

log()  { printf '>> %s\n' "$*"; }
die()  { printf '!! %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Falta docker."
command -v curl >/dev/null 2>&1 || die "Falta curl."
docker compose version >/dev/null 2>&1 || die "Cal Docker Compose v2 ('docker compose version')."

[[ -f .env ]] || die "Falta server/.env. Copia .env.example a .env i edita DOMAIN i EMAIL_FOR_LE."
# shellcheck disable=SC1091
source ./.env

[[ -n ${DOMAIN:-} && -n ${EMAIL_FOR_LE:-} ]] || die "DOMAIN i EMAIL_FOR_LE han d'estar definits a .env"
HOST_PORT=${HOST_PORT:-8010}
LT_HEALTH_TIMEOUT=${LT_HEALTH_TIMEOUT:-300}

log "Bootstrap per a $DOMAIN (correu LE: $EMAIL_FOR_LE)"

mkdir -p certbot/www certbot/conf logs/nginx nginx/conf.d

if [[ -f "certbot/conf/live/${DOMAIN}/fullchain.pem" ]]; then
  log "Ja existeix un certificat per a $DOMAIN. Salto la primera emissió."
else
  cleanup_bootstrap() {
    docker rm -f cc-nginx-bootstrap >/dev/null 2>&1 || true
    rm -f nginx/conf.d/_bootstrap.conf
  }
  # Trap abans de crear res: si qualsevol pas falla, no queda brossa.
  trap cleanup_bootstrap EXIT

  log "Aixecant un nginx HTTP-only temporal per al repte ACME..."
  cat >nginx/conf.d/_bootstrap.conf <<EOF
server {
    listen 80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 200 "bootstrap\\n"; }
}
EOF
  # Només nginx (sense LT): la config definitiva refereix certificats que encara no existeixen.
  docker compose run --rm --no-deps -d -p 80:80 --name cc-nginx-bootstrap \
    --entrypoint /bin/sh nginx \
    -c "printf 'events {}\nhttp { include /etc/nginx/conf.d/_bootstrap.conf; }\n' > /etc/nginx/nginx.conf && exec nginx -g 'daemon off;'"

  for _ in $(seq 1 15); do
    out=$(curl -fsS --max-time 3 http://127.0.0.1/ 2>/dev/null) || out=""
    [[ $out == bootstrap* ]] && break
    sleep 1
  done
  [[ $out == bootstrap* ]] || die "El nginx temporal no respon al port 80."

  log "Demanant el certificat Let's Encrypt (webroot)..."
  # --entrypoint certbot: el servei certbot té un entrypoint de renovació en bucle
  # que, si no, s'empassaria aquests arguments i no emetria res.
  docker compose run --rm --no-deps --entrypoint certbot certbot certonly \
    --webroot -w /var/www/certbot \
    --email "${EMAIL_FOR_LE}" \
    -d "${DOMAIN}" \
    --agree-tos --no-eff-email \
    --non-interactive

  cleanup_bootstrap
  trap - EXIT
fi

log "Aixecant l'estack complet (LT + nginx + certbot, perfil standalone)..."
# nginx renderitza nginx/templates/api.conf.template a nginx/conf.d/api.conf en arrencar.
docker compose --profile standalone up -d

log "Esperant que LanguageTool respongui (màx. ${LT_HEALTH_TIMEOUT}s)..."
deadline=$((SECONDS + LT_HEALTH_TIMEOUT))
healthy=0
while (( SECONDS < deadline )); do
  out=$(curl -fsS --max-time 5 "http://127.0.0.1:${HOST_PORT}/v2/languages" 2>/dev/null) || out=""
  if [[ $out == *'"ca-ES"'* ]]; then healthy=1; break; fi
  sleep 3
done
(( healthy )) || { docker compose logs --tail 80 languagetool >&2 || true; die "LT no respon."; }
log "LT respon."

log "Esperant nginx a https://${DOMAIN}/healthz ..."
ok=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 5 "https://${DOMAIN}/healthz" >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
(( ok )) || die "/healthz no respon. Mira: docker compose logs nginx"

log "Smoke test..."
./scripts/healthz.sh "$DOMAIN" || die "El smoke test ha fallat (detall a dalt)."

cat <<EOF

✅ Bootstrap completat.

Prova:
  curl -X POST "https://${DOMAIN}/v2/check" \\
    --data-urlencode "text=Aixo es una prova" \\
    --data-urlencode "language=ca-ES"

Logs:        docker compose logs -f
Aturar:      docker compose --profile standalone down
Actualitzar: ./scripts/update.sh
EOF
