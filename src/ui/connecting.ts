import { ConnectError, type ConnectStatus } from '../net/wake';

// What the player sees while the game server is being reached, and when that
// fails. The overlay itself (#connMsg, #connSub, CANCEL) is built by
// enterOnline() in online.ts; these helpers only fill it in.

/** Show a connect status: big line, small line and a progress bar. */
export function renderConnectStatus(s: ConnectStatus) {
  const msg = document.getElementById('connMsg');
  const sub = document.getElementById('connSub');
  if (!msg || !sub) return;
  msg.textContent = s.title;
  sub.textContent = s.detail;
  let bar = document.getElementById('connBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'connBar';
    bar.setAttribute('role', 'progressbar');
    bar.style.cssText = 'width:min(260px,70vw);height:8px;border-radius:4px;background:rgba(255,255,255,.22);overflow:hidden';
    const fill = document.createElement('div');
    fill.style.cssText = 'height:100%;width:0;border-radius:4px;background:#FFD23F;transition:width .5s linear';
    bar.appendChild(fill);
    sub.insertAdjacentElement('afterend', bar);
  }
  (bar.firstElementChild as HTMLElement).style.width = `${Math.round(s.progress * 100)}%`;
  bar.setAttribute('aria-valuenow', String(Math.round(s.progress * 100)));
}

/**
 * A connect attempt failed for real: say why in plain words and offer TRY
 * AGAIN. The card floats over the title screen and never blocks it — tapping
 * anywhere else (for example PLAY OFFLINE) closes it.
 */
export function showConnectFailure(err: unknown, retry: () => void) {
  document.getElementById('connFail')?.remove();
  const e = err instanceof ConnectError ? err : new ConnectError('no-answer', 'Online is unavailable right now.', 'You can still PLAY against bots — or try online again in a minute.');
  const card = document.createElement('div');
  card.id = 'connFail';
  card.setAttribute('role', 'alert');
  card.style.cssText =
    'position:fixed;left:50%;top:max(10px,env(safe-area-inset-top));transform:translateX(-50%);z-index:46;' +
    'width:max-content;max-width:min(420px,92vw);box-sizing:border-box;color:#fff;text-align:center;' +
    'background:rgba(170,40,50,.97);border-radius:14px;padding:12px 14px;font-size:13px;font-weight:700;line-height:1.35;' +
    'box-shadow:0 6px 18px rgba(0,0,0,.45);display:flex;flex-direction:column;gap:8px;align-items:center';
  const title = document.createElement('div');
  title.textContent = `🌐 ${e.message}`;
  const detail = document.createElement('div');
  detail.style.cssText = 'font-weight:500;opacity:.9';
  detail.textContent = e.detail;
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:8px;justify-content:center';
  const again = document.createElement('button');
  again.id = 'connRetry';
  again.textContent = '↻ TRY AGAIN';
  again.style.cssText = 'pointer-events:auto;font-size:13px;padding:8px 14px;min-height:40px';
  const close = document.createElement('button');
  close.id = 'connFailClose';
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Close');
  close.style.cssText = 'pointer-events:auto;font-size:13px;padding:8px 12px;min-height:40px;background:rgba(0,0,0,.28);box-shadow:none';
  row.append(again, close);
  card.append(title, ...(e.detail ? [detail] : []), row);
  document.body.appendChild(card);

  const outside = (ev: Event) => { if (!card.contains(ev.target as Node)) gone(); };
  const gone = () => { card.remove(); document.removeEventListener('pointerdown', outside, true); };
  document.addEventListener('pointerdown', outside, true);
  close.onclick = gone;
  again.onclick = () => { gone(); retry(); };
}
