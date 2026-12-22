/**
 * Tiny status pip in the top-right corner of the editor being checked.
 *
 *  - checking: pulsing red dot while a request is in flight;
 *  - paused:   amber dot while waiting for the server to accept requests again;
 *  - error:    grey dot after a network/server error (retries continue).
 *
 * Never intercepts the pointer. Single instance per frame.
 */

export type StatusState = 'checking' | 'paused' | 'error';

const STYLES = /* css */ `
:host { all: initial; }
.pip {
  position: fixed;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  pointer-events: none;
  z-index: 2147483646;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.2s;
  background: rgba(208, 24, 47, 0.16);
}
.pip::after {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d0182f;
}
.pip.checking::after { animation: cc-pulse 1.1s ease-in-out infinite; }
.pip.paused { background: rgba(217, 119, 6, 0.18); }
.pip.paused::after { background: #d97706; }
.pip.error { background: rgba(110, 110, 110, 0.2); }
.pip.error::after { background: #6e6e6e; }
.pip.hidden { opacity: 0; }
@keyframes cc-pulse {
  0%, 100% { transform: scale(1); opacity: 0.55; }
  50% { transform: scale(1.4); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .pip.checking::after { animation: none; }
}
`;

export class StatusIndicator {
  private host: HTMLDivElement;
  private pip: HTMLDivElement;

  constructor() {
    this.host = document.createElement('div');
    this.host.setAttribute('data-cc', 'status');
    this.host.setAttribute('aria-hidden', 'true');
    Object.assign(this.host.style, {
      position: 'fixed',
      zIndex: '2147483646',
      top: '0',
      left: '0',
      pointerEvents: 'none',
    });
    (document.body ?? document.documentElement).appendChild(this.host);
    const root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    root.appendChild(style);
    this.pip = document.createElement('div');
    this.pip.className = 'pip hidden';
    root.appendChild(this.pip);
  }

  show(editor: Element, state: StatusState): void {
    const rect = editor.getBoundingClientRect();
    if (rect.width < 40 || rect.height === 0) {
      this.hide();
      return;
    }
    this.pip.style.left = `${Math.max(0, rect.right - 20)}px`;
    this.pip.style.top = `${Math.max(0, rect.top + 4)}px`;
    this.pip.className = `pip ${state}`;
  }

  hide(): void {
    this.pip.className = 'pip hidden';
  }

  destroy(): void {
    this.host.remove();
  }
}
