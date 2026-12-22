import { defineConfig } from 'wxt';

export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: '__MSG_extension_name__',
    description: '__MSG_extension_description__',
    default_locale: 'ca',
    // AbortSignal.any (116), CSS Custom Highlight API (105), match_origin_as_fallback (99).
    minimum_chrome_version: '116',
    permissions: ['storage', 'activeTab', 'contextMenus', 'scripting'],
    // The default server is called from the service worker; an explicit host
    // permission avoids depending on CORS headers. Self-hosted servers are
    // requested at runtime from the options page (optional permission).
    host_permissions: ['https://corrector.damosenelblanco.com/*'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: {
      default_title: '__MSG_extension_name__',
    },
    icons: {
      16: 'icon-16.png',
      32: 'icon-32.png',
      48: 'icon-48.png',
      96: 'icon-96.png',
      128: 'icon-128.png',
    },
  },
  webExt: {
    disabled: false,
    chromiumArgs: ['--user-data-dir=./.wxt/chrome-data'],
  },
  zip: {
    name: 'corrector-catala',
  },
});
