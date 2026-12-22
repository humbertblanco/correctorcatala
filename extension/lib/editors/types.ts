import type { DisplayMatch } from '../types';

/**
 * Contract between the content script and an editor integration.
 *
 * Adapters are deliberately "dumb": they expose the editor's text, draw the
 * matches they are given and report clicks. All checking, debouncing, match
 * shifting and de-overlapping happens in the content script.
 */
export interface EditorAdapter {
  /** The element the user types into (textarea, input or editing host). */
  readonly element: HTMLElement;

  /**
   * Plain text as sent to LanguageTool. Offsets of every match refer to this
   * string. Contenteditable adapters insert a virtual "\n" between block
   * elements and for <br>, so lines are never glued together.
   */
  getText(): string;

  /**
   * Replace the drawn underlines. Matches arrive sorted by offset and
   * non-overlapping; out-of-range ones must be ignored silently. Rendering
   * may be debounced (≤ 80 ms) but must never mutate the user's content.
   */
  setMatches(matches: DisplayMatch[]): void;

  /**
   * Replace `length` chars at `offset` (in getText() coordinates) with
   * `value`, going through the browser's editing pipeline when possible so
   * frameworks stay in sync and Ctrl+Z works. Returns false if it could not.
   */
  applyReplacement(offset: number, length: number, value: string): boolean;

  /** Fires (debounced ≤ 80 ms) whenever the text may have changed. */
  onTextChange(cb: () => void): () => void;

  /** Fires when the user clicks on an underlined match. */
  onMatchClick(cb: (match: DisplayMatch, anchorRect: DOMRect) => void): () => void;

  /** Remove every listener, observer and injected node. Idempotent. */
  destroy(): void;
}

/** Try to construct an adapter for a given element. Returns null if not handled. */
export type AdapterFactory = (el: HTMLElement) => EditorAdapter | null;
