import { Engine } from './core/engine';
import { Input } from './core/input';
import { SFX } from './core/audio';
import { loadTuning } from './core/tuning';
import { Match } from './game/match';
import { buildScreens, show, hideScreens, showResults } from './ui/screens';
import { retryBrokenImages } from './ui/imgretry';
import { buildOnlineScreens, enterOnline, leaveOnline, offerInviteJoin, showLeaderboard, startPlay, quitOnline } from './ui/online';
import { OfflineParty } from './game/party';
import { setupInstall } from './ui/install';
import { characterVoice } from './core/voice-barks';
import { OnlineMatch } from './net/onlinematch';
import { OnlineHockey } from './net/onlinehockey';
import { OnlineFreeRoam } from './net/onlinefreeroam';
import { resolveServerUrl, foreignServer, useHomeServer } from './net/client';
import type { MatchStartMsg } from './net/protocol';
import type { Hero } from './data/characters';
import { gameById, familyById } from './data/maps';
import { startFpsMeter } from './ui/fps';
import { startTv, tvParam } from './ui/tv';
import { store, DEBUG } from './core/storage';
import { bindInput } from './ui/hud';
import { watchDom, t } from './data/i18n';

// Boot: engine + input + match controller, screen flow, tuning, title.

// Developer tools (saved balance sliders, FPS badge) only exist with ?debug=1,
// so a normal player always gets the shipped balance and a clean screen.
if (DEBUG) {
  loadTuning();
  startFpsMeter();
}

const engine = new Engine();
const input = new Input();
const match = new Match(engine, input);
bindInput(input); // the round action button + JUMP queue their presses here

// In-match tracking so the ✕ button and the phone back button can bail out to
// the menu (a match has no screen of its own to navigate away from).
let inMatch = false;
let matchKind: 'offline' | 'online' | 'party' = 'offline';
// A page reloaded on a match's history entry starts on the title again: drop
// the stale marker so the next match pushes its own entry for ✕ / BACK.
if (history.state?.inMatch) history.replaceState(null, '');
function enterMatch(kind: 'offline' | 'online' | 'party') {
  inMatch = true;
  matchKind = kind;
  // Push a history entry so the browser/phone BACK button pops back to the menu
  // instead of leaving the site. One entry is reused for rematches / the next
  // game of a series, so BACK never needs more than one press per match.
  if (!history.state?.inMatch) history.pushState({ inMatch: true }, '');
}
function quitToMenu() {
  if (!inMatch) return;
  inMatch = false;
  party.stop(); // a party game: the whole party ends with it
  match.stop();
  online?.stop();
  SFX.playMusic('menu');
  if (matchKind === 'online') quitOnline(); // PLAY → title, a friends room → its menu
  else show('scrTitle');
}

// PLAY against bots: the same 5-game party the server runs, on this device (src/game/party.ts).
const party = new OfflineParty(match, {
  gameStarts: () => { hideScreens(); enterMatch('party'); },
  gameEnds: () => { inMatch = false; },
  again: () => startPlay(),
  home: () => { SFX.playMusic('menu'); show('scrTitle'); },
});

// CONNECT TO TV. A phone is rarely the big screen itself: explain first (open the address on the
// TV, scan the code). A tablet, laptop or TV becomes the screen at once.
const smallPhone = () => matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 600;
const connectTv = (explain: boolean) => {
  if (explain && smallPhone()) show('scrTvHow');
  else startTv(onlineHooks, true);
};

retryBrokenImages(); // before any picture is put on the page
buildScreens({
  onPlay: () => startPlay(),
  onTv: connectTv,
  onStart: (sel) => {
    party.stop();
    hideScreens();
    enterMatch('offline');
    match.start({
      hero: sel.hero,
      diff: sel.diff,
      gameId: sel.gameId,
      onFinish: (ranked, subtitle, youWon) => { inMatch = false; showResults(ranked, subtitle, youWon); },
    });
  },
  onShakeChange: (v) => match.setShakeScale(v),
  onQualityChange: (t) => match.setQuality(t),
});

// Online play: sign in once, then quick play or party rooms. The controller
// is picked by the mechanic of the server-chosen game.
let online: OnlineMatch | OnlineHockey | OnlineFreeRoam | null = null;
const onlineHooks = {
  onMatchStart: (m: MatchStartMsg) => {
    party.stop();
    match.stop();
    online?.stop();
    // A TV-mode viewer (youSlot -1) has no quit / back handling: it just watches.
    if (m.youSlot >= 0) enterMatch('online');
    // In a series the per-game result is driven by the server (series screens),
    // so the controller's finish callback just marks the game over.
    const done = () => { inMatch = false; };
    SFX.playMusic(familyById(gameById(m.gameId).familyId).id);
    const mech = gameById(m.gameId).mechanic;
    online =
      mech === 'goal' ? new OnlineHockey(engine, input, done)
      : mech === 'pushout' ? new OnlineMatch(engine, input, done)
      : new OnlineFreeRoam(engine, input, done);
    online.start(m);
    const me = m.players?.[m.youSlot]?.heroKey;
    if (me) characterVoice.spawn(me).catch(() => {});
  },
  // Halt the 3D controller between games / when leaving a series.
  stopMatch: () => { online?.stop(); online = null; inMatch = false; },
  // PLAY found no server: the same party against three bots.
  startOffline: (hero: Hero, rivals: Hero[]) => party.start(hero, rivals),
  stopOffline: () => party.stop(),
};
buildOnlineScreens(onlineHooks);
document.getElementById('onlineBtn')!.addEventListener('click', () => enterOnline());
// TV mode: this screen becomes a big-screen viewer of a party room (src/ui/tv.ts).
document.getElementById('btnTv')?.addEventListener('click', () => connectTv(true));
document.getElementById('boardBtn')!.addEventListener('click', () => showLeaderboard());

// ✕ quit button (shown during matches) + the browser/phone BACK button both
// bail the current match back to the menu. ✕ sits where a thumb can brush it,
// so it asks first: one tap turns it into "LEAVE?" for 3 s, a second tap leaves.
const quitBtn = document.getElementById('quit')!;
let quitAsk = 0;
let quitAsking = false; // its own flag: a timer id is not guaranteed to be truthy
const quitReset = () => {
  clearTimeout(quitAsk);
  quitAsk = 0;
  quitAsking = false;
  quitBtn.classList.remove('ask');
  quitBtn.textContent = '✕';
};
quitBtn.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  if (!inMatch) return;
  if (!quitAsking) {
    quitAsking = true;
    quitBtn.classList.add('ask');
    quitBtn.textContent = t('LEAVE?') + ' ✕';
    quitAsk = window.setTimeout(quitReset, 3000);
    return;
  }
  quitReset();
  history.back(); // pops the pushed state → popstate → quitToMenu
});
addEventListener('popstate', () => {
  quitReset();
  if (inMatch) { quitToMenu(); return; }
  // BACK on a menu (results, series countdown, queue, party…) returns to the
  // title, so the phone BACK button is never a dead key and never a trap.
  party.stop();
  leaveOnline();
  SFX.playMusic('menu');
  show('scrTitle');
});

// Mute toggle.
// In-game speaker button = master (all sound) mute. Persists + syncs the title
// toggles so the two never disagree.
const muteBtn = document.getElementById('mute')!;
SFX.muted = store.get('muteAll') === '1';
muteBtn.textContent = SFX.muted ? '🔇' : '🔊';
muteBtn.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  SFX.muted = !SFX.muted;
  store.set('muteAll', SFX.muted ? '1' : '0');
  muteBtn.textContent = SFX.muted ? '🔇' : '🔊';
  (globalThis as any).__refreshAudioUI?.();
});

// Kick off the menu theme on the first user interaction (also unlocks audio on
// mobile — prime iOS output synchronously in the gesture BEFORE scheduling).
addEventListener('pointerdown', () => { SFX.unlock(); SFX.playMusic('menu'); }, { once: true });

// Menus and HUD text are written in English; this keeps everything that is put
// on screen in the chosen language (a no-op while the language is English).
watchDom(document.body);

document.getElementById('loading')!.style.display = 'none';
show('scrTitle');
(globalThis as Record<string, unknown>).__booted = true; // see the boot-failure fallback in index.html

// An invite / TV-QR link from a static host carries ?server=…; remember it now,
// because offerInviteJoin() cleans the query off the address before the player
// taps JOIN (without this the link's server was silently dropped).
resolveServerUrl();
if (tvParam()) {
  // Opened with ?tv=1 (or ?tv=CODE): go straight to the TV lobby.
  startTv(onlineHooks);
} else {
  warnForeignServer();
  offerInviteJoin();
  setupInstall();
}

// Test/debug handle for the QA harness (scripts/qa) — only with ?debug=1.
if (DEBUG) (globalThis as Record<string, unknown>).__ba = { engine, input, match, party };

/**
 * A link can carry `?server=…` and it is remembered (a static host needs that
 * to find its game server). It used to happen silently, so a "join my party"
 * link could quietly move a friend onto somebody else's server for good. Say so
 * on the title screen, and offer the way back.
 */
function warnForeignServer() {
  const host = foreignServer();
  if (!host) return;
  const b = document.createElement('button');
  b.id = 'serverWarn';
  b.style.cssText = 'background:rgba(170,40,50,.96);color:#fff;border:none;border-radius:12px;padding:9px 12px;margin:0 auto 8px;' +
    'max-width:min(420px,92vw);font-size:12px;font-weight:700;line-height:1.35;cursor:pointer;display:block';
  b.textContent = `⚠ Online play is set to another game server: ${host}. Only use it if you trust who sent the link. Tap here to go back to the normal server.`;
  b.onclick = () => { useHomeServer(); b.remove(); };
  const title = document.getElementById('scrTitle')!;
  title.insertBefore(b, title.querySelector('button'));
}
