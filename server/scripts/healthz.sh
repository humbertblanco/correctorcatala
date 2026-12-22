#!/usr/bin/env bash
# Smoke test d'una instància desplegada. Surt amb 0 si tot va bé, 1 si alguna
# comprovació falla. Compatible amb bash 3.2 (macOS) i bash 5 (servidor).
#
# Ús: ./scripts/healthz.sh [--burst N] [domini | https://url-base]
#   Sense domini: DOMAIN de server/.env.
#   --burst N   Envia N peticions /v2/check seguides i compta els 429. Falla si
#               n'hi ha cap abans de la petició BURST_MIN_OK (per defecte 40),
#               si un 429 no porta Retry-After o si no porta CORS.
#               (Gasta quota de rate-limit de la teva IP: no ho facis en bucle.)
#
# Variables opcionals:
#   HEALTHZ_RESOLVE_IP  Força la IP (curl --resolve). Útil des del mateix servidor.
#   HEALTHZ_ORIGIN      Origen d'extensió per a la prova CORS
#                       (per defecte un chrome-extension:// fictici).
#   BURST_MIN_OK        Vegeu --burst.
#
# Peticions que fa sense --burst: 1 /healthz, 1-2 /v2/languages, 5 /v2/check,
# 1 OPTIONS, 2-3 a la landing. Molt per sota dels límits de nginx.
set -euo pipefail

cd "$(dirname "$0")/.."

usage() { sed -n '/^# Ús:/,/^#   BURST_MIN_OK/p' "$0" | sed 's/^# \{0,1\}//'; }

BURST=0
TARGET=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --burst)   BURST=${2:?--burst necessita un número}; shift 2 ;;
    --burst=*) BURST=${1#*=}; shift ;;
    -h|--help) usage; exit 0 ;;
    -*)        usage >&2; echo "Opció desconeguda: $1" >&2; exit 2 ;;
    *)         TARGET=$1; shift ;;
  esac
done
[[ $BURST =~ ^[0-9]+$ ]] || { echo "--burst ha de ser un número" >&2; exit 2; }

if [[ -z $TARGET ]]; then
  if [[ -f .env ]]; then
    # shellcheck disable=SC1091
    source ./.env
  fi
  TARGET=${DOMAIN:-localhost}
fi

case $TARGET in
  http://*|https://*) BASE=${TARGET%/} ;;
  *)                  BASE="https://${TARGET}" ;;
esac
HOSTPORT=${BASE#*://}
HOSTPORT=${HOSTPORT%%/*}
HOSTNAME_ONLY=${HOSTPORT%%:*}

CURL=(curl -sS --max-time 30)
if [[ -n ${HEALTHZ_RESOLVE_IP:-} ]]; then
  port=443
  [[ $BASE == http://* ]] && port=80
  [[ $HOSTPORT == *:* ]] && port=${HOSTPORT##*:}
  CURL+=(--resolve "${HOSTNAME_ONLY}:${port}:${HEALTHZ_RESOLVE_IP}")
fi

ORIGIN=${HEALTHZ_ORIGIN:-chrome-extension://abcdefghijklmnopabcdefghijklmnop}
BAD_ORIGIN=https://example.invalid

TMP=$(mktemp -d "${TMPDIR:-/tmp}/cc-healthz.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

FAILS=0
pass() { printf '  ✓ %s\n' "$*"; }
fail() { printf '  ✗ %s\n' "$*" >&2; FAILS=$((FAILS + 1)); }
info() { printf '  · %s\n' "$*"; }

# req METHOD PATH [args curl...] → imprimeix el codi HTTP; capçaleres a $TMP/h,
# cos a $TMP/b. Mai falla (codi 000 si no hi ha connexió).
req() {
  local method=$1 path=$2 code
  shift 2
  : >"$TMP/h"
  : >"$TMP/b"
  code=$("${CURL[@]}" -X "$method" -D "$TMP/h" -o "$TMP/b" -w '%{http_code}' "$@" "${BASE}${path}" 2>"$TMP/err") || code=000
  printf '%s' "$code"
}

# Valors d'una capçalera de l'última resposta (un per línia; nom sense majúscules).
hdr() {
  local name
  name=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  tr -d '\r' <"$TMP/h" | awk -v n="$name" '{ i = index($0, ":"); if (i > 0 && tolower(substr($0, 1, i - 1)) == n) { v = substr($0, i + 1); sub(/^[ \t]+/, "", v); print v } }'
}
hdr_count() { hdr "$1" | awk 'END { print NR }'; }
hdr_first() { hdr "$1" | sed -n 1p; }

# Nombre de matches de LT al cos de l'última resposta (cada match té un "rule":{).
count_matches() {
  awk 'BEGIN { n = 0 } { n += gsub(/"rule"[ \t]*:[ \t]*[{]/, "") } END { print n }' "$TMP/b"
}

check_text() { # text language → codi HTTP (resposta a $TMP/b)
  req POST /v2/check -H "Origin: $ORIGIN" --data-urlencode "text=$1" --data-urlencode "language=$2"
}

echo "== ${BASE} =="

echo "== /healthz =="
code=$(req GET /healthz)
if [[ $code == 200 && $(cat "$TMP/b") == ok ]]; then pass "/healthz → ok"; else fail "/healthz → HTTP $code: $(head -c 200 "$TMP/b")"; fi
cfg=$(hdr_first x-corrector-config)
[[ -n $cfg ]] && info "X-Corrector-Config: $cfg"

echo "== /v2/languages =="
code=$(req GET /v2/languages -H "Origin: $ORIGIN")
body=$(cat "$TMP/b")
if [[ $code == 200 ]]; then
  for v in ca-ES ca-ES-valencia ca-ES-balear; do
    if [[ $body == *"\"$v\""* ]]; then pass "$v"; else fail "$v no apareix a /v2/languages"; fi
  done
else
  fail "/v2/languages → HTTP $code"
fi

echo "== /v2/check (ca-ES, amb errors) =="
code=$(check_text "Aixo es una prova de la gramatica catalana." ca-ES)
n=$(count_matches)
if [[ $code == 200 && $n -ge 1 ]]; then pass "HTTP 200, $n matches"; else fail "HTTP $code, $n matches (n'esperava >= 1): $(head -c 200 "$TMP/b")"; fi
acao_n=$(hdr_count access-control-allow-origin)
acao_v=$(hdr_first access-control-allow-origin)
if [[ $acao_n == 1 && $acao_v == "$ORIGIN" ]]; then
  pass "exactament 1 Access-Control-Allow-Origin ($acao_v)"
else
  fail "Access-Control-Allow-Origin: $acao_n capçaleres (n'esperava 1 = $ORIGIN); valor: '${acao_v}'"
fi
cc=$(hdr_first cache-control)
if [[ $cc == *no-store* ]]; then pass "Cache-Control: $cc"; else fail "Cache-Control sense no-store: '${cc}'"; fi
vary=$(hdr vary | tr '\n' ' ')
if [[ $vary == *Origin* ]]; then pass "Vary inclou Origin"; else fail "Vary sense Origin: '${vary}'"; fi
expose=$(hdr_first access-control-expose-headers)
if [[ $expose == *Retry-After* ]]; then pass "Access-Control-Expose-Headers: $expose"; else fail "Retry-After no exposat per CORS: '${expose}'"; fi
hsts=$(hdr_first strict-transport-security)
if [[ -n $hsts || $BASE == http://* ]]; then pass "HSTS present"; else fail "falta Strict-Transport-Security"; fi

echo "== CORS =="
code=$(req OPTIONS /v2/check -H "Origin: $ORIGIN" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: content-type")
acao_n=$(hdr_count access-control-allow-origin)
if [[ $code == 204 && $acao_n == 1 ]]; then pass "preflight → 204 amb 1 ACAO"; else fail "preflight → HTTP $code amb $acao_n ACAO"; fi
code=$(req POST /v2/check -H "Origin: $BAD_ORIGIN" --data-urlencode "text=Bon dia." --data-urlencode "language=ca-ES")
acao_n=$(hdr_count access-control-allow-origin)
if [[ $code == 200 && $acao_n == 0 ]]; then
  pass "origen no permès → sense ACAO (el '*' de LT està amagat)"
else
  fail "origen no permès → HTTP $code amb $acao_n ACAO (n'esperava 0)"
fi

echo "== Variants =="
code=$(check_text "Hui anirem a la platja amb este xicot." ca-ES-valencia)
if [[ $code == 200 ]]; then pass "ca-ES-valencia → $(count_matches) matches"; else fail "ca-ES-valencia → HTTP $code"; fi
code=$(check_text "Es nin va anar a sa platja amb noltros." ca-ES-balear)
if [[ $code == 200 ]]; then pass "ca-ES-balear → $(count_matches) matches"; else fail "ca-ES-balear → HTTP $code"; fi

echo "== Landing =="
code=$(req GET / -H "Accept-Encoding: gzip")
if [[ $code == 200 ]]; then
  csp=$(hdr_first content-security-policy)
  if [[ $csp == *"connect-src 'self'"* ]]; then pass "Content-Security-Policy present"; else fail "falta o és incompleta la CSP: '${csp}'"; fi
  cc=$(hdr_first cache-control)
  if [[ $cc == *no-cache* ]]; then pass "HTML: Cache-Control: $cc"; else fail "HTML sense no-cache: '${cc}'"; fi
  enc=$(hdr_first content-encoding)
  if [[ $enc == gzip ]]; then pass "HTML comprimit (gzip)"; else info "HTML sense gzip (content-encoding: '${enc}')"; fi
  code=$(req GET /extension.zip -r 0-0)
  if [[ $code == 200 || $code == 206 ]]; then
    cc=$(hdr_first cache-control)
    if [[ $cc == *no-cache* ]]; then pass "extension.zip: Cache-Control: $cc"; else fail "extension.zip amb cache llarga: '${cc}'"; fi
  else
    info "extension.zip → HTTP $code (no comprovat)"
  fi
else
  info "GET / → HTTP $code: sense landing en aquest desplegament (normal en standalone)"
fi

if (( BURST > 0 )); then
  echo "== Ràfega: $BURST × /v2/check seguides =="
  min_ok=${BURST_MIN_OK:-40}
  ok=0; limited=0; other=0; first429=0; retry=""; acao429=""
  i=1
  while (( i <= BURST )); do
    code=$(check_text "Això és una prova de ràfega." ca-ES)
    case $code in
      200) ok=$((ok + 1)) ;;
      429)
        limited=$((limited + 1))
        if (( first429 == 0 )); then
          first429=$i
          retry=$(hdr_first retry-after)
          acao429=$(hdr_count access-control-allow-origin)
        fi
        ;;
      *) other=$((other + 1)); info "petició #$i → HTTP $code" ;;
    esac
    i=$((i + 1))
  done
  info "$ok × 200, $limited × 429, $other × altres"
  if (( first429 > 0 && first429 <= min_ok )); then
    fail "primer 429 a la petició #$first429 (n'esperava cap abans de la #$min_ok)"
  else
    pass "cap 429 a les primeres $(( BURST < min_ok ? BURST : min_ok )) peticions"
  fi
  if (( limited > 0 )); then
    if [[ -n $retry ]]; then pass "429 amb Retry-After: $retry"; else fail "429 sense Retry-After"; fi
    if [[ $acao429 == 1 ]]; then pass "429 amb 1 ACAO (l'extensió el pot llegir)"; else fail "429 amb $acao429 ACAO"; fi
  fi
  (( other == 0 )) || fail "$other respostes inesperades durant la ràfega"
fi

echo
if (( FAILS > 0 )); then
  echo "FALLAT: $FAILS comprovació(ns)"
  exit 1
fi
echo "OK"
