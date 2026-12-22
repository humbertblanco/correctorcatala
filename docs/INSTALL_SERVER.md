# Autohostatge del servidor

Aquesta guia cobreix les **dues maneres** d'aixecar el backend del Corrector Català. Tria la que encaixi amb la teva infraestructura:

| Mode                                           | Quan fer-lo servir                                                            | Script                          |
|------------------------------------------------|-------------------------------------------------------------------------------|---------------------------------|
| **A. Standalone**                              | VPS net, Docker és l'única cosa que escolta als ports 80/443                  | `scripts/bootstrap.sh`          |
| **B. Darrere d'un Plesk**                      | El servidor ja té Plesk amb altres dominis i un nginx propi                   | `plesk/plesk-deploy.sh`         |
| C. Darrere d'un altre proxy (Cloudflare Tunnel, Traefik, k8s...) | Vols que el teu balancer existent enviï a `127.0.0.1:${HOST_PORT}`            | (manual; consulta el mode B com a referència) |

Tots tres modes comparteixen el mateix contenidor LanguageTool. La diferència és **qui termina TLS i fa de reverse proxy**. Els modes A i B apliquen exactament les mateixes regles de límits, CORS i capçaleres (vegeu [Límits, CORS i memòria cau](#límits-cors-i-memòria-cau)).

---

## Requisits comuns

- Linux amb Docker i Docker Compose v2 ≥ 2.20 (`docker compose version`).
- ≥ 1 GB de RAM lliure (recomanat 2-4 GB amb `JAVA_XMX=4g`).
- 5 GB de disc lliures (la imatge de LanguageTool ocupa ~1 GB i, en actualitzar, durant uns minuts n'hi ha dues).
- Domini/subdomini amb DNS A/AAAA apuntant a la IP del servidor.
- Ports 80 i 443 oberts a Internet.

---

## A. Mode standalone (VPS net)

```bash
git clone https://github.com/humbertblanco/correctorcatala.git
cd correctorcatala/server
cp .env.example .env
$EDITOR .env                # DOMAIN=, EMAIL_FOR_LE=, LANGUAGETOOL_IMAGE= (versió fixada)
./scripts/bootstrap.sh      # primera emissió cert + arrencada + smoke test
```

`bootstrap.sh` aixeca **tres serveis**:
- `cc-lt` (LanguageTool, port intern 8010, exposat a `127.0.0.1:8010` per defecte)
- `cc-nginx` (TLS, CORS, rate-limit; ports 80/443). Recarrega la config cada 6 h perquè agafi els certificats renovats.
- `cc-certbot` (renovació Let's Encrypt cada 12h)

El mode standalone serveix **només l'API** (`/v2/`, `/healthz`); qualsevol altra ruta torna 404. La landing pública només es publica al desplegament Plesk.

Test:

```bash
./scripts/healthz.sh
```

L'script comprova `/healthz`, les tres variants catalanes de `/v2/languages`, que `/v2/check` torna matches, que hi ha **exactament una** capçalera `Access-Control-Allow-Origin` per a un origen d'extensió (i cap per a un origen no permès), i les capçaleres de cache i seguretat. Surt amb codi ≠ 0 si alguna cosa falla.

> **Nota (v0.3):** fins ara el contenidor nginx muntava `nginx/conf.d` en només lectura i la imatge oficial **se saltava** el renderitzat de la plantilla (`ERROR: /etc/nginx/templates exists, but /etc/nginx/conf.d is not writable`). Ara el muntatge és de lectura-escriptura i la config renderitzada queda a `nginx/conf.d/api.conf` (ignorada per git).

---

## B. Darrere d'un Plesk

Aquesta és la nostra producció real (`https://corrector.damosenelblanco.com`).

### Per què no fem servir el camp "Additional nginx directives" del panell

Plesk Obsidian té un camp "Apache & nginx Settings → Additional nginx directives" que escriu a `/var/www/vhosts/system/<domain>/conf/vhost_ssl_nginx.conf`. **Però el template per defecte de Plesk no inclou aquest fitxer** — el registre que fa que s'inclogui es crea per la base de dades quan deses des del panell. Forçar-lo per CLI és fràgil (esquema sense una flag pública estable).

Solució neta: un **server block propi** a `/etc/nginx/conf.d/cc-corrector.conf` que es carrega abans del bloc auto-generat de Plesk (`zz010_psa_nginx.conf`) i guanya per SNI. nginx avisa amb `[warn] conflicting server name` (inofensiu). Plesk continua mantenint el certificat (incloses les renovacions automàtiques).

### Procediment

```bash
ssh root@<servidor-plesk>

# 1. Clona el repo i posa la configuració
git clone https://github.com/humbertblanco/correctorcatala.git /opt/corrector
cd /opt/corrector/server
cp .env.example .env
$EDITOR .env
#   DOMAIN=corrector.exemple.cat       (subdomini sota un domini que Plesk ja gestiona)
#   EMAIL_FOR_LE=tu@exemple.cat
#   HOST_BIND=127.0.0.1                 (obligatori: LT confia en X-Forwarded-For)
#   HOST_PORT=8011                      (port localhost; tria un que no estigui ocupat)
#   JAVA_XMS=1g
#   JAVA_XMX=4g
#   LANGUAGETOOL_IMAGE=erikvl87/languagetool:6.7-dockerupdate-4   (o un digest, vegeu més avall)

# 2. Revisa què faria (no canvia res)
./plesk/plesk-deploy.sh --dry-run

# 3. Desplega: subdomini + certificat (si falten) + nginx + LT + smoke test
./plesk/plesk-deploy.sh --allow-pull     # --allow-pull només la primera vegada (descarrega LT)
```

`plesk-deploy.sh` és idempotent i transaccional:
- Si nginx ja falla abans de començar, **no toca res**.
- Fa còpia de seguretat de `cc-shared.conf` i `cc-corrector.conf` a `/var/backups/corrector/nginx/<data>/`.
- Només fa `systemctl reload nginx` (mai `restart`), i només si `nginx -t` passa.
- Comprova que la config nova és la que serveix nginx de debò (capçalera `X-Corrector-Config` de `/healthz`). Si no, restaura la còpia i surt amb error.
- Recrea el contenidor de LT només si la imatge o l'entorn han canviat, i espera que respongui.
- Si la imatge de LT no és local, s'atura abans de tocar res (tret de `--allow-pull`).

Pots tornar-lo a executar després de:
- Editar `.env` (canviar el port, dominis, la imatge, etc.)
- Editar `plesk/cc-shared.conf` o `plesk/cc-corrector.conf.template`
- Una renovació del certificat que en canviï la ruta

### Comprovació

```bash
curl https://corrector.exemple.cat/healthz                   # → ok
curl https://corrector.exemple.cat/v2/languages | jq         # → llista amb ca-ES, ca-ES-valencia, ca-ES-balear
./scripts/healthz.sh corrector.exemple.cat                   # bateria completa de tests
./scripts/healthz.sh --burst 40 corrector.exemple.cat        # 40 peticions seguides: cap 429
```

### Detalls que cal recordar

- **Port localhost**: `${HOST_PORT}` (a producció 8011). Si en vols un altre, edita `.env` i torna a executar `plesk-deploy.sh`.
- **Certificat**: el manté Plesk. La nostra plantilla referencia el fitxer que Plesk genera (típicament `/usr/local/psa/var/certificates/<hash>`). El deploy script el detecta automàticament a cada execució.
- **Logs nginx**: `/var/www/vhosts/system/${DOMAIN}/logs/proxy_access_ssl_log` (Plesk els roti). Format `combined` però **sense query string**: si algú fa `GET /v2/check?text=...`, el text no queda al log.
- **Logs LT**: `docker compose logs -f languagetool` (rotats: 3 × 10 MB).
- **Renovació**: automàtica via Plesk.

---

## Límits, CORS i memòria cau

### El problema de la IP compartida (per què ho hem canviat)

Fins a la v0.2 hi havia dos límits encadenats i tots dos eren massa estrictes:

1. **nginx**: 30 peticions/min per IP amb una ràfega de 10. L'extensió revisa el text després de cada pausa de 700 ms mentre escrius, així que un usuari actiu rebia `429` després d'unes 11 peticions ràpides i **les correccions s'aturaven sense avisar**. En una oficina o escola, tothom surt per la mateixa IP (NAT) i compartia aquest límit.
2. **LanguageTool**: `requestLimit=120` cada 60 s *per IP*... però LT veia totes les peticions venint de la IP del proxy (el gateway de Docker). A la pràctica era **un únic límit global de 120 peticions/min per a tots els usuaris alhora**.

### Configuració actual

| On                | Què                                                   | Valor                          | Per què |
|-------------------|-------------------------------------------------------|--------------------------------|---------|
| nginx `/v2/check` | `limit_req` per IP                                    | 120/min (2/s) + ràfega 60, `nodelay` | Un escriptor ràpid fa ~1,4 peticions/s com a màxim; 2/s sostingut + 60 de ràfega cobreix diverses persones actives darrere d'un NAT. |
| nginx resta de `/v2/` (`/v2/languages`...) | `limit_req` per IP          | 60/min + ràfega 30             | Endpoints barats que l'extensió crida poc. Qualsevol ruta que no sigui exactament `/v2/check` va a aquest cubell (més estricte), així que no es pot esquivar el límit amb rutes rares. |
| nginx `/v2/`      | `limit_conn` per IP                                   | 20 peticions alhora            | L'extensió cancel·la les peticions velles: un usuari en té 1-2 en vol. |
| nginx             | resposta `429`                                        | JSON + `Retry-After: 10` + CORS | L'extensió pot llegir el 429 i esperar (la capçalera s'exposa amb `Access-Control-Expose-Headers`). Els 429 que vinguin de LT es tradueixen igual. |
| nginx             | `502/503/504` (LT reiniciant, cua plena, timeout)     | JSON `503` + `Retry-After: 30` + CORS | En lloc d'una pàgina HTML sense CORS que l'extensió no pot llegir. |
| nginx → LT        | `X-Forwarded-For`                                     | `$remote_addr` (una sola IP)   | Mai la cadena que envia el client: així ningú pot fer-se passar per una altra IP davant del limitador de LT. |
| LT                | `trustXForwardForHeader`                              | `true`                         | LT aplica el seu límit per IP **real** en lloc de per IP del proxy. |
| LT                | `requestLimit` / període                              | 300 / 60 s per IP              | Per sobre del pitjor primer minut de nginx (60 + 120 = 180): nginx és qui talla primer, amb una resposta neta; LT només és la xarxa de seguretat. |
| LT                | `cacheSize` / `cacheTTLSeconds`                       | 20 000 frases / 900 s          | L'extensió reenvia tot el text a cada pausa: les frases que no han canviat surten de la memòria cau. |
| LT                | `maxCheckTimeMillis`                                  | 20 000                         | Atura una comprovació patològica; nginx espera fins a 30 s (`proxy_read_timeout`). |
| LT                | `maxWorkQueueSize`                                    | 64                             | Si LT va saturat, respon `503` de seguida en lloc d'acumular peticions. |

Tots els valors de LT es poden ajustar a `.env` sense tocar el compose (`LT_CACHE_SIZE`, `LT_REQUEST_LIMIT`, etc.; vegeu `.env.example`). Recorda que el `requestLimit` de LT ha de quedar **per sobre** de la ràfega + 1 minut de nginx.

> ⚠️ Amb `trustXForwardForHeader=true`, el port de LT **mai** s'ha d'exposar fora de `127.0.0.1` (`HOST_BIND`): qualsevol que hi arribés directament podria inventar-se la IP.

### Una escola o oficina amb molta gent darrere d'una IP

Si una organització ens ho demana, es pot afegir la seva xarxa a la llista d'exempts de nginx (a `plesk/cc-shared.conf` o a `nginx/templates/api.conf.template`):

```nginx
geo $cc_limit_exempt {
    default        0;
    127.0.0.1/32   1;
    ::1/128        1;
    203.0.113.0/24 1;   # Institut X
}
```

Aquestes IPs s'estalvien els límits de nginx, però el límit per IP de LT (300/min) continua actiu com a protecció.

### CORS

- Allow-list: `chrome-extension://…`, `moz-extension://…`, `https://corrector.damosenelblanco.com` i `https://corrector.cat`. Qualsevol altre origen **no rep cap** `Access-Control-Allow-Origin`.
- LanguageTool corre amb `--allow-origin *` i enviava el seu propi `Access-Control-Allow-Origin: *` a més del nostre: **dues capçaleres ACAO**, que els navegadors rebutgen. Ara nginx les elimina (`proxy_hide_header`) i només en queda una.
- Conseqüència: una web de tercers que cridés la nostra API des del navegador (CORS) ja no rep el `*` de LT. Les crides des de servidor (curl, scripts, LibreOffice...) no es veuen afectades.

### Landing (només mode B)

- HTML, CSS, JS i `extension.zip`: `Cache-Control: no-cache` (el navegador revalida amb ETag i rep un `304` si no ha canviat). Abans `extension.zip` tenia 7 dies de cache i, com que el nom no canvia entre versions, la gent baixava una versió vella després d'una actualització.
- Imatges i fonts: 7 dies.
- `Content-Security-Policy` només a la landing (no a `/v2/`): `default-src 'self'`, script i style `'self' 'unsafe-inline'` (hi ha un `<script>` i un `<style>` inline), `connect-src 'self'` (la demo crida `/v2/check` al mateix domini), `img-src 'self' data:`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`. Si algun dia la landing carrega recursos de tercers, cal afegir-los aquí.
- `Permissions-Policy` mínima (càmera, micròfon, geolocalització, pagament, USB desactivats).
- gzip per a HTML, CSS, JS, JSON i SVG. Brotli no s'activa: només si el nginx de Plesk té el mòdul (`nginx -V 2>&1 | grep -i brotli`).

---

## Fixar la imatge de LanguageTool

`latest` és un tag flotant: un `docker compose pull` canvia de versió de LT sense avisar i baixa ~1 GB. Fixa-la sempre a `.env`:

```bash
# El digest exacte del que corre ara (no descarrega res, no canvia res):
docker image inspect --format '{{index .RepoDigests 0}}' "$(docker inspect --format '{{.Image}}' cc-lt)"
# → erikvl87/languagetool@sha256:...   → posa-ho a LANGUAGETOOL_IMAGE
```

Tags verificats a Docker Hub (22-12-2026):

| Tag                                         | LT  | Digest                                                                    |
|---------------------------------------------|-----|---------------------------------------------------------------------------|
| `erikvl87/languagetool:6.7-dockerupdate-4`  | 6.7 | `sha256:14e05fa8f8f338d79b7b9cfb2d22b1faa0b1440ae880428fb86ffa8fa610bea8` |
| `erikvl87/languagetool:6.8-dockerupdate-1`  | 6.8 | `sha256:4010609d184061db012accb65526349cddc7c15166c150b8b6bf69e465ffd731` (= `latest` aquell dia) |

El valor per defecte del compose és el tag 6.7 (la versió validada en producció). Per pujar de versió: canvia `LANGUAGETOOL_IMAGE`, executa `./scripts/update.sh` (comprova abans l'espai lliure) i després `./scripts/healthz.sh`.

> Les claus `langtool_*` del compose es copien tal qual al `config.properties` de LT, i LT pot negar-se a arrencar amb una clau desconeguda. Si canvies de versió major, comprova els logs (`docker compose logs languagetool`) i que `/v2/languages` respon.

---

## Operacions habituals

```bash
# Veure logs
docker compose logs -f languagetool                             # LT
tail -f /var/www/vhosts/system/${DOMAIN}/logs/proxy_*_log       # nginx (mode B)
docker compose logs -f nginx                                    # nginx (mode A)

# Aturar
docker compose down                                             # mode B
docker compose --profile standalone down                        # mode A

# Actualitzar la imatge LT (respecta LANGUAGETOOL_IMAGE; comprova el disc; esborra només la imatge vella de LT)
./scripts/update.sh

# Re-renderitzar la config nginx (mode B)
./plesk/plesk-deploy.sh --dry-run && ./plesk/plesk-deploy.sh

# Validar les dues configs nginx amb `nginx -t` (cal docker; també ho fa la CI)
./scripts/test-nginx-config.sh

# Re-emetre el certificat manualment (mode A — només si la renovació falla)
docker compose run --rm --entrypoint certbot certbot certonly --webroot -w /var/www/certbot -d ${DOMAIN} -m ${EMAIL_FOR_LE} --force-renewal
docker compose exec nginx nginx -s reload
```

> `update.sh` mai fa `docker image prune` ni `docker system prune`: en un servidor compartit esborraria imatges d'altres projectes.

---

## Dimensionament

| Càrrega                    | RAM mínima | CPU |
|----------------------------|-----------:|----:|
| Personal (un usuari)       |       1 GB |   1 |
| Comunitat petita (~50 us.) |       2 GB |   1 |
| Comunitat mitjana (~500)   |       4 GB |   2 |
| Pública oberta             |     8+ GB  |  4+ |

Els endpoints `/v2/check` són CPU-bound durant 100-500 ms per request (molt menys quan les frases surten de la memòria cau). Per a més concurrència ajusta `LT_MAX_CHECK_THREADS` a `.env`; la memòria cau de 20 000 frases fa servir uns centenars de MB del heap de Java (`JAVA_XMX`).

---

## Resolució de problemes

### `bootstrap.sh` falla emetent el certificat (mode A)

- DNS encara no propagat → espera 5-10 min.
- Port 80 bloquejat → comprova `iptables` / firewall del proveïdor.
- "challenge unauthorized" → un altre servei escolta el port 80. Atura'l i reintenta.

### `plesk-deploy.sh` falla amb "Plesk subdomain not found" (mode B)

L'script intenta crear-lo, però necessita que el **domini pare** ja existeixi com a subscripció a Plesk. Crea'l manualment al panell o per CLI:

```bash
plesk bin domain --create exemple.cat ...
```

### `plesk-deploy.sh` surt amb codi 2, 4, 5 o 6

- **2**: nginx ja fallava abans de començar, o falta `aa-default-fallback.conf`. No s'ha tocat res. Mira `nginx -t`.
- **4 / 5 / 6**: la config nova no ha passat `nginx -t`, el reload ha fallat o nginx no l'ha activada. L'script ha restaurat la còpia anterior i recarregat. Mira `journalctl -u nginx -n 50`.

### L'extensió deixa de corregir mentre escric (429)

- `./scripts/healthz.sh --burst 40 <domini>` ha de dir "cap 429 a les primeres 40 peticions".
- Si molts usuaris comparteixen IP (escola, oficina), vegeu [la llista d'exempts](#una-escola-o-oficina-amb-molta-gent-darrere-duna-ip).
- Si els 429 venen de LT i no de nginx, comprova que `trustXForwardForHeader=true` és al `config.properties` del contenidor: `docker exec cc-lt grep trustXForwardForHeader /LanguageTool/config.properties`.

### El navegador diu "multiple values '*, chrome-extension://…'" o similar (CORS)

Hi ha dues capçaleres `Access-Control-Allow-Origin`. La config de nginx no és la d'aquest repo (falten els `proxy_hide_header`). Torna a desplegar i comprova-ho amb `./scripts/healthz.sh`.

### Els usuaris baixen una versió vella de `extension.zip`

La landing ha de servir el zip amb `Cache-Control: no-cache`: `curl -sI https://<domini>/extension.zip | grep -i cache-control`. Si encara diu `max-age=604800`, la config nginx és antiga.

### El navegador veu "ERR_CERT_AUTHORITY_INVALID"

- Mode A: certbot encara no ha emès. Mira `docker compose logs certbot`.
- Mode B: Plesk ha pogut fer 'self-signed' inicial. Espera un minut i prova de nou; si persisteix, executa `./plesk/plesk-deploy.sh --issue-cert`.

### LT consumeix massa RAM

Baixa `JAVA_XMX` a `2g` (i/o `LT_CACHE_SIZE`) a `.env` i `docker compose up -d languagetool` (o torna a executar `plesk-deploy.sh`).

### LT no arrenca després de canviar la imatge o les variables `langtool_*`

`docker compose logs --tail 100 languagetool`. Si parla d'una clau desconeguda al `config.properties`, aquella versió de LT no la suporta: treu-la del compose o torna a la imatge anterior.

### nginx avisa "conflicting server name" en mode B

Esperable. El nostre server block es carrega abans que el de Plesk; nginx avisa però usa el nostre (correcte). No cal acció.
