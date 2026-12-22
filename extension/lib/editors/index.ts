import type { AdapterFactory, EditorAdapter } from './types';
import { textareaAdapterFactory } from './textarea';
import { contentEditableAdapterFactory } from './contenteditable';

const FACTORIES: AdapterFactory[] = [textareaAdapterFactory, contentEditableAdapterFactory];

export function createAdapter(el: HTMLElement): EditorAdapter | null {
  for (const f of FACTORIES) {
    const adapter = f(el);
    if (adapter) return adapter;
  }
  return null;
}

/** Input types whose content is prose worth checking. */
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search']);

/**
 * `autocomplete` tokens that mark credentials, payment data, codes or
 * identifiers. Such fields are never read nor sent to the server.
 */
const SENSITIVE_AUTOCOMPLETE =
  /\b(one-time-code|cc-[a-z-]+|username|current-password|new-password|email|tel[a-z-]*|url|impp|postal-code|street-address|address-line\d|bday[a-z-]*|transaction-[a-z-]+)\b/i;

/** Hints in name/id that the field holds an identifier, not prose. */
const SENSITIVE_NAME =
  /(password|passwd|\bpwd\b|\bpass\b|\bpin\b|\botp\b|token|secret|\biban\b|card-?number|\bcvc\b|\bcvv\b|username|user_?name|\blogin\b|e-?mail|phone|telef|tel[eè]fon|m[oò]bil|\bdni\b|\bnif\b|\bnie\b|\bzip\b|postal|contrasenya|contrase[ñn]a|\bclau\b|\bclave\b|\bcodi\b|c[oó]digo|\busuari\b|\busuario\b|correu|correo)/i;

/**
 * Inputs seen as type=password at any point. "Show password" buttons flip
 * them to type=text; they must stay excluded for the life of the page.
 */
const SEEN_PASSWORD = new WeakSet<HTMLInputElement>();

/** Remember password inputs as soon as the user interacts with them. */
export function notePasswordField(target: EventTarget | null): void {
  if (target instanceof HTMLInputElement && (target.getAttribute('type') ?? '').toLowerCase() === 'password') {
    SEEN_PASSWORD.add(target);
  }
}

/** Hosts editors we know render a code/terminal surface rather than prose. */
const CODE_EDITOR_CLASSES = /\b(CodeMirror|cm-content|monaco-editor|ace_text-input|xterm-helper-textarea)\b/;

function isOptedOut(el: HTMLElement): boolean {
  // Explicit opt-outs used by sites for other checkers too.
  if (el.getAttribute('spellcheck') === 'false') return true;
  if (el.getAttribute('data-gramm') === 'false' || el.getAttribute('data-gramm_editor') === 'false') return true;
  if (el.getAttribute('data-enable-grammarly') === 'false') return true;
  if (el.getAttribute('data-cc-disable') !== null) return true;
  if (el.closest('[data-cc], [data-cc-disable]')) return true;
  return false;
}

function isEligibleInput(el: HTMLInputElement | HTMLTextAreaElement): boolean {
  if (el instanceof HTMLInputElement) {
    notePasswordField(el);
    if (SEEN_PASSWORD.has(el)) return false;
  }
  if (el.disabled || el.readOnly) return false;
  if (el instanceof HTMLInputElement && !TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase())) return false;
  const ac = el.getAttribute('autocomplete') ?? '';
  if (SENSITIVE_AUTOCOMPLETE.test(ac)) return false;
  if (el instanceof HTMLInputElement) {
    const nameish = `${el.name} ${el.id} ${el.getAttribute('aria-label') ?? ''}`;
    if (SENSITIVE_NAME.test(nameish)) return false;
    if (el.inputMode === 'numeric' || el.inputMode === 'tel' || el.inputMode === 'email' || el.inputMode === 'url') return false;
  }
  if (CODE_EDITOR_CLASSES.test(el.className)) return false;
  return !isOptedOut(el);
}

/**
 * Outermost editing host of a contenteditable element: focus and editing
 * events may target an inner node, and nested editables must be handled by
 * one adapter only.
 */
function editingHost(el: HTMLElement): HTMLElement | null {
  if (!el.isContentEditable) return null;
  let host: HTMLElement = el;
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur.isContentEditable) {
    host = cur;
    cur = cur.parentElement;
  }
  return host;
}

/**
 * Given the real focus target (use `event.composedPath()[0]` so editors
 * inside shadow roots are seen), return the element an adapter should be
 * attached to, or null if the field must be left alone.
 */
export function resolveEditable(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    return isEligibleInput(target) ? target : null;
  }
  const host = editingHost(target);
  if (!host) return null;
  if (CODE_EDITOR_CLASSES.test(host.className) || host.closest('.CodeMirror, .monaco-editor, .cm-editor, .ace_editor')) {
    return null;
  }
  if (host.getAttribute('role') === 'textbox' && host.getAttribute('aria-multiline') === 'false' && isOptedOut(host)) {
    return null;
  }
  return isOptedOut(host) ? null : host;
}

/**
 * Re-validate an element an adapter is attached to: fields can change type
 * (show/hide password), gain opt-out attributes or stop being editable after
 * the adapter attached. Call before every check.
 */
export function isStillEligible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return isEligibleInput(el);
  return resolveEditable(el) === el;
}

export type { EditorAdapter };
