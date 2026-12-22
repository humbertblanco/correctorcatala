#!/usr/bin/env bash
# Actualitza les imatges (LT; i nginx/certbot en mode standalone) i recrea els
# contenidors que han canviat, sense sorpreses en un servidor compartit:
#   * No descarrega res si queda poc disc a Docker (MIN_FREE_GB, per defecte 3).
#   * Si LANGUAGETOOL_IMAGE està fixada per digest, `pull` no canvia res: per
#     pujar de versió, edita LANGUAGETOOL_IMAGE a .env i torna-ho a executar.
#   * Espera que LT respongui amb ca-ES (LT_HEALTH_TIMEOUT, per defecte 300 s).
#   * Esborra NOMÉS la imatge anterior de LT (KEEP_OLD_IMAGE=1 per conservar-la).
#     Mai `docker image prune` / `docker system prune`: afectaria altres projectes.
#
# Ús: ./scripts/update.sh          (FORCE=1 per saltar la comprovació de disc)
set -euo pipefail

cd "$(dirname "$0")/.."

log()  { printf '>> %s\n' "$*"; }
warn() { printf '!! %s\n' "$*" >&2; }
die()  { printf '!! %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Falta docker."
command -v curl >/dev/null 2>&1 || die "Falta curl."

if [[ -f .env ]]; then
  # shellcheck disable=SC1091
  source ./.env
fi
HOST_PORT=${HOST_PORT:-8010}
MIN_FREE_GB=${MIN_FREE_GB:-3}
LT_HEALTH_TIMEOUT=${LT_HEALTH_TIMEOUT:-300}

compose=(docker compose)
names=$(docker ps -a --format '{{.Names}}' 2>/dev/null) || names=""
if [[ $'\n'$names$'\n' == *$'\n'cc-nginx$'\n'* ]]; then
  compose+=(--profile standalone)
  log "Mode standalone detectat (cc-nginx existeix)."
fi

if [[ ${LANGUAGETOOL_IMAGE:-} == *:latest || ${LANGUAGETOOL_IMAGE:-} == erikvl87/languagetool ]]; then
  warn "LANGUAGETOOL_IMAGE='${LANGUAGETOOL_IMAGE}' no està fixada (tag flotant)."
  warn "Un pull pot canviar de versió de LT. Recomanat: fixar el digest (vegeu .env.example)."
fi

old_id=$(docker inspect --format '{{.Image}}' cc-lt 2>/dev/null) || old_id=""
old_ref=""
if [[ -n $old_id ]]; then
  old_ref=$(docker image inspect --format '{{index .RepoDigests 0}}' "$old_id" 2>/dev/null) || old_ref=""
fi

docker_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null) || docker_root=/var/lib/docker
avail_kb=$(df -Pk "$docker_root" | awk 'NR == 2 { print $4 }')
need_kb=$((MIN_FREE_GB * 1024 * 1024))
log "Espai lliure a $docker_root: $((avail_kb / 1024 / 1024)) GB (mínim $MIN_FREE_GB GB)."
if (( avail_kb < need_kb )) && [[ ${FORCE:-0} != 1 ]]; then
  die "Poc espai per descarregar una imatge nova. Allibera disc o FORCE=1 si saps que la imatge ja és local."
fi

log "docker compose pull..."
"${compose[@]}" pull

log "docker compose up -d (només recrea el que ha canviat)..."
"${compose[@]}" up -d

log "Esperant que LT respongui a 127.0.0.1:${HOST_PORT} (màx. ${LT_HEALTH_TIMEOUT}s)..."
deadline=$((SECONDS + LT_HEALTH_TIMEOUT))
healthy=0
while (( SECONDS < deadline )); do
  out=$(curl -fsS --max-time 5 "http://127.0.0.1:${HOST_PORT}/v2/languages" 2>/dev/null) || out=""
  if [[ $out == *'"ca-ES"'* ]]; then healthy=1; break; fi
  sleep 3
done
if (( ! healthy )); then
  "${compose[@]}" logs --tail 80 languagetool >&2 || true
  die "LT no respon. Imatge anterior: ${old_ref:-$old_id} (rollback: posa-la a LANGUAGETOOL_IMAGE i 'docker compose up -d')."
fi
log "LT respon."

new_id=$(docker inspect --format '{{.Image}}' cc-lt 2>/dev/null) || new_id=""
if [[ -n $old_id && $old_id != "$new_id" ]]; then
  log "Imatge de LT nova: $new_id (abans: ${old_ref:-$old_id})."
  if [[ ${KEEP_OLD_IMAGE:-0} == 1 ]]; then
    log "Conservo la imatge anterior (KEEP_OLD_IMAGE=1)."
  elif docker image rm "$old_id" >/dev/null 2>&1; then
    log "Imatge anterior esborrada (només aquesta)."
  else
    warn "No he pogut esborrar $old_id (té més etiquetes o la fa servir un altre contenidor)."
    warn "Si no la necessites: docker image rm $old_id"
  fi
  log "Rollback: LANGUAGETOOL_IMAGE=${old_ref:-$old_id} a .env + 'docker compose up -d' (la tornarà a descarregar)."
else
  log "La imatge de LT no ha canviat."
fi

log "Versions:"
"${compose[@]}" images
log "Comprovació completa: ./scripts/healthz.sh ${DOMAIN:-<domini>}"
