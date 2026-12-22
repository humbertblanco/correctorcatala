# Política de privadesa

**Darrera actualització:** 22 de desembre de 2026 (versió 0.3.0 de l'extensió)

La versió pública i vigent és a <https://corrector.damosenelblanco.com/privacy.html>. Aquest fitxer en resumeix el contingut per a qui llegeix el codi.

## Què fa l'extensió amb el teu text

Quan escrius en una caixa de text d'una pàgina web, l'extensió:

1. Llegeix el text **en local**, només del camp on tens el cursor i només mentre hi escrius.
2. L'envia per HTTPS al **servidor de correcció** configurat (per defecte `https://corrector.damosenelblanco.com`; es pot canviar a la configuració).
3. Rep els errors detectats i els suggeriments, i els mostra al teu navegador.

Per estalviar peticions, quan un text ja s'ha comprovat **només es tornen a enviar els paràgrafs que han canviat**; la resta es resol des d'una memòria cau que viu només a la memòria del navegador i s'esborra quan es tanca.

**Cap altre tercer rep el teu text.** No hi ha analítiques, telemetria, cookies ni *fingerprinting*.

### Camps que l'extensió no llegeix mai

- Contrasenyes, correus electrònics, URL, telèfons i camps numèrics (`type="password|email|url|tel|number"`).
- Camps marcats amb `autocomplete` de credencials, pagament o codis d'un sol ús (`current-password`, `new-password`, `username`, `cc-*`, `one-time-code`…).
- Camps els noms dels quals indiquen dades sensibles (contrasenya, token, IBAN, targeta, DNI/NIF…).
- Camps marcats pel web amb `spellcheck="false"`, `data-gramm="false"` o `data-enable-grammarly="false"`, i editors de codi (CodeMirror, Monaco, Ace).

## Què guarda el servidor del corrector

El servidor de referència (`corrector.damosenelblanco.com`) **no emmagatzema els textos ni les correccions**. Els logs d'accés de nginx (IP, hora, ruta, codi de resposta, mida de la resposta, pàgina d'origen i navegador) es retenen un màxim de 30 dies amb finalitat tècnica (detecció d'abusos i depuració). El text de les comprovacions viatja al cos de la petició i no es registra. «Obre text al corrector web» posa la selecció després de `#` (`/#text=`), una part de l'adreça que el navegador no envia mai al servidor (les versions 0.1 i 0.2 feien servir `?text=`, que sí que podia quedar als logs).

Si fas servir un servidor propi o el d'un altre administrador, la seva política pot ser diferent.

## Què emmagatzema l'extensió al teu navegador

Amb `chrome.storage.sync` (sincronitzat entre els teus dispositius amb el mateix perfil):

- Si està activada, la variant triada, el mode exigent i si es corregeixen altres llengües.
- L'URL del servidor.
- El **diccionari personal**, les **regles desactivades** i els **webs on està desactivada**.
- Els avisos que ja has tancat.

Ho pots esborrar tot desinstal·lant l'extensió.

## Permisos

| Permís | Per què |
|---|---|
| `storage` | Desar la configuració i el diccionari personal. |
| `activeTab` + `scripting` | Llegir el text **seleccionat** de la pestanya activa només quan cliques «Obre text al corrector web». |
| `contextMenus` | L'opció «Comprova la selecció al corrector web» del menú contextual. |
| Accés a `corrector.damosenelblanco.com` | Enviar el text al servidor per defecte. |
| Accés a un altre servidor (opcional) | Només si configures un servidor propi; el navegador te'l demana en desar. |
| Script de contingut a tots els webs | Detectar quan escrius en un camp editable. No llegeix res fins que hi poses el cursor. |

## Dades que NO recopilem

- Cap text més enllà de l'enviament al servidor configurat.
- Cap identificador d'usuari, dispositiu o navegador.
- Cap historial de navegació.

## Contacte

Servidor operat per [Damos en el Blanco](https://damosenelblanco.com). Qüestions de privadesa: <hola@damosenelblanco.com>.
