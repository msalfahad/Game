import { net } from './client';

// The small connection chip shown during online matches (top-left, under the
// quit button): round-trip time with a colour for quality, "reconnecting" while
// the link is down, and a TV mark when a big screen is attached to the room.
// Styles: the ONLINE block at the end of src/ui/styles.css.

let el: HTMLElement | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let tvOn = false;

function paint() {
  if (!el) return;
  const tv = tvOn ? '📺 ' : '';
  let cls = 'good', text = '';
  if (!net.connected) { cls = 'bad'; text = '📡 reconnecting…'; }
  else if (net.pingMissed >= 2) { cls = 'bad'; text = '📶 weak signal'; }
  else if (net.pingMs > 0) {
    const ms = Math.round(net.pingMs);
    cls = ms < 90 ? 'good' : ms < 180 ? 'ok' : 'bad';
    text = `📶 ${ms} ms`;
  } else if (tvOn) text = 'TV';
  el.className = cls;
  el.textContent = tv + text;
  el.style.display = text || tvOn ? '' : 'none';
}

/** Show / hide the chip. `tv` = a big screen is attached (phones then leave the music to it). */
export function showNetChip(on: boolean, tv = false) {
  tvOn = tv;
  if (!on) {
    if (timer) { clearInterval(timer); timer = null; }
    el?.remove();
    el = null;
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = 'netChip';
    document.body.appendChild(el);
  }
  paint();
  if (!timer) timer = setInterval(paint, 1000);
}
