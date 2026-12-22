# Notes de la producció actual

> Estat del desplegament real del Corrector Català. Mantingues aquest fitxer al dia després de cada canvi a la VPS.

## API endpoint

**`https://corrector.damosenelblanco.com`**

| Recurs                | URL                                                  |
|-----------------------|------------------------------------------------------|
| Health                | `https://corrector.damosenelblanco.com/healthz`      |
| Llistat de llengües   | `https://corrector.damosenelblanco.com/v2/languages` |
| Comprovació de text   | `POST https://corrector.damosenelblanco.com/v2/check`|
| Landing + descàrrega  | `https://corrector.damosenelblanco.com/` · `/extension.zip` |

## Servidor

| Concepte                | Valor                                                  |
|-------------------------|--------------------------------------------------------|
| Host                    | `37.187.151.83` (corrector.damosenelblanco.com)        |
| OS                      | AlmaLinux 9.7                                          |
| CPU / RAM               | 16-core AMD Ryzen 9700X / 62 GB RAM                    |
| Panel                   | Plesk Obsidian 18.0.77 (multi-tenant amb altres dominis)|
| Docker / Compose        | 29.4.3 / v5.1.3                                        |
| Domini pare a Plesk     | `damosenelblanco.com` (subscripció existent)           |
| Disc                    | ⚠️ ~94 % ple (des. 2026): no descarregar imatges sense mirar `df -h` |

## Layout

```
/opt/corrector/                              # Codi font (sync des de l'extrem dev amb rsync)
├── landing/                                  # Landing estàtica + extension.zip (servida per nginx)
└── server/
    ├── docker-compose.yml                   # Profiles: default = només LT, "standalone" afegeix nginx+certbot
    ├── .env                                  # DOMAIN, EMAIL_FOR_LE, HOST_PORT=8011, JAVA_X*, LANGUAGETOOL_IMAGE (digest)
    ├── plesk/
    │   ├── cc-corrector.conf.template        # server block override per nginx
    │   ├── cc-shared.conf                    # http-context: zones, IPs exemptes, CORS
    │   ├── aa-default-fallback.conf          # còpia de referència del fallback (vegeu Gotcha #1)
    │   ├── plesk-deploy.sh                   # script idempotent i transaccional
    │   └── README.md
    └── scripts/                              # healthz.sh (smoke test), update.sh, bootstrap.sh (standalone)

/etc/nginx/conf.d/
├── aa-default-fallback.conf                  # default_server flag (vegeu "Gotcha #1")
├── cc-corrector.conf                         # log_format cc_noquery + server { } per a corrector.damosenelblanco.com (renderitzat)
└── cc-shared.conf                            # http-context: limit_req_zone cc_check/cc_meta, limit_conn_zone cc_conn, geo/map, map cc_cors_ok

/var/backups/corrector/nginx/<data>/          # còpies que fa plesk-deploy.sh abans de cada canvi

/var/www/vhosts/system/corrector.damosenelblanco.com/   # Plesk vhost (gestiona TLS)
└── conf/
    └── nginx.conf                            # auto-generat per Plesk; el nostre cc-corrector.conf el sobrepuja per SNI
```

## Contenidors

```
NAME    IMAGE                                          PORTS                          BIND
cc-lt   erikvl87/languagetool@sha256:<fixat a .env>    8010 (intern) / 8011 host      127.0.0.1
```

`docker compose up -d` (sense `--profile standalone`) → només `cc-lt` perquè els serveis nginx i certbot tenen `profiles: ["standalone"]`. Fins a la v0.2 la imatge era `:latest` (LT 6.7 descarregada el maig de 2026). A Docker Hub, `latest` ja apunta a LT 6.8: **un `pull` hauria canviat de versió i baixat ~1 GB**. Per això la fixem al digest que ja corre (pas 2 del runbook).

## Gotchas i fixes

### #1 — `default_server` cal explícit en un Plesk multi-tenant (incident 2026-05-07)

**Què va passar:** quan vaig afegir `cc-corrector.conf` a `/etc/nginx/conf.d/`, el meu server block va passar a ser el "primer definit" per a `37.187.151.83:443 ssl`. Cap altre block té el flag `default_server` (Plesk hi confia per ordre de càrrega), així que nginx va començar a fer servir el meu bloc com a catch-all per a tots els hostnames sense match — incloent `server.estic.online` (el hostname de la màquina), trencant l'accés a la pàgina del panell Plesk i a vhosts Apache-only com `21botons.com`.

**Solució:** afegit `/etc/nginx/conf.d/aa-default-fallback.conf` (fitxer al repo a `server/plesk/aa-default-fallback.conf`). És una còpia byte-per-byte de `/etc/nginx/plesk.conf.d/server.conf` amb el flag `default_server` afegit. El nom `aa-` el carrega abans que `cc-corrector.conf`, i el flag fa que nginx l'usi com a default explícit (regla guanya per damunt de l'ordre).

**Verificació post-fix:** `damosenelblanco.com`, `clients.damosenelblanco.com`, `appmuseus.damosenelblanco.com`, `gaudi.damosenelblanco.com`, `afabaix.org`, `annaribas.cat`, `ajudem.cat` retornen 200 igual que abans. `server.estic.online` torna a redirigir al login del panell (303 → `/login.php` → `/login_up.php`). `corrector.damosenelblanco.com/healthz` continua tornant `ok`.

**Risc futur:** si Plesk regenera mai el seu `server.conf` canviant el cert (`scfjcnnp04rhc3gctnlqlz`) o el comportament, cal re-sincronitzar la nostra còpia. `plesk-deploy.sh` ho avisa (sense bloquejar) a cada execució. Comprovar a mà amb:
```bash
diff /etc/nginx/plesk.conf.d/server.conf /etc/nginx/conf.d/aa-default-fallback.conf
```

### #2 — Les correccions s'aturaven: rate-limit massa estricte i límit de LT global (v0.3)

**Què passava:** nginx tenia `rate=30r/m burst=10 nodelay` i tornava `429` després d'unes 11 peticions ràpides. L'extensió revisa després de cada pausa de 700 ms, així que un usuari actiu quedava limitat contínuament i les correccions **s'aturaven sense cap avís**. A més, LT veia totes les peticions venint de la IP del proxy, i el seu `requestLimit=120/60 s` "per IP" era de fet **un únic límit global** per a tots els usuaris.

**Solució:** nginx 120/min + ràfega 60 per a `/v2/check` (60/min + 30 per a la resta de `/v2/`), `limit_conn` 20 per IP, `429` amb `Retry-After: 10` i CORS; LT amb `trustXForwardForHeader=true` (nginx li passa `X-Forwarded-For: $remote_addr`, una sola IP, no falsificable) i `requestLimit=300/60 s` com a xarxa de seguretat. Detall i justificació de cada número a `docs/INSTALL_SERVER.md` (secció "Límits, CORS i memòria cau").

### #3 — Dues capçaleres `Access-Control-Allow-Origin` (v0.3)

**Què passava:** LT corre amb `--allow-origin *` i nginx hi afegia la seva → **dues** capçaleres ACAO a cada resposta, que els navegadors rebutgen per CORS. **Solució:** `proxy_hide_header Access-Control-Allow-Origin` (i la resta de capçaleres CORS de LT). `healthz.sh` comprova que n'hi ha exactament una per a un origen d'extensió i cap per a un origen no permès.

### #4 — `extension.zip` vell després d'una actualització (v0.3)

**Què passava:** la landing servia `.zip|svg|png|css|js` amb `expires 7d`. El zip sempre es diu `extension.zip`, així que durant 7 dies els navegadors servien la versió anterior. **Solució:** HTML, CSS, JS i zip amb `Cache-Control: no-cache` (revalidació amb ETag → `304` barat); imatges i fonts 7 dies.

### #5 — Un `reload` de nginx pot fallar sense donar error

`systemctl reload nginx` només envia el senyal: si el master rebutja la config nova (p. ex. una zona `limit_req_zone` amb el mateix nom però una clau diferent — cosa que `nginx -t` **no** detecta), continua servint l'antiga i al log hi ha un `[emerg]`. Per això les zones de la v0.3 tenen noms nous (`cc_check`, `cc_meta`, `cc_conn`; l'antiga era `cc_lt`) i `plesk-deploy.sh` verifica després del reload que `/healthz` retorna la capçalera `X-Corrector-Config` esperada; si no, restaura la còpia.

## Decisions específiques d'aquesta producció

1. **Plesk gestiona TLS**, no `certbot/certbot` del compose. Plesk renova cada 60-89 dies via la seva extensió oficial. El nostre server block referencia el fitxer de cert que Plesk genera (`/usr/local/psa/var/certificates/<hash>`) — `plesk-deploy.sh` el detecta a cada execució i ja **no** n'emet un de nou cada vegada (només si falta o amb `--issue-cert`).

2. **El server block sobrepuja** el de Plesk. Justificació tècnica detallada a `server/plesk/README.md` i `docs/INSTALL_SERVER.md` (secció B). Resum: Plesk no inclou `vhost_ssl_nginx.conf` automàticament al template, i forçar-lo via DB és fràgil. nginx accepta dos blocks amb el mateix `server_name` i guanya el primer carregat (`cc-corrector.conf` < `zz010_psa_nginx.conf` alfabèticament).

3. **Port localhost 8011** (no 8010). El port 8010 podria col·lidir amb futures eines del servidor; 8011 estava lliure. Configurable via `HOST_PORT` a `.env`. Sempre lligat a `127.0.0.1` (LT confia en `X-Forwarded-For`).

4. **CORS allow-list restrictiva** (no `*`):
   - `chrome-extension://[a-z]{32}` (totes les extensions Chrome legítimes)
   - `moz-extension://[0-9a-f-]{36}` (Firefox)
   - `https://corrector.damosenelblanco.com` (la web real; la demo és del mateix origen i funciona igualment)
   - `https://corrector.cat` (per si en futur tenim web pròpia al domini canònic)

5. **Rate limit (v0.3)**: `/v2/check` 120/min per IP + ràfega 60 `nodelay`; resta de `/v2/` 60/min + 30; 20 peticions simultànies per IP. Mesurat abans (v0.2: 30/min + 10): ~11 peticions passaven i després `429`. Ara 40 peticions seguides han de passar totes.

6. **Imatge de LT fixada al digest** a `.env`. Cap `pull` sense mirar el disc.

7. **Logs sense query string** (`log_format cc_noquery`): coherent amb `docs/PRIVACY.md` (no guardem textos).

## Runbook de desplegament (v0.3)

Des de la màquina local, a l'arrel del repo, amb la branca ja revisada. Cada pas és copiable tal qual.

```bash
VPS=root@37.187.151.83
KEY=~/.ssh/corrector_vps_id
```

**1. Còpia de seguretat del que hi ha ara** (KB, no MB):

```bash
ssh -i $KEY $VPS 'bash -s' <<'EOF'
set -euo pipefail
ts=$(date +%Y%m%d-%H%M%S)
mkdir -p /var/backups/corrector
tar -C /opt/corrector -czf /var/backups/corrector/pre-v0.3-$ts.tgz --exclude=server/logs server landing
cp -p /etc/nginx/conf.d/cc-shared.conf /etc/nginx/conf.d/cc-corrector.conf /var/backups/corrector/
ls -l /var/backups/corrector/
df -h / /var/lib/docker
EOF
```

Apunta el nom `pre-v0.3-<data>.tgz`: és el que fa servir el rollback B.

**2. Fixar la imatge de LT al digest que ja corre** (zero descàrrega):

```bash
ssh -i $KEY $VPS 'bash -s' <<'EOF'
set -euo pipefail
cd /opt/corrector/server
img=$(docker image inspect --format '{{index .RepoDigests 0}}' "$(docker inspect --format '{{.Image}}' cc-lt)")
[[ $img == *@sha256:* ]] || { echo "No he obtingut el digest: '$img'"; exit 1; }
cp -p .env ".env.bak-$(date +%Y%m%d-%H%M%S)"
if grep -q '^LANGUAGETOOL_IMAGE=' .env; then
  sed -i "s|^LANGUAGETOOL_IMAGE=.*|LANGUAGETOOL_IMAGE=$img|" .env
else
  echo "LANGUAGETOOL_IMAGE=$img" >> .env
fi
grep -E '^(DOMAIN|HOST_BIND|HOST_PORT|LANGUAGETOOL_IMAGE)=' .env
EOF
```

Ha de mostrar `HOST_BIND=127.0.0.1` (o cap línia: és el valor per defecte), `HOST_PORT=8011` i `LANGUAGETOOL_IMAGE=erikvl87/languagetool@sha256:...`.

**3. Sincronitzar els fitxers** (mai `.env`, logs, certificats ni la config renderitzada; sense `--delete`):

```bash
rsync -av -e "ssh -i $KEY" \
  --exclude '/.env' --exclude '/.env.bak-*' --exclude '/logs/' \
  --exclude '/certbot/conf/' --exclude '/nginx/conf.d/*.conf' \
  server/ $VPS:/opt/corrector/server/
rsync -av -e "ssh -i $KEY" landing/ $VPS:/opt/corrector/landing/
```

(La landing només si els canvis de `landing/` també estan llestos per publicar.)

**4. Revisió en sec** (no canvia res; mostra el diff de nginx i si caldria descarregar alguna imatge):

```bash
ssh -i $KEY $VPS 'cd /opt/corrector/server && ./plesk/plesk-deploy.sh --dry-run'
```

Esperat: diff amb les zones noves (`cc_check`, `cc_meta`, `cc_conn`), els `proxy_hide_header`, `@cc_429`, la CSP; "Imatge de LT: … (local, no es descarregarà res)". **Cap avís de "NO és local"**.

**5. Desplegament:**

```bash
ssh -i $KEY $VPS 'cd /opt/corrector/server && ./plesk/plesk-deploy.sh'
```

Què passarà: còpia a `/var/backups/corrector/nginx/<data>/` (apunta la ruta que imprimeix), `nginx -t`, `reload`, verificació de `X-Corrector-Config`; després **es recrea `cc-lt`** (canvien les variables `langtool_*` i el logging) i durant ~1-2 minuts, mentre LT arrenca i fa el prewarm, `/v2/check` respon `503` amb `Retry-After: 30` (l'extensió mostra error i es recupera sola). Acaba amb el smoke test (`healthz.sh`): tot ✓.

**6. Verificació des de fora** (màquina local):

```bash
D=https://corrector.damosenelblanco.com
O='chrome-extension://abcdefghijklmnopabcdefghijklmnop'

./server/scripts/healthz.sh corrector.damosenelblanco.com           # tot ✓, "OK"

# Exactament 1 Access-Control-Allow-Origin per a un origen d'extensió → 1
curl -s -D - -o /dev/null -H "Origin: $O" -X POST "$D/v2/check" \
  --data-urlencode 'text=Bon dia' --data-urlencode 'language=ca-ES' | grep -ci '^access-control-allow-origin:'

# Cap ACAO per a un origen no permès → 0
curl -s -D - -o /dev/null -H 'Origin: https://example.invalid' -X POST "$D/v2/check" \
  --data-urlencode 'text=Bon dia' --data-urlencode 'language=ca-ES' | grep -ci '^access-control-allow-origin:'

# Ràfega: 40 peticions seguides, cap 429 → "40 200"
for i in $(seq 1 40); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "$D/v2/check" \
    --data-urlencode 'text=Això és una prova.' --data-urlencode 'language=ca-ES'
done | sort | uniq -c
# (equivalent: ./server/scripts/healthz.sh --burst 40 corrector.damosenelblanco.com)

# Cache de la landing i del zip → no-cache; CSP present
curl -sI "$D/extension.zip" | grep -i '^cache-control'
curl -sI "$D/" | grep -iE '^(cache-control|content-security-policy)'

# LT fa servir la IP real i la memòria cau
ssh -i $KEY $VPS "docker exec cc-lt grep -E '^(trustXForwardForHeader|cacheSize|requestLimit)=' /LanguageTool/config.properties"
```

Comprova també, al navegador, la landing (sense errors CSP a la consola, la demo corregeix) i una pàgina qualsevol amb l'extensió instal·lada (v0.1/v0.2 i la nova).

Comprova que els altres vhosts del servidor continuen bé (com a l'incident #1):

```bash
for h in damosenelblanco.com clients.damosenelblanco.com afabaix.org annaribas.cat ajudem.cat; do
  printf '%s ' "$h"; curl -s -o /dev/null -w '%{http_code}\n' "https://$h/"
done
```

### Rollback

**A. Només nginx** (la config d'abans; usa la ruta que ha imprès el pas 5):

```bash
ssh -i $KEY $VPS 'bash -s' <<'EOF'
set -euo pipefail
B=/var/backups/corrector/nginx/<data-del-pas-5>
for f in cc-shared.conf cc-corrector.conf; do cp -p "$B/$f" /etc/nginx/conf.d/$f; done
nginx -t && systemctl reload nginx
curl -s -o /dev/null -w '%{http_code}\n' https://corrector.damosenelblanco.com/healthz
EOF
```

(Restaura sempre **els dos** fitxers junts: la config antiga fa servir la zona `cc_lt`, que només defineix el `cc-shared.conf` antic.)

**B. LT i fitxers del servidor** (compose i `.env` d'abans; la imatge `:latest` antiga continua al disc, no es descarrega res):

```bash
ssh -i $KEY $VPS 'bash -s' <<'EOF'
set -euo pipefail
T=/var/backups/corrector/pre-v0.3-<data-del-pas-1>.tgz
cd /opt/corrector
mv server "server.failed-$(date +%Y%m%d-%H%M%S)"
tar -xzf "$T" server
cd server && docker compose up -d languagetool
EOF
```

Després, si cal, el rollback A. Quan tot torni a anar bé, esborra `server.failed-*`. Per recuperar també la landing anterior: `tar -C /opt/corrector -xzf "$T" landing`.

## Smoke test post-deploy

```bash
./server/scripts/healthz.sh corrector.damosenelblanco.com
# Al mateix servidor (sense passar pel DNS):
HEALTHZ_RESOLVE_IP=37.187.151.83 ./scripts/healthz.sh corrector.damosenelblanco.com
```

Resultat esperat: `OK`. Comprova `/healthz`, les tres variants a `/v2/languages`, que `/v2/check` amb "Aixo es una prova de la gramatica catalana." dona ≥ 1 match, una sola capçalera ACAO, preflight `204`, cap ACAO per a orígens no permesos, `Cache-Control: no-store` a l'API, CSP i `no-cache` a la landing i al zip.

## Manteniment

| Tasca                          | Cadència      | Comanda                                      |
|--------------------------------|---------------|----------------------------------------------|
| Actualitzar imatge LT          | Quan calgui   | Canvia `LANGUAGETOOL_IMAGE` a `.env` → `./scripts/update.sh` (comprova el disc, esborra només la imatge vella de LT) |
| Renovar TLS                    | Auto (Plesk)  | (cap acció manual)                            |
| Re-render nginx config         | Si edites .env o les plantilles | `./plesk/plesk-deploy.sh --dry-run && ./plesk/plesk-deploy.sh` |
| Re-deploy complet              | Si fa falta   | Idem (idempotent)                             |
| Netejar còpies velles          | Trimestral    | `ls /var/backups/corrector/` (fitxers de KB)  |

**Després de la propera renovació del certificat** comprova que Plesk no n'ha canviat la ruta:

```bash
grep -m1 ssl_certificate /var/www/vhosts/system/corrector.damosenelblanco.com/conf/nginx.conf
grep -m1 ssl_certificate /etc/nginx/conf.d/cc-corrector.conf
```

Si difereixen, `./plesk/plesk-deploy.sh --skip-lt`. Si passa a cada renovació, val la pena un cron diari (només recarrega si la config renderitzada canvia):

```bash
# /etc/cron.d/corrector-nginx   (cron només té /usr/bin:/bin al PATH; nginx i plesk són a /usr/sbin)
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 4 * * * root /opt/corrector/server/plesk/plesk-deploy.sh --skip-lt --no-smoke 2>&1 | logger -t corrector-deploy
```

## Mètriques d'observabilitat (per fer)

- [ ] Configurar UptimeKuma per monitorar `/healthz`
- [ ] Exportar mètriques de LT (Java JMX a Prometheus, opcional)
- [ ] Alertes per 5xx o latència > 2s
- [ ] Comptar 429 al log (`awk '$9 == 429' proxy_access_ssl_log | wc -l`) per ajustar els límits amb dades reals

## SSH

Accés a la VPS: clau ed25519 a `~/.ssh/corrector_vps_id` (instal·lada amb `ssh-copy-id` a `/root/.ssh/authorized_keys`). Test:

```bash
ssh -i ~/.ssh/corrector_vps_id root@37.187.151.83 'docker compose -f /opt/corrector/server/docker-compose.yml ps'
```

> ⚠️ La contrasenya de root va arribar per xat amb el prompt original. Recomanable:
> 1. Desactivar `PasswordAuthentication` a `/etc/ssh/sshd_config` (deixar només autenticació per clau)
> 2. Rotar la contrasenya de root quan es pugui
