import type { DisplayMatch } from '../lib/types';
import { SEVERITY_COLORS } from '../lib/matches';
import { t, type MessageKey } from '../lib/i18n';

export interface SuggestionCardActions {
  onApply: (replacement: string) => void;
  onAddToDictionary: () => void;
  onIgnoreHere: () => void;
  onDisableRule: () => void;
  onClose: () => void;
}

const MAX_REPLACEMENTS = 6;
const CARD_WIDTH = 330;

const STYLES = /* css */ `
:host {
  all: initial;
  --bg: #ffffff;
  --ink: #1f1f1f;
  --ink-soft: #3d3d3d;
  --muted: #6b6b6b;
  --line: #d0d0d0;
  --line-soft: #ececec;
  --chip: #f4f1ec;
  --accent: #d0182f;
}
@media (prefers-color-scheme: dark) {
  :host {
    --bg: #232630;
    --ink: #ebe7df;
    --ink-soft: #cfcbc4;
    --muted: #9a968f;
    --line: #444751;
    --line-soft: #353841;
    --chip: #2e313b;
  }
}
.card {
  font: 13px/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  color: var(--ink);
  background: var(--bg);
  border: 1px solid var(--line);
  border-top: 3px solid var(--accent);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0,0,0,0.28), 0 2px 6px rgba(0,0,0,0.12);
  padding: 10px 12px 10px;
  width: ${CARD_WIDTH}px;
  max-width: calc(100vw - 16px);
  position: fixed;
  z-index: 2147483647;
  box-sizing: border-box;
  pointer-events: auto;
}
@media (prefers-reduced-motion: no-preference) {
  .card { animation: cc-in 0.12s ease-out; }
  @keyframes cc-in { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
}
.head { display: flex; align-items: center; gap: 6px; margin: 0 22px 6px 0; }
.kind {
  font-size: 11px; font-weight: 600; letter-spacing: .02em; text-transform: uppercase;
  color: var(--accent);
}
.short { font-weight: 600; color: var(--ink); margin: 0 0 4px; }
.message { margin: 0 0 8px; color: var(--ink-soft); }
.word { font-weight: 600; text-decoration: line-through; text-decoration-color: var(--accent); }
.replacements { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 10px; }
.repl {
  background: var(--accent); color: #fff;
  border: none; border-radius: 5px;
  padding: 4px 10px; font-weight: 600; font-size: 12.5px; line-height: 1.4; font-family: inherit;
  cursor: pointer;
}
.repl:hover { filter: brightness(0.92); }
.repl:focus-visible, .btn:focus-visible, .close:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.no-repl { color: var(--muted); font-style: italic; font-size: 12px; padding: 2px 0 8px; }
.actions { display: flex; flex-wrap: wrap; gap: 4px 10px; border-top: 1px solid var(--line-soft); padding-top: 7px; align-items: center; }
.btn {
  background: transparent; border: none;
  color: var(--ink-soft); font-size: 11.5px;
  cursor: pointer; padding: 2px 2px; font-family: inherit;
}
.btn:hover { color: var(--accent); }
.more { margin-left: auto; font-size: 11.5px; color: var(--muted); }
.more:hover { color: var(--accent); }
.close {
  position: absolute; top: 6px; right: 6px;
  background: transparent; border: none;
  color: var(--muted); font-size: 17px; line-height: 1; cursor: pointer; padding: 2px 5px;
}
.close:hover { color: var(--ink); }
`;

const KIND_LABEL: Record<DisplayMatch['severity'], MessageKey> = {
  spelling: 'kind_spelling',
  grammar: 'kind_grammar',
  style: 'kind_style',
};

export class SuggestionCard {
  private host: HTMLDivElement;
  private root: ShadowRoot;
  private listenerAbort = new AbortController();
  private open = false;
  private actions: SuggestionCardActions | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.setAttribute('data-cc', 'popup');
    Object.assign(this.host.style, {
      position: 'fixed',
      zIndex: '2147483647',
      top: '0',
      left: '0',
      pointerEvents: 'none',
    });
    (document.body ?? document.documentElement).appendChild(this.host);
    this.root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    this.root.appendChild(style);

    const { signal } = this.listenerAbort;
    // Outside click closes; clicks inside the card are ours.
    document.addEventListener(
      'mousedown',
      e => {
        if (this.open && !e.composedPath().includes(this.host)) this.hide();
      },
      { capture: true, signal },
    );
    document.addEventListener(
      'keydown',
      e => {
        if (this.open && e.key === 'Escape') {
          e.stopPropagation();
          this.hide();
        }
      },
      { capture: true, signal },
    );
    // The anchor moves with the page; closing is less surprising than a
    // card floating away from its word.
    window.addEventListener('scroll', () => this.open && this.hide(), { capture: true, passive: true, signal });
    window.addEventListener('resize', () => this.open && this.hide(), { passive: true, signal });
  }

  isOpen(): boolean {
    return this.open;
  }

  show(match: DisplayMatch, anchor: DOMRect, word: string, actions: SuggestionCardActions): void {
    if (this.open) this.hide();
    this.open = true;
    this.actions = actions;
    const color = SEVERITY_COLORS[match.severity];

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', t(KIND_LABEL[match.severity]));
    card.style.setProperty('--accent', color);
    // Keep focus (and the caret) in the editor while clicking the card.
    card.addEventListener('mousedown', e => {
      if (!(e.target instanceof HTMLAnchorElement)) e.preventDefault();
    });

    const close = button('close', '×', () => this.hide());
    close.setAttribute('aria-label', t('suggestion_dismiss'));
    card.appendChild(close);

    const head = document.createElement('div');
    head.className = 'head';
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = t(KIND_LABEL[match.severity]);
    head.appendChild(kind);
    card.appendChild(head);

    if (match.shortMessage && match.shortMessage !== match.message) {
      const sm = document.createElement('p');
      sm.className = 'short';
      sm.textContent = match.shortMessage;
      card.appendChild(sm);
    }
    const msg = document.createElement('p');
    msg.className = 'message';
    msg.textContent = match.message;
    card.appendChild(msg);

    const reps = match.replacements.slice(0, MAX_REPLACEMENTS).filter(r => r.value !== word);
    if (reps.length > 0) {
      const row = document.createElement('div');
      row.className = 'replacements';
      for (const r of reps) {
        const b = button('repl', r.value === '' ? t('suggestion_delete') : r.value, () => {
          this.close();
          actions.onApply(r.value);
        });
        if (r.shortDescription) b.title = r.shortDescription;
        row.appendChild(b);
      }
      card.appendChild(row);
    } else {
      const empty = document.createElement('div');
      empty.className = 'no-repl';
      empty.textContent = t('suggestion_no_replacements');
      card.appendChild(empty);
    }

    const row = document.createElement('div');
    row.className = 'actions';
    if (match.severity === 'spelling') {
      row.appendChild(
        button('btn', t('suggestion_add_to_dictionary'), () => {
          this.close();
          actions.onAddToDictionary();
        }),
      );
    }
    row.appendChild(
      button('btn', t('suggestion_ignore_here'), () => {
        this.close();
        actions.onIgnoreHere();
      }),
    );
    const disable = button('btn', t('suggestion_disable_rule'), () => {
      this.close();
      actions.onDisableRule();
    });
    disable.title = match.rule.description ?? match.rule.id;
    row.appendChild(disable);
    const url = match.rule.urls?.[0]?.value;
    if (url && /^https?:\/\//.test(url)) {
      const a = document.createElement('a');
      a.className = 'more';
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = t('suggestion_more_info');
      row.appendChild(a);
    }
    card.appendChild(row);

    card.style.visibility = 'hidden';
    this.root.appendChild(card);
    this.position(card, anchor);
    card.style.visibility = '';
  }

  private position(card: HTMLElement, anchor: DOMRect): void {
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = document.documentElement.clientHeight || window.innerHeight;
    const { width, height } = card.getBoundingClientRect();
    const w = width || CARD_WIDTH;
    const h = height || 150;
    let left = Math.min(anchor.left, vw - w - 8);
    left = Math.max(8, left);
    let top = anchor.bottom + 6;
    if (top + h > vh - 8 && anchor.top - h - 6 >= 8) top = anchor.top - h - 6;
    top = Math.max(8, Math.min(top, vh - h - 8));
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  /** Remove the card without notifying (used right before an action). */
  private close(): void {
    this.open = false;
    this.root.querySelector('.card')?.remove();
  }

  hide(): void {
    if (!this.open) return;
    this.close();
    const a = this.actions;
    this.actions = null;
    a?.onClose();
  }

  destroy(): void {
    this.close();
    this.listenerAbort.abort();
    this.host.remove();
  }
}

function button(cls: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = label;
  b.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return b;
}
