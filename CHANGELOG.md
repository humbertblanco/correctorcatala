# Changelog

Tots els canvis notables al **Corrector Català** es documenten en aquest fitxer.

El format segueix [Keep a Changelog](https://keepachangelog.com/ca/1.1.0/) i el projecte fa servir [Versionat semàntic](https://semver.org/lang/ca/).

## [Unreleased]

(canvis encara no llançats)

## [0.3.0] – 2026-12-22

Revisió integral: fiabilitat, precisió dels subratllats, rendiment i servidor.

### Fixed
- **Les correccions s'aturaven en silenci.** El servidor limitava a 30 peticions/minut per IP (ràfega de 10) i l'extensió ignorava els 429. Ara el servidor admet un ús real, retorna `Retry-After`, i l'extensió fa una pausa i **reintenta sola**.
- **Límit compartit per tots els usuaris.** LanguageTool veia totes les peticions amb la IP del proxy, de manera que el seu límit era global. Activat `trustXForwardForHeader` (amb `X-Forwarded-For` net des de nginx).
- **Línies enganxades als editors rics** (Gmail, WhatsApp Web, Outlook, Slack…): `<div>Hola</div><div>com estàs</div>` s'enviava com «Holacom estàs» i generava errors falsos. Ara cada bloc i cada `<br>` és un salt de línia.
- **Subratllats desalineats en `<textarea>`/`<input>`**: el mirall no forçava `border-box`, no compensava la barra de desplaçament ni centrava el text dels `<input>`; els *matches* solapats duplicaven text i desplaçaven tota la resta.
- **Targeta equivocada**: l'índex del subratllat no corresponia al *match* mostrat.
- **Clic sobre una paraula subratllada** obria la targeta però no hi posava el cursor ni deixava seleccionar.
- **Subratllats que desapareixien** en tenir dos editors `contenteditable` (un sol `Highlight` global sobreescrit).
- **Substitucions que trencaven editors** (Lexical, ProseMirror, Slate, Draft.js): ara passen per `execCommand('insertText')` i **Ctrl+Z funciona**.
- **Català classificat com a francès** en frases amb «que», «les», «et», «qui», «tu»… (paraules compartides): ara només compten paraules exclusives de cada llengua, amb un corpus de proves.
- **Detector de variant**: el `\b` de JavaScript no reconeix paraules accentuades («és», «però», «perquè», «està»…), que no comptaven mai; el català central amb molts «es diu / es fa» es classificava com a balear.
- Tornar a activar l'extensió o un web ja no requereix recarregar la pàgina; canviar variant, diccionari o regles es reflecteix a l'instant.
- «Ignora aquí» ja no torna a aparèixer després d'editar més amunt (clau per regla + text, no per posició).
- Un camp que un xat posa en només lectura mentre envia i torna a activar sense focus ja no queda sense corregir: l'extensió s'hi torna a enganxar en escriure.
- El popup tallava l'avís «No disponible en aquesta pàgina» i deia «1 peticions».
- Capçaleres CORS duplicades (`*` de LanguageTool + la de nginx).
- `extension.zip` es podia servir des de la memòria cau durant 7 dies després d'una actualització.

### Added
- **Colors per tipus d'error**: vermell (ortografia), ambre (gramàtica), blau (estil i tipografia).
- **Els subratllats segueixen el text mentre escrius**, abans que arribi la resposta del servidor.
- **Comprovació incremental per paràgrafs** amb memòria cau: només s'envien les línies que canvien; peticions idèntiques es fusionen.
- **Detecció d'idioma ampliada**: català (central, valencià, balear), castellà i anglès/francès/italià/portuguès/alemany; els textos llargs dubtosos els decideix el fastText del servidor. Opció per no corregir altres llengües.
- **Mode exigent** (`level=picky`).
- **Desactiva la regla** des de la targeta, i llista de regles desactivades a la configuració.
- Enllaç **Més informació** a l'explicació de la regla.
- Funciona dins d'**iframes** (TinyMCE, CKEditor 4, WordPress clàssic, Moodle) i en editors amb **shadow DOM**.
- **Menú contextual** «Comprova la selecció al corrector web».
- Popup amb estat de la connexió, versió i botó per **tornar a activar** un web desactivat.
- Proves: unitàries (paràgrafs, servei de comprovació, idioma, desplaçament de *matches*, aplanament) i E2E amb Playwright.

### Changed
- **Privadesa**: no es llegeixen mai camps de correu, URL, telèfon, números, contrasenyes, codis d'un sol ús, dades de pagament, ni camps amb `spellcheck="false"` / `data-gramm="false"`, ni editors de codi.
- Un camp que ha estat de contrasenya no es llegeix mai, encara que el botó «mostra la contrasenya» el converteixi en text; els camps es tornen a validar abans de cada comprovació.
- Desactivar un web també desactiva els iframes d'altres dominis que conté.
- Peticions amb temps d'espera (25 s, per sobre del límit del servidor), sense cookies ni *referrer*. Si el servidor respon 503 amb `Retry-After`, totes les pestanyes esperen el temps indicat.
- Els marcs sense cap editor no llegeixen la configuració ni observen el DOM (cost gairebé nul en iframes de publicitat).
- Notion ja no es considera incompatible (els seus blocs són `contenteditable`).
- Requereix Chrome/Edge/Brave 116 o posterior.
- Eliminat l'enllaç de donatius (el compte no existia).

## [0.2.0] – 2026-05-08

### Added
- **Mode fosc** automàtic via `prefers-color-scheme: dark` a la landing (CA + ES), al popup, a la pàgina d'opcions, al popup de suggeriments i al toast.
- **Indicador "comprovant"** (StatusIndicator): petit pip vermell que pulsa al cantó superior dret de l'editor mentre s'està fent una crida al servidor.
- **Toast d'error de xarxa**: si el servidor del corrector no respon, l'usuari ho sap (rate-limited a 30 s perquè no spam).
- **Pàgina de privadesa hostatjada al web** (CA + ES) a `/privacy.html` i `/privacy.es.html`. Substitueix l'enllaç a GitHub des de la landing i serveix d'URL estable per al Chrome Web Store.
- **Imatge Open Graph + Twitter Card** (1200×630) per a previews quan es comparteix la URL.
- **Tests automatitzats** del detector de variant (Vitest, 23 casos cobrint ca-ES / ca-ES-valencia / ca-ES-balear / es i edge cases).
- **CHANGELOG.md** (aquest fitxer).
- **README ampliat** amb captures de la landing en clar i fosc, agraïments a Damos en el Blanco i estat del projecte.

### Changed
- Detector de variant **reforçat per a castellà**: afegits marcadors `-ción`, `-mente`, formes verbals comunes (`sido`, `hecho`, `será`, `sería`...), substantius freqüents (`cliente`, `pedido`, `prueba`, `errores`...), i baixat el llindar `ES_FLOOR` de 4 a 3 perquè text castellà sense `ñ` ni pronoms personals encara es detecti.
- Crèdit a Damos en el Blanco al footer ampliat: "agència creativa i tecnològica a Barcelona".

### Fixed
- **Bug crític**: l'extensió no permetia escriure al cercador de Google ni a altres camps amb layouts flex/grid estrictes. Causa: `TextareaAdapter` envoltava l'input amb un `<div>` (`wrapper.appendChild(el)`) durant el `focusin`; això blurr-ejava l'element mid-event i rompia el layout. **Fix**: el mirror viu ara a `document.body` amb `position: fixed`, sense embolicar l'input. Re-alineat al rect del textarea via window scroll/resize listeners (rAF-coalesced).
- **Cache de `flattenText()`** dins ContentEditableAdapter: abans es feia 3× per click; ara 1× per render-window, invalidat al següent `scheduleRender()`.
- **Debounce a TextareaAdapter**: el render del mirror estava sense debounce; ara 80 ms igual que ContentEditableAdapter.
- **Scroll listener a TextareaAdapter** ara coalesced via `requestAnimationFrame`.
- **AbortController per al outsideClickListener** del SuggestionCard, garantint cleanup en navigation SPA.

## [0.1.0] – 2026-05-07

Versió inicial del projecte.

### Added
- **Backend**: `erikvl87/languagetool` Docker autohostat a `corrector.damosenelblanco.com` (LT bound a `127.0.0.1:8011` darrere de nginx de Plesk amb override + Let's Encrypt).
- **Extensió Chrome MV3** amb WXT 0.20 + TypeScript:
  - Adapter de `<textarea>`/`<input>` via mirror-overlay.
  - Adapter de `[contenteditable]` via CSS Custom Highlight API.
  - Suggestion popup en Shadow DOM.
  - Lazy-attach via `focusin` per minimitzar observers actius.
  - Detecció heurística de variant: ca-ES / ca-ES-valencia / ca-ES-balear / es.
  - UI 100 % en català (`_locales/ca/messages.json`).
  - Diccionari personal + llista de dominis desactivats (sincronitzats via `chrome.storage.sync`).
  - Toast informatiu a Google Docs / Notion explicant la limitació del canvas-rendered.
  - Botó "Obre text al corrector web" al popup que envia la selecció de la pestanya activa al demo de la landing.
  - Icones reals (rounded rectangle + "C" + ratlla ondulada) en 5 mides.
- **Landing pública** a `corrector.damosenelblanco.com` (CA + ES) amb demo en viu connectant-se a `/v2/check` i descàrrega del ZIP.
- **Documentació**: install (usuari + administrador), arquitectura, política de privadesa, notes de desplegament, contribuir.
- **GitHub Actions workflows** (CI per a typecheck + multi-browser build, release per a tag → ZIP). _Pendents de pujar quan el token tingui scope `workflow`._
- **Llicència AGPLv3**.

### Fixed
- `default_server` de nginx en entorn Plesk multi-tenant: el bloc del corrector deixava de ser default explícit, que passava a apropiar-se de `server.estic.online`. Solucionat amb `aa-default-fallback.conf` que replica el catch-all de Plesk amb el flag `default_server`.
- `_locales/` no s'incloïa al build de WXT (movent-lo a `extension/public/`).
- Avís "extensió alenteix el navegador" en SPAs com Drive/Twitter: throttling del MutationObserver global + skip dels nostres propis nodes (`data-cc`).

[Unreleased]: https://github.com/humbertblanco/correctorcatala/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/humbertblanco/correctorcatala/releases/tag/v0.3.0
[0.2.0]: https://github.com/humbertblanco/correctorcatala/commit/7a6d544
[0.1.0]: https://github.com/humbertblanco/correctorcatala/commit/0f83811
