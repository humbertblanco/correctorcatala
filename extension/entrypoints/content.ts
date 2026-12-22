import { defineContentScript } from 'wxt/utils/define-content-script';
import { createAdapter, isStillEligible, resolveEditable, type EditorAdapter } from '../lib/editors';
import { decideLanguage, isWantedLanguage } from '../lib/language';
import { deoverlap, ignoreKey, shiftMatches, toDisplayMatches } from '../lib/matches';
import { sendToBackground } from '../lib/messaging';
import { getSettings, isDomainDisabled, onSettingsChanged, setSettings } from '../lib/settings';
import { SuggestionCard } from '../components/SuggestionCard';
import { Toast } from '../components/Toast';
import { StatusIndicator } from '../components/StatusIndicator';
import { t, type MessageKey } from '../lib/i18n';
import type { CheckErrorReason, DisplayMatch, Message, Settings } from '../lib/types';

// Google Docs/Sheets/Slides draw text on a canvas: no extension can read it.
// (Notion is NOT here: its blocks are ordinary contenteditable elements.)
const UNSUPPORTED_HOSTS: RegExp[] = [/^docs\.google\.com$/];

/** Pause after the last keystroke before checking. */
const DEBOUNCE_MS = 550;
/** Shorter pause once a word/sentence is finished. */
const DEBOUNCE_BOUNDARY_MS = 250;
const MIN_TEXT_LEN = 4;
const MAX_TEXT_LEN = 50_000;
/** Keep an adapter this long after blur so the suggestion card stays usable. */
const FOCUS_GRACE_MS = 5_000;
const NETWORK_RETRY_BASE_MS = 3_000;
const NETWORK_RETRY_MAX_MS = 60_000;
const MAX_NETWORK_RETRIES = 5;
const ERROR_TOAST_INTERVAL_MS = 60_000;

interface EditorState {
  adapter: EditorAdapter;
  /** Matches currently drawn; offsets refer to `matchesText`. */
  matches: DisplayMatch[];
  matchesText: string;
  seq: number;
  timer: number | null;
  retryTimer: number | null;
  networkRetries: number;
  ignored: Set<string>;
  unsubs: (() => void)[];
}

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  // Editors often live in iframes (TinyMCE, CKEditor 4, WordPress classic,
  // Moodle, webmail). about:blank / srcdoc frames need the origin fallback.
  allFrames: true,
  matchAboutBlank: true,
  matchOriginAsFallback: true,

  main(ctx) {
    const isTop = window.top === window;
    // about:blank / srcdoc frames have no origin of their own: use the embedder's.
    const origin = location.origin !== 'null' ? location.origin : (location.ancestorOrigins?.[0] ?? 'null');
    const hostname = location.hostname || hostOf(origin);
    // A site disabled by the user covers every frame it embeds (comment
    // widgets, help desks…), not only frames from its own host.
    const frameHosts = [hostname, ...frameAncestorHosts()].filter(Boolean);
    const states = new Map<HTMLElement, EditorState>();
    const detachTimers = new Map<HTMLElement, number>();
    let settings: Settings | null = null;
    let settingsLoading: Promise<Settings> | null = null;
    let active = true; // enabled and not disabled for this domain
    let epoch = 0; // bumped on every settings change → forces re-checks
    let card: SuggestionCard | null = null;
    let cardOwner: HTMLElement | null = null;
    let status: StatusIndicator | null = null;
    const lastToastAt: Partial<Record<CheckErrorReason | 'too-long', number>> = {};

    // ---- Settings ------------------------------------------------------------
    // Loaded lazily on the first focus of an editor: most frames (ads, embeds)
    // never see one, so they never touch chrome.storage.

    function loadSettings(): Promise<Settings> {
      if (settings) return Promise.resolve(settings);
      settingsLoading ??= getSettings().then(s => {
        applySettings(s);
        return s;
      });
      return settingsLoading;
    }

    function applySettings(s: Settings): void {
      settings = s;
      active = s.enabled && !frameHosts.some(h => isDomainDisabled(s, h));
    }

    const unsubSettings = onSettingsChanged(s => {
      const wasActive = active;
      applySettings(s);
      epoch++;
      if (!active) {
        teardownAll();
        return;
      }
      if (!wasActive) {
        // Re-enabled: pick up the editor that has focus right now.
        void maybeAttach(deepActiveElement());
      }
      for (const st of states.values()) scheduleCheck(st, 0);
    });

    // ---- UI singletons -------------------------------------------------------

    function ensureCard(): SuggestionCard {
      card ??= new SuggestionCard();
      return card;
    }

    function ensureStatus(): StatusIndicator {
      status ??= new StatusIndicator();
      return status;
    }

    function toastOnce(reason: CheckErrorReason | 'too-long', titleKey: MessageKey, bodyKey: MessageKey): void {
      if (!isTop && reason !== 'too-long') return; // one toast per tab is enough
      const now = Date.now();
      if (now - (lastToastAt[reason] ?? 0) < ERROR_TOAST_INTERVAL_MS) return;
      lastToastAt[reason] = now;
      new Toast({ title: t(titleKey), body: t(bodyKey), onDismiss: () => {} });
    }

    // ---- Attach / detach -------------------------------------------------------

    async function maybeAttach(target: EventTarget | null): Promise<void> {
      const el = resolveEditable(target);
      if (!el) return;
      const pending = detachTimers.get(el);
      if (pending) {
        window.clearTimeout(pending);
        detachTimers.delete(el);
      }
      if (states.has(el)) return;
      await loadSettings();
      if (!active || states.has(el) || !el.isConnected) return;
      const adapter = createAdapter(el);
      if (!adapter) return;

      const st: EditorState = {
        adapter,
        matches: [],
        matchesText: adapter.getText(),
        seq: 0,
        timer: null,
        retryTimer: null,
        networkRetries: 0,
        ignored: new Set(),
        unsubs: [],
      };
      states.set(el, st);
      st.unsubs.push(adapter.onTextChange(() => onTextChange(st)));
      st.unsubs.push(adapter.onMatchClick((m, rect) => showCard(st, m, rect)));
      startObserver();
      scheduleCheck(st, 150);
    }

    function detach(el: HTMLElement): void {
      const timer = detachTimers.get(el);
      if (timer) {
        window.clearTimeout(timer);
        detachTimers.delete(el);
      }
      const st = states.get(el);
      if (!st) return;
      states.delete(el);
      if (st.timer) window.clearTimeout(st.timer);
      if (st.retryTimer) window.clearTimeout(st.retryTimer);
      st.seq++; // invalidate in-flight responses
      for (const u of st.unsubs) u();
      st.adapter.destroy();
      if (cardOwner === el) {
        card?.hide();
        cardOwner = null;
      }
      if (states.size === 0) {
        stopObserver();
        status?.hide();
      }
    }

    function teardownAll(): void {
      for (const el of [...states.keys()]) detach(el);
      for (const id of detachTimers.values()) window.clearTimeout(id);
      detachTimers.clear();
      card?.destroy();
      card = null;
      cardOwner = null;
      status?.destroy();
      status = null;
    }

    function scheduleDetach(el: HTMLElement): void {
      if (!states.has(el) || detachTimers.has(el)) return;
      const id = window.setTimeout(() => {
        detachTimers.delete(el);
        if (el.contains(deepActiveElement())) return;
        if (cardOwner === el && card?.isOpen()) {
          scheduleDetach(el);
          return;
        }
        detach(el);
      }, FOCUS_GRACE_MS);
      detachTimers.set(el, id);
    }

    function stateFor(target: EventTarget | null): HTMLElement | null {
      let cur: Node | null = target instanceof Node ? target : null;
      while (cur) {
        if (cur instanceof HTMLElement && states.has(cur)) return cur;
        cur = cur.parentNode ?? (cur instanceof ShadowRoot ? cur.host : null);
      }
      return null;
    }

    const onFocusIn = (e: FocusEvent): void => {
      void maybeAttach(e.composedPath()[0] ?? e.target);
    };
    const onFocusOut = (e: FocusEvent): void => {
      const el = stateFor(e.composedPath()[0] ?? e.target);
      if (el) {
        status?.hide();
        scheduleDetach(el);
      }
    };
    // Typing into a field we are not attached to (it was detached because it
    // briefly became read-only / disabled, e.g. a chat box while sending, and
    // got re-enabled without a new focus event): attach again.
    const onInput = (e: Event): void => {
      const target = e.composedPath()[0] ?? e.target;
      if (!stateFor(target)) void maybeAttach(target);
    };
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('input', onInput, true);

    // Editor already focused when the script loads (e.g. extension reloaded).
    void maybeAttach(deepActiveElement());

    // ---- Checking --------------------------------------------------------------

    function onTextChange(st: EditorState): void {
      if (!isStillEligible(st.adapter.element)) {
        detach(st.adapter.element);
        return;
      }
      const text = st.adapter.getText();
      if (text !== st.matchesText) {
        // Move underlines with the text right away; the server answer follows.
        st.matches = shiftMatches(st.matchesText, text, st.matches);
        st.matchesText = text;
        st.adapter.setMatches(st.matches);
      }
      const last = text.charAt(text.length - 1);
      scheduleCheck(st, /[\s.,;:!?¿¡)»"]/.test(last) ? DEBOUNCE_BOUNDARY_MS : DEBOUNCE_MS);
    }

    function scheduleCheck(st: EditorState, delay: number): void {
      if (st.timer != null) window.clearTimeout(st.timer);
      if (st.retryTimer != null) {
        window.clearTimeout(st.retryTimer);
        st.retryTimer = null;
      }
      st.timer = window.setTimeout(() => {
        st.timer = null;
        void runCheck(st);
      }, delay);
    }

    function setMatches(st: EditorState, matches: DisplayMatch[], text: string): void {
      st.matches = matches;
      st.matchesText = text;
      st.adapter.setMatches(matches);
    }

    async function runCheck(st: EditorState): Promise<void> {
      if (!settings || !active || states.get(st.adapter.element) !== st) return;
      if (!isStillEligible(st.adapter.element)) {
        detach(st.adapter.element);
        return;
      }
      const text = st.adapter.getText();
      // No "same text as last time" shortcut: unchanged paragraphs are served
      // from the background cache in a few ms, and re-asking restores
      // underlines that match-shifting dropped (e.g. after an undo).

      if (text.trim().length < MIN_TEXT_LEN) {
        setMatches(st, [], text);
        return;
      }
      if (text.length > MAX_TEXT_LEN) {
        setMatches(st, [], text);
        toastOnce('too-long', 'toast_too_long_title', 'toast_too_long_body');
        return;
      }

      const decision = decideLanguage(text, settings, origin);
      if (!decision.language) {
        setMatches(st, [], text);
        return;
      }

      const seq = ++st.seq;
      const requestEpoch = epoch;
      // Only show the pip when the answer is not instant (cache hits are).
      const pipTimer = window.setTimeout(() => {
        if (seq === st.seq) ensureStatus().show(st.adapter.element, 'checking');
      }, 200);

      let resp: Message | undefined;
      try {
        const msg: Message = { type: 'check', text, language: decision.language, origin };
        if (decision.preferredVariants) msg.preferredVariants = decision.preferredVariants;
        resp = await sendToBackground(msg);
      } catch {
        window.clearTimeout(pipTimer);
        // Extension reloaded/updated: this content script is orphaned.
        if (ctx.isInvalid) teardownAll();
        else status?.hide();
        return;
      }
      window.clearTimeout(pipTimer);
      if (seq !== st.seq || !states.has(st.adapter.element)) return; // superseded

      if (resp?.type === 'check:result') {
        status?.hide();
        st.networkRetries = 0;
        const current = st.adapter.getText();
        let matches = isWantedLanguage(resp.language, settings)
          ? toDisplayMatches(resp.matches).filter(m => !st.ignored.has(ignoreKey(m, text)))
          : [];
        matches = deoverlap(matches);
        if (current !== text) matches = shiftMatches(text, current, matches);
        setMatches(st, matches, current);
        if (current !== text || requestEpoch !== epoch) scheduleCheck(st, DEBOUNCE_MS);
        return;
      }

      if (resp?.type === 'check:error') {
        handleError(st, resp);
        return;
      }
      status?.hide();
    }

    function handleError(st: EditorState, err: Extract<Message, { type: 'check:error' }>): void {
      // Only one pending retry per editor: an older one would otherwise be
      // orphaned (detach could not clear it).
      if (st.retryTimer != null) {
        window.clearTimeout(st.retryTimer);
        st.retryTimer = null;
      }
      if (err.reason === 'rate-limit') {
        // Server busy: wait what it asked and try again, without user action.
        const wait = (err.retryAfterMs ?? 5_000) + Math.round(Math.random() * 400);
        ensureStatus().show(st.adapter.element, 'paused');
        st.retryTimer = window.setTimeout(() => {
          st.retryTimer = null;
          void runCheck(st);
        }, wait);
        if (wait > 15_000) toastOnce('rate-limit', 'error_rate_limited', 'toast_rate_limited_body');
        return;
      }
      ensureStatus().show(st.adapter.element, 'error');
      if (err.reason === 'network' || err.reason === 'timeout' || err.reason === 'server') {
        toastOnce(err.reason, 'error_offline', 'toast_offline_body');
        if (st.networkRetries < MAX_NETWORK_RETRIES) {
          const backoff = Math.min(NETWORK_RETRY_MAX_MS, NETWORK_RETRY_BASE_MS * 2 ** st.networkRetries);
          // The server said when to come back (503 + Retry-After): obey it.
          const wait = (err.retryAfterMs ?? backoff) + Math.round(Math.random() * 400);
          st.networkRetries++;
          st.retryTimer = window.setTimeout(() => {
            st.retryTimer = null;
            void runCheck(st);
          }, wait);
        }
      }
    }

    // ---- Suggestion card ---------------------------------------------------------

    function showCard(st: EditorState, match: DisplayMatch, rect: DOMRect): void {
      const el = st.adapter.element;
      const word = st.matchesText.slice(match.offset, match.offset + match.length);
      cardOwner = el;
      ensureCard().show(match, rect, word, {
        onApply: replacement => {
          const live = st.adapter.getText();
          if (live.slice(match.offset, match.offset + match.length) !== word) {
            // Text moved under us; re-check instead of replacing the wrong span.
            scheduleCheck(st, 0);
            return;
          }
          const ok = st.adapter.applyReplacement(match.offset, match.length, replacement);
          if (ok) {
            const after = st.adapter.getText();
            const rest = shiftMatches(st.matchesText, after, st.matches.filter(m => m.id !== match.id));
            setMatches(st, rest, after);
          }
          scheduleCheck(st, DEBOUNCE_BOUNDARY_MS);
        },
        onAddToDictionary: async () => {
          const lower = word.toLocaleLowerCase('ca');
          setMatches(
            st,
            st.matches.filter(
              m => st.matchesText.slice(m.offset, m.offset + m.length).toLocaleLowerCase('ca') !== lower,
            ),
            st.matchesText,
          );
          await sendToBackground({ type: 'dict:add', word }).catch(() => undefined);
        },
        onIgnoreHere: () => {
          st.ignored.add(ignoreKey(match, st.matchesText));
          setMatches(st, st.matches.filter(m => m.id !== match.id), st.matchesText);
        },
        onDisableRule: async () => {
          setMatches(st, st.matches.filter(m => m.rule.id !== match.rule.id), st.matchesText);
          await sendToBackground({ type: 'rule:disable', ruleId: match.rule.id }).catch(() => undefined);
        },
        onClose: () => {
          cardOwner = null;
        },
      });
    }

    // ---- Unsupported pages ---------------------------------------------------------

    if (isTop && UNSUPPORTED_HOSTS.some(re => re.test(location.hostname))) {
      window.setTimeout(async () => {
        const s = await loadSettings();
        const host = location.hostname.toLowerCase();
        if (!active || states.size > 0 || s.dismissedToasts.includes(host)) return;
        new Toast({
          title: t('toast_unsupported_title'),
          body: t('toast_unsupported_body'),
          primaryHref: `${s.serverUrl.replace(/\/+$/, '')}/`,
          primaryLabel: t('toast_open_web'),
          onDismiss: () => {
            void setSettings({ dismissedToasts: [...new Set([...s.dismissedToasts, host])] });
          },
        });
      }, 3_500);
    }

    // ---- Cleanup when editors leave the DOM -------------------------------------------
    // Only observed while at least one adapter is alive, and throttled to one
    // sweep per idle period, so idle frames cost nothing.

    let observer: MutationObserver | null = null;
    let sweepScheduled = false;

    function sweep(): void {
      sweepScheduled = false;
      for (const el of [...states.keys()]) {
        if (!el.isConnected) detach(el);
      }
    }

    function startObserver(): void {
      if (observer) return;
      observer = new MutationObserver(() => {
        if (sweepScheduled) return;
        sweepScheduled = true;
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(sweep, { timeout: 1_000 });
        } else {
          window.setTimeout(sweep, 300);
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    function stopObserver(): void {
      observer?.disconnect();
      observer = null;
    }

    ctx.onInvalidated(() => {
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('input', onInput, true);
      unsubSettings();
      stopObserver();
      teardownAll();
    });
  },
});

/** document.activeElement, descending into open shadow roots. */
function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/** Hostnames of every ancestor frame (Chrome: ancestorOrigins; else referrer). */
function frameAncestorHosts(): string[] {
  if (window.top === window) return [];
  const hosts: string[] = [];
  const ao = location.ancestorOrigins;
  if (ao && ao.length) {
    for (let i = 0; i < ao.length; i++) hosts.push(hostOf(ao[i] ?? ''));
  } else if (document.referrer) {
    hosts.push(hostOf(document.referrer));
  }
  return hosts;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return '';
  }
}
