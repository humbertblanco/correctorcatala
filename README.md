# Corrector Català

> Correcció ortogràfica i gramatical en català (i castellà), gratuïta i lliure, al teu navegador. Substitueix l'extensió de LanguageTool que va passar a Premium el gener del 2025.

<p align="center">
  <a href="https://corrector.damosenelblanco.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/landing-dark.png">
      <img src="docs/screenshots/landing.png" alt="Corrector Català — captura de la pàgina d'inici" width="820">
    </picture>
  </a>
</p>

<p align="center">
  <strong><a href="https://corrector.damosenelblanco.com/">Prova-ho al web</a></strong> ·
  <a href="https://corrector.damosenelblanco.com/extension.zip">Descarrega l'extensió</a> ·
  <a href="https://corrector.damosenelblanco.com/privacy.html">Privadesa</a>
</p>

---

## Què fa

- Subratlla errors mentre escrius a `<textarea>`, camps de text i editors rics (Gmail, Outlook, WhatsApp Web, Slack, Notion, Reddit, LinkedIn…), també dins d'**iframes** (TinyMCE, CKEditor, WordPress, Moodle) i de **shadow DOM**.
- **Colors per tipus d'error**: vermell (ortografia), ambre (gramàtica), blau (estil). Els subratllats **segueixen el text** mentre escrius.
- Clica un error per aplicar un suggeriment (**Ctrl+Z** el desfà), afegir la paraula al diccionari, ignorar-lo aquí o **desactivar la regla**.
- **Detecta la llengua i la variant**: català central, valencià, balear, castellà, i també anglès, francès, italià, portuguès i alemany (opcional). Es pot fixar la variant.
- **Ràpid i lleuger**: només torna a enviar els paràgrafs que canvien; si el servidor va carregat, espera i reintenta sol.
- **Privat per disseny**: sense analítiques, cookies ni rastrejadors. Mai llegeix contrasenyes, correus, telèfons, codis ni dades de pagament. El text només va al servidor que triïs.
- **Mode exigent**, **diccionari personal**, **regles i webs desactivats**, sincronitzats entre dispositius. Mode fosc automàtic.
- Codi obert AGPLv3.

## Com funciona

L'extensió captura el text, l'envia per HTTPS al servidor de [LanguageTool](https://languagetool.org) (autohostat per Damos en el Blanco a `corrector.damosenelblanco.com`), i renderitza els subratllats amb el [CSS Custom Highlight API](https://developer.mozilla.org/en-US/docs/Web/API/CSS_Custom_Highlight_API) (per a `[contenteditable]`) o amb un mirror posicionat (per a `<textarea>`/`<input>`).

```
┌─────────────────┐         ┌──────────────────┐         ┌──────────────┐
│ Content script  │ message │ Service worker   │  HTTPS  │ corrector.   │
│ (per marc)      │────────▶│ (background)     │────────▶│ damosenel    │
│ - editors       │  Match[]│ - cau/paràgraf   │  JSON   │ blanco.com   │
│ - subratllats   │◀────────│ - 429 i reintent │◀────────│ (LT 6.7)     │
└─────────────────┘         └──────────────────┘         └──────────────┘
```

Detalls tècnics complets a [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Instal·lació

| Per a què? | Vegeu |
|---|---|
| Usuaris finals (Chrome/Edge/Brave) | [`docs/INSTALL.md`](docs/INSTALL.md) o **[descarrega directe](https://corrector.damosenelblanco.com/extension.zip)** |
| Autohostar el teu propi servidor LanguageTool | [`docs/INSTALL_SERVER.md`](docs/INSTALL_SERVER.md) (Docker + nginx, ~5 minuts) |
| Notes de la producció actual a `corrector.damosenelblanco.com` | [`docs/DEPLOYMENT_NOTES.md`](docs/DEPLOYMENT_NOTES.md) |
| Política de privadesa | [`docs/PRIVACY.md`](docs/PRIVACY.md) o el [web](https://corrector.damosenelblanco.com/privacy.html) |

## Desenvolupament

Cal Node ≥ 20 i `pnpm` (`corepack enable`).

```bash
git clone https://github.com/humbertblanco/correctorcatala.git
cd correctorcatala
pnpm install

pnpm dev               # arrenca Chromium amb hot-reload de l'extensió
pnpm build             # build de producció
pnpm test              # proves unitàries (vitest)
pnpm e2e               # proves E2E amb Playwright (servidor LT simulat)
pnpm zip               # genera el ZIP per pujar al Chrome Web Store
```

Per al servidor:

```bash
cd server
cp .env.example .env   # edita DOMAIN i EMAIL_FOR_LE
./scripts/bootstrap.sh # mode standalone (VPS net)
# o:
./plesk/plesk-deploy.sh # mode Plesk co-tenant (vegeu DEPLOYMENT_NOTES)
```

## Estat del projecte

- ✅ Backend en producció a `https://corrector.damosenelblanco.com` (LanguageTool 6.7 + fastText)
- ✅ Extensió Chrome MV3 v0.3 (català, castellà i altres llengües)
- ✅ Landing pública (CA + ES) amb demo en viu
- ✅ Proves unitàries i E2E, CI a GitHub Actions
- ⏳ Submissió al Chrome Web Store
- ⏳ Build de Firefox publicada

Vegeu [CHANGELOG.md](CHANGELOG.md) per a l'històric complet.

## Agraïments

Construït sobre:

- [**LanguageTool**](https://languagetool.org) — el motor de correcció (LGPL 2.1).
- [**Softcatalà**](https://softcatala.org) i la comunitat — mantenidors de les regles catalanes a LanguageTool i del [`catalan-dict-tools`](https://github.com/Softcatala/catalan-dict-tools).
- [**erikvl87/docker-languagetool**](https://github.com/Erikvl87/docker-languagetool) — la imatge Docker que utilitzem.
- [**WXT**](https://wxt.dev) — framework d'extensions modernes per a MV3.

Servidor i hosting cortesia de [**Damos en el Blanco**](https://damosenelblanco.com) — agència creativa i tecnològica a Barcelona.

## Llicència

[AGPLv3](LICENSE). Si fas servir el codi del servidor en un servei accessible per xarxa, has de publicar les teves modificacions sota la mateixa llicència. L'extensió és independent (no enllaça LT, només crida la seva API HTTP) i pot ser usada lliurement.

## Contribuir

Vegeu [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md). PRs benvinguts: noves regles via Softcatalà, adapters per a editors moderns (ProseMirror, Slate, Lexical), millores a la detecció de variant.
