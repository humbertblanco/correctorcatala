# Plesk deployment kit

Aquest directori conté els artefactes específics per desplegar el Corrector Català darrere d'un Plesk Obsidian existent — la situació real de la nostra producció a `corrector.damosenelblanco.com`.

## Quan fer servir aquest mode

| Situació                                            | Mode recomanat                          |
|-----------------------------------------------------|-----------------------------------------|
| VPS net, només per al corrector                     | `scripts/bootstrap.sh` (standalone)     |
| VPS Plesk amb altres dominis                        | **Aquest kit** (`plesk-deploy.sh`)      |
| Detecció de tunel Cloudflare / Traefik / k8s         | Variant equivalent (proxy a `127.0.0.1:${HOST_PORT}`) |

## Per què no usem "Additional nginx directives" del panel

Plesk Obsidian té un camp "Apache & nginx Settings → Additional nginx directives" que escriu a `/var/www/vhosts/system/<domain>/conf/vhost_ssl_nginx.conf`. **Però el template per defecte no inclou aquest fitxer**: l'inclou només si la base de dades de Plesk té un registre que ho indica, registre que es crea automàticament quan es desa des del panell. Forçar aquest registre per CLI és fràgil (taules sense ID estables, sense una flag pública).

Solució: **bypass clean**. Escrivim un server block propi a `/etc/nginx/conf.d/cc-corrector.conf`. Aquest fitxer es carrega abans que el de Plesk (alfabèticament `cc-...` < `zz010_psa_nginx.conf`), guanya per SNI i nginx només avisa amb un `[warn] conflicting server name` (inofensiu).

Plesk continua gestionant l'emissió i renovació del certificat — només "redirigim" el trànsit del subdomini cap al nostre LanguageTool local.

## Fitxers

| Fitxer                              | Què fa                                                                  |
|-------------------------------------|-------------------------------------------------------------------------|
| `cc-shared.conf`                    | Context `http`: zones de rate-limit (`cc_check`, `cc_meta`, `cc_conn`), llista d'IPs exemptes, allow-list CORS. Va a `/etc/nginx/conf.d/`. |
| `cc-corrector.conf.template`        | `log_format cc_noquery` (log sense query string; ha d'anar aquí perquè `cc-corrector` es carrega abans que `cc-shared`) + server blocks (API `/v2/`, `/healthz`, landing estàtica). Renderitzat amb `envsubst` per `plesk-deploy.sh`. |
| `aa-default-fallback.conf`          | Còpia del `server.conf` de Plesk amb `default_server` explícit (vegeu `docs/DEPLOYMENT_NOTES.md`, Gotcha #1). Específic d'aquest servidor (IPs i certificat): no l'instal·la l'script, només comprova que hi sigui. |
| `plesk-deploy.sh`                   | Desplegament idempotent i transaccional (vegeu a sota).                 |
| `README.md`                         | Aquest document.                                                        |

## Ús

```bash
cd /opt/corrector/server
cp .env.example .env
$EDITOR .env                       # DOMAIN, EMAIL_FOR_LE, HOST_PORT=8011, LANGUAGETOOL_IMAGE fixada
./plesk/plesk-deploy.sh --dry-run  # mostra el diff de la config i què faria; no canvia res
./plesk/plesk-deploy.sh            # desplega
```

Què fa `plesk-deploy.sh`, pensat per a un nginx compartit amb 100+ vhosts:

1. **No toca res si nginx ja està trencat** (`nginx -t` previ) o si falta `aa-default-fallback.conf`.
2. Crea el subdomini i emet el certificat **només si falten** (o amb `--issue-cert`). Abans emetia un certificat a cada execució (límits de Let's Encrypt).
3. Comprova que la imatge de LT ja és local; si caldria descarregar-la, s'atura abans de tocar nginx (tret de `--allow-pull`).
4. Renderitza `cc-shared.conf` + `cc-corrector.conf`. Si són idèntics als instal·lats, no recarrega res.
5. Còpia de seguretat a `/var/backups/corrector/nginx/<data>/`, instal·lació, `nginx -t`, **`systemctl reload nginx` (mai restart)** i verificació que la config nova és la que serveix nginx (capçalera `X-Corrector-Config` de `/healthz`: un reload rebutjat no dona error). Si alguna cosa falla, restaura la còpia i surt amb codi ≠ 0.
6. `docker compose up -d languagetool` (només recrea el contenidor si la imatge o l'entorn han canviat) i espera que `127.0.0.1:${HOST_PORT}/v2/languages` contingui `ca-ES`.
7. Smoke test complet amb `scripts/healthz.sh` (CORS, una sola capçalera ACAO, matches, landing).

Opcions: `--dry-run`, `--issue-cert`, `--skip-lt`, `--allow-pull`, `--no-smoke`. Codis de sortida documentats a la capçalera de l'script.

## Renovació TLS

Plesk renova automàticament el certificat (els seus cron's d'extensió `letsencrypt`). El nostre server block apunta al fitxer que Plesk manté. Si en una renovació Plesk canviés la **ruta** del fitxer, n'hi ha prou amb tornar a executar `./plesk/plesk-deploy.sh --skip-lt` (detecta la ruta nova). Vegeu `docs/DEPLOYMENT_NOTES.md` per a un cron opcional que ho fa sol.

## Desfer (cleanup)

```bash
rm /etc/nginx/conf.d/cc-corrector.conf /etc/nginx/conf.d/cc-shared.conf
nginx -t && systemctl reload nginx
docker compose down
plesk bin subdomain --remove corrector -domain damosenelblanco.com   # opcional
```

Per tornar a la versió anterior en lloc d'esborrar-ho tot, vegeu "Rollback" a `docs/DEPLOYMENT_NOTES.md`.
