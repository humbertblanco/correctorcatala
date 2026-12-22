# Instal·lació per a usuaris

## Des del Chrome Web Store

> Pendent de publicació. Quan estigui disponible, hi haurà un enllaç directe aquí.

## Instal·lació manual (Chrome, Edge, Brave — versió 116 o posterior)

1. Descarrega **[extension.zip](https://corrector.damosenelblanco.com/extension.zip)** i descomprimeix-lo en una carpeta que no esborraràs.
2. Obre `chrome://extensions/` (a Edge: `edge://extensions/`).
3. Activa **Mode desenvolupador** (cantonada superior dreta).
4. Clica **Carrega sense empaquetar** i tria la carpeta descomprimida.
5. Fixa l'extensió a la barra (icona del trencaclosques → pin).

### Actualitzar una versió anterior

Les extensions carregades a mà **no s'actualitzen soles**. Per passar a una versió nova:

1. Descarrega el ZIP nou i substitueix el contingut de la mateixa carpeta.
2. A `chrome://extensions/`, clica la fletxa circular (**Torna a carregar**) de la targeta del Corrector Català.
3. Recarrega les pestanyes que tinguis obertes.

## Compilar-la tu mateix

```bash
corepack enable
pnpm install
pnpm build        # genera extension/.output/chrome-mv3/
```

## Ús

- Escriu en qualsevol caixa de text. Després d'una pausa breu, els errors apareixen subratllats:
  - **vermell** — ortografia,
  - **ambre** — gramàtica,
  - **blau** — estil i tipografia.
- Clica un subratllat per veure'n l'explicació i els suggeriments. Pots aplicar-ne un (Ctrl+Z el desfà), **afegir la paraula al diccionari**, **ignorar-lo aquí** o **desactivar la regla** a tot arreu.
- El popup de l'extensió permet activar-la o desactivar-la, desactivar-la només al web actual, triar la variant del català, activar el **mode exigent** i decidir si es corregeixen altres llengües. També mostra l'estat de la connexió amb el servidor.
- Amb text seleccionat, el menú contextual ofereix **Comprova la selecció al corrector web**.

## Idiomes

En **detecció automàtica**, cada text es classifica localment: català (central, valencià o balear), castellà, o anglès/francès/italià/portuguès/alemany. Els textos llargs que no són clars els decideix el detector del servidor. Si tries una variant del català, s'usa sempre per al català; el castellà es continua detectant. «Sempre castellà» força el castellà.

## On funciona

- `<textarea>` i camps de text d'una línia.
- Editors rics (`contenteditable`): Gmail, Outlook, WhatsApp Web, Slack, Notion, Reddit, LinkedIn…, inclosos els que fan servir *shadow DOM*.
- Editors dins d'iframes (TinyMCE, CKEditor 4, WordPress clàssic, Moodle).

## On no funciona

- Google Docs, Sheets i Slides: dibuixen el text en un `<canvas>` que cap extensió pot llegir. L'extensió t'avisa i et proposa el corrector web.
- Camps sensibles (contrasenyes, correus, telèfons, codis…) i editors de codi: s'ignoren expressament. Vegeu [PRIVACY.md](PRIVACY.md).

## Sincronització

La configuració es desa amb `chrome.storage.sync` i es replica als teus altres dispositius amb el mateix perfil del navegador.
