#!/usr/bin/env bash
# =============================================================================
# Corrector Català — desplegament a un VPS amb Plesk (nginx compartit).
# Executa-ho com a root des de /opt/corrector/server (o des d'on sigui: el
# script es posiciona sol a server/).
#
# Pensat per a un nginx amb 100+ vhosts d'altres clients:
#   * mai `systemctl restart nginx`: només `reload`, i només després que
#     `nginx -t` passi;
#   * si nginx ja falla ABANS de començar, no toca res;
#   * còpia de seguretat amb data de cc-shared.conf + cc-corrector.conf a
#     /var/backups/corrector/nginx/<data>/ (fora de conf.d: allà tot *.conf
#     es carregaria);
#   * si `nginx -t`, el reload o la verificació posterior fallen, restaura la
#     còpia, torna a recarregar i surt amb codi != 0;
#   * comprova que la config nova és la que serveix nginx de debò (capçalera
#     X-Corrector-Config de /healthz), perquè un reload rebutjat no dona error.
#
# Passos:
#   1. Comprovacions: root, eines, .env, `nginx -t` de l'estat actual,
#      aa-default-fallback.conf present (vegeu docs/DEPLOYMENT_NOTES.md, #1).
#   2. Subdomini i certificat de Plesk: només es creen/emeten si falten
#      (o amb --issue-cert). Abans s'emetia un certificat a cada execució.
#   3. Renderitza les dues configs a un directori temporal. Si són idèntiques
#      a les instal·lades, no recarrega res.
#   4. Instal·la + `nginx -t` + reload + verificació (amb rollback automàtic).
#   5. `docker compose up -d languagetool` (només recrea el contenidor si la
#      imatge o la config han canviat) i espera que /v2/languages tingui ca-ES.
#      No descarrega cap imatge si no és local, tret de --allow-pull.
#   6. Smoke test complet: scripts/healthz.sh.
#
# Ús: ./plesk/plesk-deploy.sh [opcions]
#   --dry-run      Mostra el diff de la config i què faria; no canvia res.
#   --issue-cert   Força l'emissió del certificat Let's Encrypt via Plesk.
#   --skip-lt      No toca el contenidor de LanguageTool.
#   --allow-pull   Permet que docker descarregui la imatge de LT si no és local.
#   --no-smoke     No executa scripts/healthz.sh al final (útil per a cron).
#   -h, --help     Aquesta ajuda.
#
# Codis de sortida: 0 OK · 1 ús/prerequisits · 2 nginx ja trencat o falta el
# fallback · 3 certificat · 4 nginx -t · 5 reload · 6 config no activa ·
# 7 imatge LT no local · 8 LT no respon · 9 smoke test.
# =============================================================================
set -euo pipefail
umask 022
# nginx i plesk viuen a /usr/sbin, que cron no posa al PATH.
PATH=$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SERVER_DIR=$(dirname -- "$SCRIPT_DIR")
cd -- "$SERVER_DIR"

NGINX_CONF_D=${NGINX_CONF_D:-/etc/nginx/conf.d}
BACKUP_ROOT=${BACKUP_ROOT:-/var/backups/corrector/nginx}
LT_HEALTH_TIMEOUT=${LT_HEALTH_TIMEOUT:-300}
MANAGED_FILES=(cc-shared.conf cc-corrector.conf)

DRY_RUN=0
ISSUE_CERT=0
SKIP_LT=0
NO_SMOKE=0
ALLOW_PULL=${ALLOW_PULL:-0}

log()  { printf '>> %s\n' "$*"; }
warn() { printf '!! %s\n' "$*" >&2; }
die()  { local code=$1; shift; printf '!! %s\n' "$*" >&2; exit "$code"; }

usage() {
  sed -n '/^# Ús:/,/^#   -h/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case $1 in
    --dry-run)    DRY_RUN=1 ;;
    --issue-cert) ISSUE_CERT=1 ;;
    --skip-lt)    SKIP_LT=1 ;;
    --no-smoke)   NO_SMOKE=1 ;;
    --allow-pull) ALLOW_PULL=1 ;;
    -h|--help)    usage; exit 0 ;;
    *)            usage >&2; die 1 "Opció desconeguda: $1" ;;
  esac
  shift
done

# --- 1. Comprovacions --------------------------------------------------------
[[ ${EUID} -eq 0 ]] || die 1 "Cal executar-ho com a root."

# Una sola execució alhora (p. ex. cron + execució manual).
if command -v flock >/dev/null 2>&1; then
  exec 9>/run/cc-plesk-deploy.lock
  flock -n 9 || die 1 "Ja hi ha un plesk-deploy.sh en marxa."
fi

for cmd in nginx systemctl docker curl envsubst install sha256sum cmp diff plesk; do
  command -v "$cmd" >/dev/null 2>&1 || die 1 "Falta la comanda '$cmd'."
done

[[ -f .env ]] || die 1 "Falta server/.env (copia .env.example i edita DOMAIN, EMAIL_FOR_LE, HOST_PORT)."
# shellcheck disable=SC1091
source ./.env

# (No posis apòstrofs dins de "${VAR:?...}": bash els tracta com a cometes.)
[[ -n ${DOMAIN:-} ]] || die 1 "DOMAIN ha d'estar definit a .env"
[[ -n ${HOST_PORT:-} ]] || die 1 "HOST_PORT ha d'estar definit a .env (port localhost de LT; a producció 8011)"
[[ $HOST_PORT =~ ^[0-9]+$ ]] || die 1 "HOST_PORT ha de ser un número (ara: '$HOST_PORT')."
if [[ ${HOST_BIND:-127.0.0.1} != 127.0.0.1 ]]; then
  warn "HOST_BIND=${HOST_BIND}: LT confia en X-Forwarded-For; no l'exposis fora de 127.0.0.1."
fi

PARENT_DOMAIN=${DOMAIN#*.}
SUBNAME=${DOMAIN%%.*}
PLESK_VHOSTS_DIR=${PLESK_VHOSTS_DIR:-/var/www/vhosts/system}
NGINX_VHOST=$PLESK_VHOSTS_DIR/${DOMAIN}/conf/nginx.conf
LOG_DIR=$PLESK_VHOSTS_DIR/${DOMAIN}/logs
LANDING_DIR=${LANDING_DIR:-$(dirname -- "$SERVER_DIR")/landing}

TMP_DIR=$(mktemp -d)
trap 'rm -rf -- "$TMP_DIR"' EXIT

log "nginx -t de l'estat actual (abans de tocar res)..."
if ! nginx -t >"$TMP_DIR/nginx-t-baseline.log" 2>&1; then
  cat "$TMP_DIR/nginx-t-baseline.log" >&2
  die 2 "nginx ja falla ABANS del desplegament. No toco res: arregla-ho primer."
fi

FALLBACK=$NGINX_CONF_D/aa-default-fallback.conf
if [[ ! -f $FALLBACK && ${CC_SKIP_FALLBACK_CHECK:-0} != 1 ]]; then
  die 2 "Falta $FALLBACK. Sense ell, el nostre server block es converteix en el default de la IP i trenca altres vhosts (docs/DEPLOYMENT_NOTES.md, Gotcha #1). Copia server/plesk/aa-default-fallback.conf adaptat a aquest servidor, o CC_SKIP_FALLBACK_CHECK=1 si saps què fas."
fi

# Avís (no bloqueja) si el fallback s'ha desviat del server.conf actual de Plesk.
normalize_conf() {
  sed -e 's/#.*$//' -e 's/[[:space:]]default_server//g' -e 's/[[:space:]]*$//' -- "$1" \
    | grep -v '^[[:space:]]*$' || true
}
if [[ -f $FALLBACK && -f /etc/nginx/plesk.conf.d/server.conf ]]; then
  if ! diff -q <(normalize_conf /etc/nginx/plesk.conf.d/server.conf) <(normalize_conf "$FALLBACK") >/dev/null; then
    warn "aa-default-fallback.conf difereix de /etc/nginx/plesk.conf.d/server.conf (a part de default_server)."
    warn "Revisa-ho: diff /etc/nginx/plesk.conf.d/server.conf $FALLBACK"
  fi
fi

# --- 2. Subdomini i certificat ------------------------------------------------
domain_exists() {
  plesk bin domain --info "$DOMAIN" >/dev/null 2>&1 \
    || plesk bin subdomain --info "$SUBNAME" -domain "$PARENT_DOMAIN" >/dev/null 2>&1
}

if domain_exists; then
  log "Subdomini Plesk $DOMAIN: ja existeix."
elif (( DRY_RUN )); then
  warn "dry-run: el subdomini $DOMAIN no existeix; es crearia."
else
  log "Creant el subdomini $SUBNAME sota $PARENT_DOMAIN..."
  plesk bin subdomain --create "$SUBNAME" -domain "$PARENT_DOMAIN" -ssl true -ssl-redirect true
fi

detect_cert() {
  [[ -f $NGINX_VHOST ]] || return 0
  awk '/^[[:space:]]*ssl_certificate[[:space:]]/ { v = $2; gsub(/[";]/, "", v); print v; exit }' "$NGINX_VHOST"
}

CERT_FILE=$(detect_cert)
if (( ISSUE_CERT )) || [[ -z $CERT_FILE || ! -f $CERT_FILE ]]; then
  if (( DRY_RUN )); then
    warn "dry-run: caldria emetre el certificat (CERT_FILE='${CERT_FILE}')."
  else
    [[ -n ${EMAIL_FOR_LE:-} ]] || die 1 "EMAIL_FOR_LE ha d'estar definit a .env per emetre el certificat"
    log "Emetent el certificat Let's Encrypt via l'extensió de Plesk..."
    plesk bin extension --exec letsencrypt cli.php -d "$DOMAIN" -m "$EMAIL_FOR_LE" \
      || die 3 "L'emissió ha fallat. Comprova que el DNS apunta aquí i que 80/443 són oberts."
    CERT_FILE=$(detect_cert)
  fi
fi
if [[ -z $CERT_FILE || ! -f $CERT_FILE ]]; then
  (( DRY_RUN )) || die 3 "No trobo la ruta del certificat a $NGINX_VHOST (llegit: '${CERT_FILE}')."
  CERT_FILE=/dev/null/cert-pendent
fi
log "Certificat: $CERT_FILE"
if [[ -f $CERT_FILE ]] && command -v openssl >/dev/null 2>&1; then
  if ! openssl x509 -checkend $((14 * 24 * 3600)) -noout -in "$CERT_FILE" >/dev/null 2>&1; then
    warn "El certificat caduca d'aquí a menys de 14 dies (o no s'ha pogut llegir)."
    warn "Plesk l'hauria de renovar sol; si no ho fa, torna-ho a executar amb --issue-cert."
  fi
fi

detect_listen_ip() {
  local ip=""
  if [[ -f $NGINX_VHOST ]]; then
    ip=$(grep -oE 'listen[[:space:]]+"?[0-9]{1,3}(\.[0-9]{1,3}){3}:443' "$NGINX_VHOST" \
         | grep -oE '[0-9]{1,3}(\.[0-9]{1,3}){3}' | sed -n 1p) || true
  fi
  if [[ -z $ip ]]; then
    ip=$(ip -4 -o addr show scope global | awk '{ split($4, a, "/"); print a[1] }' | sed -n 1p) || true
  fi
  printf '%s' "$ip"
}
LISTEN_IP=${LISTEN_IP:-$(detect_listen_ip)}
[[ -n $LISTEN_IP ]] || die 1 "No he pogut detectar la IP d'escolta; defineix LISTEN_IP a .env."
log "IP d'escolta: $LISTEN_IP"

[[ -d $LANDING_DIR ]] || warn "No existeix $LANDING_DIR: la landing donarà 404 fins que la sincronitzis."

# Imatge que farà servir el servei languagetool segons docker-compose.yml + .env.
lt_image() {
  local img
  img=$(docker compose config --images languagetool 2>/dev/null | sed -n 1p) || img=""
  if [[ -z $img ]]; then
    img=$(docker compose config 2>/dev/null \
          | awk '/^  languagetool:/ { s = 1; next } s && /^  [^ ]/ { s = 0 } s && /^    image:/ { print $2; exit }') || img=""
  fi
  printf '%s' "$img"
}

# Imatge de LT comprovada ABANS de tocar nginx: amb el disc gairebé ple no
# volem descobrir a mig desplegament que caldria descarregar ~1 GB.
LT_PULL_POLICY=never
if (( ! SKIP_LT )); then
  LT_IMAGE=$(lt_image)
  if [[ -n $LT_IMAGE ]] && docker image inspect "$LT_IMAGE" >/dev/null 2>&1; then
    log "Imatge de LT: $LT_IMAGE (local, no es descarregarà res)."
  elif (( ALLOW_PULL )); then
    warn "La imatge '${LT_IMAGE:-?}' no és local: es descarregarà (~1 GB). Espai lliure:"
    df -h "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)" >&2 || true
    LT_PULL_POLICY=missing
  elif (( DRY_RUN )); then
    warn "dry-run: la imatge de LT '${LT_IMAGE:-?}' NO és local: caldria --allow-pull (descàrrega)."
  else
    die 7 "La imatge '${LT_IMAGE:-?}' no és local i no s'ha indicat --allow-pull. No toco res. Fixa LANGUAGETOOL_IMAGE al digest que ja corre (docs/DEPLOYMENT_NOTES.md) o afegeix --allow-pull si hi ha disc."
  fi
fi

# --- 3. Renderitzat -------------------------------------------------------------
# CONFIG_ID = hash de les entrades: estable si res no canvia (idempotent).
CONFIG_ID=$(
  {
    cat plesk/cc-shared.conf plesk/cc-corrector.conf.template
    printf '%s\n' "$DOMAIN" "$LISTEN_IP" "$CERT_FILE" "$HOST_PORT" "$LOG_DIR" "$LANDING_DIR"
  } | sha256sum | cut -c1-12
)

# shellcheck disable=SC2016  # literal list of placeholders for envsubst
ENVSUBST_VARS='${DOMAIN} ${LISTEN_IP} ${CERT_FILE} ${UPSTREAM_PORT} ${LOG_DIR} ${LANDING_DIR} ${CONFIG_ID}'
DOMAIN=$DOMAIN LISTEN_IP=$LISTEN_IP CERT_FILE=$CERT_FILE UPSTREAM_PORT=$HOST_PORT \
LOG_DIR=$LOG_DIR LANDING_DIR=$LANDING_DIR CONFIG_ID=$CONFIG_ID \
  envsubst "$ENVSUBST_VARS" <plesk/cc-corrector.conf.template >"$TMP_DIR/cc-corrector.conf"
cp -- plesk/cc-shared.conf "$TMP_DIR/cc-shared.conf"

if grep -nE '\$\{[A-Z_]+\}' "$TMP_DIR/cc-corrector.conf" >&2; then
  die 1 "Queden placeholders sense substituir a cc-corrector.conf (línies a dalt)."
fi

CHANGED=0
for f in "${MANAGED_FILES[@]}"; do
  if ! cmp -s -- "$TMP_DIR/$f" "$NGINX_CONF_D/$f"; then CHANGED=1; fi
done

if (( DRY_RUN )); then
  for f in "${MANAGED_FILES[@]}"; do
    old=$NGINX_CONF_D/$f
    [[ -f $old ]] || old=/dev/null
    log "diff $f (instal·lat → nou):"
    diff -u -- "$old" "$TMP_DIR/$f" || true
  done
  if (( CHANGED )); then
    log "dry-run: la config de nginx CANVIARIA (backup + nginx -t + reload)."
  else
    log "dry-run: la config de nginx no canvia."
  fi
  if (( ! SKIP_LT )); then
    log "dry-run: 'docker compose up -d languagetool' recrearia cc-lt si la imatge o l'entorn han canviat."
  fi
  exit 0
fi

# --- 4. Instal·lació transaccional + reload -----------------------------------
fetch_config_id() {
  curl -sS --max-time 5 --resolve "${DOMAIN}:443:${LISTEN_IP}" -o /dev/null -D - \
    "https://${DOMAIN}/healthz" 2>/dev/null \
    | tr -d '\r' | awk -F': *' 'tolower($1) == "x-corrector-config" { print $2 }'
}

verify_live_config() {
  local i id
  for ((i = 0; i < 15; i++)); do
    id=$(fetch_config_id) || true
    [[ $id == "$CONFIG_ID" ]] && return 0
    sleep 1
  done
  warn "nginx no serveix la config esperada (X-Corrector-Config='${id:-}', esperat '$CONFIG_ID')."
  return 1
}

BACKUP_DIR=""
restore_backup() {
  local f
  for f in "${MANAGED_FILES[@]}"; do
    if [[ -f $BACKUP_DIR/$f ]]; then
      cp -p -- "$BACKUP_DIR/$f" "$NGINX_CONF_D/$f"
    elif [[ -f $BACKUP_DIR/$f.absent ]]; then
      rm -f -- "$NGINX_CONF_D/$f"
    fi
  done
}

rollback() {
  warn "Restaurant la configuració anterior des de $BACKUP_DIR ..."
  restore_backup
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx || warn "El reload després de restaurar ha fallat: revisa 'systemctl status nginx'."
  else
    warn "ALERTA: nginx -t falla fins i tot amb la còpia restaurada. Revisa-ho a mà ARA (no reiniciïs nginx)."
  fi
}

if (( CHANGED )); then
  BACKUP_DIR=$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)
  mkdir -p -- "$BACKUP_DIR"
  chmod 700 "$BACKUP_ROOT"
  for f in "${MANAGED_FILES[@]}"; do
    if [[ -f $NGINX_CONF_D/$f ]]; then
      cp -p -- "$NGINX_CONF_D/$f" "$BACKUP_DIR/$f"
    else
      : >"$BACKUP_DIR/$f.absent"
    fi
  done
  log "Còpia de seguretat: $BACKUP_DIR"

  # Escriu primer a un nom que nginx no carrega (no acaba en .conf) dins del
  # mateix directori (context SELinux correcte) i després rename atòmic.
  for f in "${MANAGED_FILES[@]}"; do
    install -m 0644 -o root -g root -- "$TMP_DIR/$f" "$NGINX_CONF_D/.$f.cc-new"
  done
  for f in "${MANAGED_FILES[@]}"; do
    mv -f -- "$NGINX_CONF_D/.$f.cc-new" "$NGINX_CONF_D/$f"
    if command -v restorecon >/dev/null 2>&1; then restorecon -F -- "$NGINX_CONF_D/$f" 2>/dev/null || true; fi
  done

  log "nginx -t amb la config nova..."
  if ! nginx -t >"$TMP_DIR/nginx-t.log" 2>&1; then
    cat "$TMP_DIR/nginx-t.log" >&2
    rollback
    die 4 "nginx -t ha fallat amb la config nova; s'ha restaurat l'anterior."
  fi

  log "systemctl reload nginx (mai restart)..."
  if ! systemctl reload nginx; then
    rollback
    die 5 "El reload ha fallat; s'ha restaurat la config anterior."
  fi

  log "Verificant que nginx serveix la config nova ($CONFIG_ID)..."
  if ! verify_live_config; then
    warn "Probablement el reload s'ha rebutjat. Mira: journalctl -u nginx -n 50; tail -n 50 /var/log/nginx/error.log"
    rollback
    die 6 "La config nova no s'ha activat; s'ha restaurat l'anterior."
  fi
  log "Config de nginx activa."
else
  log "La config de nginx no ha canviat."
  if ! verify_live_config; then
    log "Els fitxers instal·lats no són els que serveix nginx: provant un reload..."
    nginx -t >"$TMP_DIR/nginx-t.log" 2>&1 || { cat "$TMP_DIR/nginx-t.log" >&2; die 4 "nginx -t falla."; }
    systemctl reload nginx || die 5 "El reload ha fallat."
    verify_live_config || die 6 "nginx continua sense servir la config instal·lada."
  fi
fi

# --- 5. LanguageTool -------------------------------------------------------------
wait_lt_healthy() {
  local deadline=$((SECONDS + LT_HEALTH_TIMEOUT)) out
  while (( SECONDS < deadline )); do
    out=$(curl -fsS --max-time 5 "http://127.0.0.1:${HOST_PORT}/v2/languages" 2>/dev/null) || out=""
    [[ $out == *'"ca-ES"'* ]] && return 0
    sleep 3
  done
  return 1
}

if (( SKIP_LT )); then
  log "--skip-lt: no toco el contenidor de LanguageTool."
else
  log "docker compose up -d languagetool (només recrea si la imatge o la config han canviat)..."
  up_args=(up -d)
  up_help=$(docker compose up --help 2>&1) || true
  if [[ $up_help == *--pull* ]]; then up_args+=(--pull "$LT_PULL_POLICY"); fi
  docker compose "${up_args[@]}" languagetool

  log "Esperant que LT respongui a 127.0.0.1:${HOST_PORT} (màx. ${LT_HEALTH_TIMEOUT}s)..."
  if ! wait_lt_healthy; then
    docker compose logs --tail 80 languagetool >&2 || true
    die 8 "LT no respon amb ca-ES a /v2/languages. nginx ja té la config nova; per tornar enrere vegeu docs/DEPLOYMENT_NOTES.md (Rollback)."
  fi
  log "LT respon."
fi

# --- 6. Smoke test -----------------------------------------------------------------
if (( NO_SMOKE )); then
  log "--no-smoke: salto scripts/healthz.sh."
else
  log "Smoke test contra https://${DOMAIN} (via ${LISTEN_IP})..."
  HEALTHZ_RESOLVE_IP=$LISTEN_IP "$SERVER_DIR/scripts/healthz.sh" "$DOMAIN" \
    || die 9 "El smoke test ha fallat (detall a dalt). Rollback: docs/DEPLOYMENT_NOTES.md."
fi

cat <<EOF

✅ Desplegament Plesk completat.

API:          https://${DOMAIN}/v2/
Health:       https://${DOMAIN}/healthz   (X-Corrector-Config: ${CONFIG_ID})
LT upstream:  127.0.0.1:${HOST_PORT} (només localhost)
Còpia nginx:  ${BACKUP_DIR:-(cap canvi, no calia)}

Logs:
  docker compose logs -f languagetool         # LT
  tail -f ${LOG_DIR}/proxy_access_ssl_log     # nginx access
  tail -f ${LOG_DIR}/proxy_error_log          # nginx errors

Re-render config:  ./plesk/plesk-deploy.sh            (idempotent)
Prova de ràfega:   ./scripts/healthz.sh --burst 40 ${DOMAIN}
Actualitzar LT:    ./scripts/update.sh
EOF
