// "Install app" support: registers the service worker (production, https or
// localhost only). Android Chrome supplies a real install prompt, offered as
// an INSTALL button on the title screen; iOS has none, so there a small
// one-time note explains Share -> Add to Home Screen.

import { store } from '../core/storage';
import { tr } from '../data/i18n';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

let deferred: InstallPromptEvent | null = null;

function standalone(): boolean {
  return matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
}

export function setupInstall() {
  // Everything here is optional: a browser that blocks service workers or
  // storage (private mode, in-app browsers, sandboxed iframes) may throw on
  // access, and that must never stop the game from booting.
  try {
    if (import.meta.env.PROD && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  } catch { /* no offline cache — the game still runs */ }
  let installed = false;
  try { installed = standalone(); } catch { /* treat as a normal browser tab */ }
  if (installed) return;

  // iPadOS calls itself a Mac: a Mac with a touch screen is an iPad.
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (isIOS) { iosTip(); return; }

  const btn = document.createElement('button');
  btn.className = 'alt';
  btn.id = 'installBtn';
  btn.textContent = '📲 INSTALL APP';
  btn.style.display = 'none';
  btn.onclick = async () => {
    if (!deferred) return;
    await deferred.prompt();
    deferred = null;
    btn.style.display = 'none';
  };
  document.getElementById('scrTitle')?.appendChild(btn);

  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    btn.style.display = '';
  });
  addEventListener('appinstalled', () => { btn.style.display = 'none'; });
}

const TIP_KEY = 'a2hsTip';
const TIP_VISITS = 3;

/**
 * iOS has no install prompt, and in Safari the address bar and the toolbar
 * take a fifth of the screen. A small note on the title screen says how to get
 * rid of them (Share -> Add to Home Screen). It goes away for good when it is
 * closed, and by itself after a few visits; it is never shown in the installed
 * app.
 */
function iosTip() {
  const seen = Number(store.get(TIP_KEY) ?? 0) || 0;
  if (seen >= TIP_VISITS) return;
  store.set(TIP_KEY, String(seen + 1));
  const tip = document.createElement('div');
  tip.id = 'iosTip';
  tip.setAttribute('role', 'note');
  // The Share glyph of iOS: a box with an arrow leaving it.
  tip.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3"/><path d="M8 7l4-4 4 4"/><path d="M7 11H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1"/></svg><span></span><button type="button" id="iosTipX" aria-label="Close">✕</button>`;
  tip.querySelector('span')!.textContent = tr('Full screen, no browser bars: tap Share, then “Add to Home Screen”.');
  tip.querySelector('button')!.onclick = () => {
    store.set(TIP_KEY, String(TIP_VISITS));
    tip.remove();
  };
  document.getElementById('scrTitle')?.appendChild(tip);
}
