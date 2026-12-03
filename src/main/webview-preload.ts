import { ipcRenderer } from 'electron';

/**
 * Locked-down guest preload for the embedded In-App Browser <webview>.
 * Exposes ZERO Node/Electron APIs to web pages — only intercepts hardware Mouse4 (Back)
 * and Mouse5 (Forward) thumb buttons inside the guest viewport and forwards them to
 * main's smart history navigator.
 */
let lastNavAt = 0;

function sendNav(direction: 'back' | 'forward'): void {
  const now = Date.now();
  if (now - lastNavAt < 180) return;
  lastNavAt = now;
  ipcRenderer.send('browser:guest-nav', direction);
}

interface GuestMouseEvent {
  button: number;
  preventDefault(): void;
}

interface GuestWindowLike {
  addEventListener?: (
    type: string,
    listener: (e: GuestMouseEvent) => void,
    useCapture?: boolean
  ) => void;
}

const guestWindow = globalThis as unknown as GuestWindowLike;

if (typeof guestWindow.addEventListener === 'function') {
  guestWindow.addEventListener(
    'mousedown',
    (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    },
    true
  );

  guestWindow.addEventListener(
    'mouseup',
    (e) => {
      if (e.button === 3) {
        e.preventDefault();
        sendNav('back');
      } else if (e.button === 4) {
        e.preventDefault();
        sendNav('forward');
      }
    },
    true
  );

  guestWindow.addEventListener(
    'auxclick',
    (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    },
    true
  );
}
