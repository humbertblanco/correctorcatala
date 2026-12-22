# Arquitectura

## Visió general

```
┌──────────────────────────────────────────────┐        ┌───────────────────────────────┐
│ Pestanya (i cada iframe)                      │        │ VPS                            │
│                                              │        │                               │
│  ┌──────────────────┐ missatge ┌───────────┐ │ HTTPS  │ ┌─────────┐ HTTP ┌──────────┐ │
│  │ content.ts       │─────────▶│ background│─────────▶ │  nginx  │─────▶│ LT 6.7   │ │
│  │ - focus → adapter│  matches │ (SW)      │ │        │ │ TLS     │ XFF  │ fastText │ │
│  │ - idioma         │◀─────────│ - cau/par.│◀───────── │ │ límits  │      │ cau frase│ │
│  │ - desplaçament   │          │ - 429/retry││        │ └─────────┘      └──────────┘ │
│  │ - targeta        │          │ - filtres │ │        │                               │
│  └──────────────────┘          └───────────┘ │        │                               │
└──────────────────────────────────────────────┘        └───────────────────────────────┘
```

## Cicle de comprovació

1. **Focus.** `content.ts` escolta `focusin` (amb `composedPath()[0]`, per veure editors dins de *shadow roots*). `lib/editors/index.ts` → `resolveEditable()` decideix si el camp és elegible i retorna l'element on cal enganxar l'adaptador (el *host* d'edició més extern en el cas de `contenteditable`). Els camps sensibles i els editors de codi es descarten aquí.
2. **Adaptador.** `createAdapter()` crea un `TextareaAdapter` (mirall) o un `ContentEditableAdapter` (CSS Custom Highlight API). Tots dos implementen `EditorAdapter` (`lib/editors/types.ts`): exposen el text, dibuixen els *matches* que reben i informen dels clics. No fan cap petició.
3. **Escriptura.** Cada canvi de text arriba a `content.ts`, que **desplaça els subratllats existents** al nou text (`shiftMatches`, `lib/matches.ts`) perquè segueixin les paraules mentre s'escriu, i programa una comprovació (550 ms; 250 ms si l'últim caràcter acaba una paraula).
4. **Idioma.** `lib/language.ts` → `decideLanguage()` combina la configuració i el detector local (`lib/dialect-detect.ts`): català (central / valencià / balear), castellà o una altra llengua (anglès, francès, italià, portuguès, alemany). Els textos llargs i poc clars s'envien com a `language=auto` i decideix el fastText del servidor.
5. **Fons.** El *service worker* (`entrypoints/background.ts` + `lib/check-service.ts`):
   - parteix el text en línies (`lib/checker.ts`) i en busca cadascuna a la **cau per paràgraf** (LRU de 1.500 entrades);
   - empaqueta les línies que falten en lots separats per una línia en blanc (LanguageTool les tracta com a paràgrafs independents) i fa com a molt 2 peticions alhora;
   - **fusiona** peticions idèntiques en curs;
   - si el servidor respon **429**, entra en pausa global el temps que diu `Retry-After` (o *backoff* exponencial) i ho comunica a la pestanya, que reintenta sola;
   - aplica el diccionari personal i les regles desactivades.
6. **Resposta.** `content.ts` descarta respostes superades, desfà solapaments (`deoverlap`), aplica els «ignora aquí» (clau = regla + text, no posició) i, si el text ha canviat mentre esperava, hi desplaça els *matches* abans de pintar-los.

## Decisions clau

### Les crides HTTPS les fa el *service worker*
Els *content scripts* viuen dins l'origen de la pàgina; webs amb CSP estricta bloquejarien el `fetch`. El *service worker* té permís explícit per al servidor per defecte (`host_permissions`) i en demana un d'opcional si configures un servidor propi.

### Subratllats sense tocar el DOM de l'usuari
- **`contenteditable`**: CSS Custom Highlight API. Un registre compartit per marc amb tres `Highlight` (ortografia, gramàtica, estil) que reuneix els rangs de tots els adaptadors vius. L'estil `::highlight()` s'injecta al document i a cada *shadow root* que conté un editor.
- **`<textarea>` / `<input>`**: un mirall `position: fixed` al `body` (mai embolcallant el camp: trencava el cercador de Google), amb `box-sizing: border-box`, compensació de barra de desplaçament, centrat vertical per a `<input>` i retall (`clip-path`) segons els contenidors amb desplaçament. El mirall no rep clics: el clic arriba al camp (el cursor es col·loca bé) i es comprova contra els rectangles dels subratllats.

### Text pla amb salts de línia virtuals
Els editors rics posen cada línia en un bloc (`<div>`, `<p>`, `<li>`…). L'aplanament (`lib/editors/flatten.ts`) insereix un `\n` virtual entre blocs i per cada `<br>`, de manera que «Hola» i «com estàs» en dues línies no arriben a LanguageTool com «Holacom estàs». El mapa d'*offsets* ignora aquests caràcters virtuals.

### Substitucions pel canal d'edició del navegador
Aplicar un suggeriment selecciona el rang exacte i fa `document.execCommand('insertText')`. Així React, Lexical, ProseMirror, Slate, Draft.js, Gmail o WhatsApp s'assabenten del canvi i **Ctrl+Z funciona**. Si el navegador ho rebutja, es fa una substitució directa amb un esdeveniment `input`.

### Comprovació incremental per paràgrafs
Escriure al final d'un text de 20 paràgrafs només envia el paràgraf editat. Menys càrrega al servidor, respostes més ràpides i menys risc de topar amb el límit de peticions.

### Detector d'idioma local
Marcadors ponderats, tots amb límits de paraula Unicode (`(?<![\p{L}])…(?![\p{L}])`): el `\b` de JavaScript és ASCII i no reconeix paraules com «és», «però» o «està». El balear no compta el pronom reflexiu «es»/«s'» (que el català central fa servir constantment), sinó l'article salat davant de noms.

### Llicència
Tot el repositori és **AGPLv3**. L'extensió no enllaça LanguageTool (LGPL 2.1): només en crida l'API HTTP.

## Mòduls

| Mòdul | Responsabilitat |
|---|---|
| `entrypoints/content.ts` | Orquestrador per marc: focus, adaptadors, desplaçament, comprovació, reintents, targeta |
| `entrypoints/background.ts` | Router de missatges, menú contextual, configuració en calent |
| `entrypoints/popup/`, `entrypoints/options/` | Interfície de configuració |
| `lib/check-service.ts` | Cau per paràgraf, lots, fusió de peticions, pausa per 429 |
| `lib/checker.ts` | Partir en línies, empaquetar, redistribuir *offsets*, filtres |
| `lib/api.ts` | `POST /v2/check`, `GET /v2/languages`, temps d'espera, `Retry-After` |
| `lib/language.ts`, `lib/dialect-detect.ts` | Decisió d'idioma i variant |
| `lib/matches.ts` | Gravetat, colors, solapaments, desplaçament de *matches* |
| `lib/editors/` | `resolveEditable`, adaptadors i aplanament de text |
| `components/` | Targeta de suggeriments, indicador d'estat, avisos (Shadow DOM) |

## Backend

| Servei | Imatge | Funció |
|---|---|---|
| languagetool | `erikvl87/languagetool` | LanguageTool 6.7 amb fastText, cau de frases, `trustXForwardForHeader` |
| nginx | Plesk (producció) o `nginx:1.27-alpine` (autònom) | TLS, CORS, límits per IP, `Retry-After`, capçaleres de seguretat |

Detalls i *runbook* a [`INSTALL_SERVER.md`](INSTALL_SERVER.md) i [`DEPLOYMENT_NOTES.md`](DEPLOYMENT_NOTES.md).

## Proves

- `pnpm test` — unitàries (Vitest; `happy-dom` per a l'aplanament i els adaptadors).
- `pnpm -F corrector-catala-extension e2e` — Playwright carrega l'extensió compilada contra un servidor LanguageTool simulat i una pàgina amb tots els tipus d'editor.
