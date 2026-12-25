import { HEROES, heroImg } from '../data/characters';
import { gameById } from '../data/maps';
import { SFX } from '../core/audio';
import { characterVoice } from '../core/voice-barks';
import { net, resolveServerUrl } from '../net/client';
import { ConnectError } from '../net/wake';
import type {
  MatchStartMsg, PartyResultMsg, ReactionShowMsg, RematchUpdateMsg, RoomUpdateMsg, SeatUpdateMsg, SeriesEndMsg, SeriesNextMsg, WelcomeMsg,
} from '../net/protocol';
import { rankParty } from '../net/protocol';
import { howTo, gameName } from '../data/howto';
import { store } from '../core/storage';
import { refreshViewport } from '../core/viewport';
import { hideScreens } from './screens';
import { startPodium3d, type HeroView } from './charselect3d';
import { danceOf } from '../data/cosmetics';
import { hideOnlineScreens } from './online';
import { drawQr } from './qr';

// TV MODE — "connect my phone to a screen so everyone can see our game".
//
// Open the game on a TV / laptop / tablet with ?tv=1 (or tap WATCH ON TV). The
// big screen signs in to the game server as a VIEWER, opens a party room and
// shows its code + a QR code of the invite link. Phones scan it and play
// exactly as they do online today, on their own screens; the TV renders the
// same match from the server's state with names, a large HUD and the sound.
//
// The TV never takes a seat: it cannot fill the room, be host, or hold up a
// start or a rematch vote. The first phone to join is the host and starts the
// match (Enter / OK on the TV works too). If the TV goes away the players
// simply carry on.
//
// Round 2 — one room for the whole evening: the room keeps its code while a
// series runs and becomes this lobby again afterwards (same code, same QR).
// The TV remembers the code, so a reload or a lost connection re-attaches it to
// the running series instead of opening a new, empty lobby.

export interface TvHooks {
  /** Build + start the 3D controller for this game (same one the phones use). */
  onMatchStart: (m: MatchStartMsg) => void;
  /** Halt the 3D controller (intermission, series end, connection lost). */
  stopMatch: () => void;
}

// The camera now brings the board as close as the screen allows by itself
// (core/camera.ts fits it between the HUD bands, on a TV as on a phone), so a
// viewer needs no extra zoom: asking for less than the board would crop it.
// Kept so the three online controllers still mark their viewer framing.
export function tvZoom(zoom: number): number {
  return zoom;
}

export function isTvMode(): boolean {
  return document.documentElement.classList.contains('tv');
}

/** True when the page address asks for TV mode (?tv=1, or ?tv=CODE to attach to a phone-made room). */
export function tvParam(): string | null {
  const v = new URLSearchParams(location.search).get('tv');
  if (v === null || /^(0|off|false|no)$/i.test(v.trim())) return null;
  return v.trim().toUpperCase() || '1';
}

const TEAM_NAMES = ['TEAM BLUE', 'TEAM RED'];
const TEAM_COLS = ['#4DC3FF', '#FF4D4D'];
const SCREENS = ['scrTv', 'scrTvSeries', 'scrTvResult', 'scrTvOver'];

let hooks: TvHooks;
let started = false;
// Testing hook: when (ms since the page began loading) this screen booted, signed in and got its match.
const times: Record<string, number> = {};
const stamp = (k: string) => { times[k] = Math.round(performance.now()); (window as unknown as { __TV_TIMES?: unknown }).__TV_TIMES = times; };
let room: RoomUpdateMsg | null = null;
let code = ''; // the lobby code this screen is showing ('' = none yet)
let wantCode = ''; // ?tv=CODE: a phone-made room to attach to
let qrFor = '';
let notice = ''; // one-off line above the status ("Everyone left — here is a new code")
let inLobby = false;
let watching = false; // a series is on screen (intermission, match or series end)
const ROOM_KEY = 'ba-tv-room'; // the room this screen is showing, kept across a reload
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
function rememberRoom(c: string) {
  if (c) store.set(ROOM_KEY, JSON.stringify({ code: c, at: Date.now() }));
  else store.remove(ROOM_KEY);
}
function rememberedRoom(): string {
  try {
    const v = JSON.parse(store.get(ROOM_KEY) ?? 'null') as { code?: string; at?: number } | null;
    if (v && typeof v.code === 'string' && /^[A-Z]{4}$/.test(v.code) && Date.now() - Number(v.at ?? 0) < ROOM_TTL_MS) return v.code;
  } catch { /* unreadable: no room */ }
  return '';
}
let seriesPlayers: SeriesNextMsg['players'] = [];
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let wakeLock: { release?: () => Promise<void> } | null = null;

const $ = (id: string) => document.getElementById(id)!;
const heroOf = (key: string) => HEROES.find((h) => h.key === key) ?? HEROES[0];
/** "Zap (bot)" → "ZAP 🤖"; players keep their own name. */
const label = (p: { name: string; bot?: boolean }) => (p.bot ? p.name.replace(/\s*\(bot\)$/i, '') + ' 🤖' : p.name).toUpperCase();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function showTv(id: string | null) {
  hideScreens();
  hideOnlineScreens();
  for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
  inLobby = id === 'scrTv';
  watching = !inLobby;
  document.documentElement.classList.toggle('tvMatch', id === null); // CSS: keep the sound hint clear of the match HUD
}

// --- entry ---------------------------------------------------------------------

/**
 * Switch this page into TV mode. `fromGesture` = called from a click / key
 * press, so sound, full screen and the wake lock can start right away;
 * otherwise (page opened with ?tv=1) they start on the first press.
 */
export function startTv(h: TvHooks, fromGesture = false) {
  if (started) return;
  started = true;
  stamp('boot');
  hooks = h;
  document.documentElement.classList.add('tv');
  const param = tvParam();
  if (param && /^[A-Z]{4}$/.test(param)) wantCode = param;
  // Reloaded (or re-opened) TV: go back to the room it was showing.
  else code = rememberedRoom();
  if (!param) {
    // Entered from the title button: make the address bookmarkable / reload-safe.
    const u = new URL(location.href);
    u.searchParams.set('tv', '1');
    history.replaceState(null, '', u.toString());
  }
  build();
  showTv('scrTv');
  // 4K TVs: the engine caps the canvas at about 1920x1080 in TV mode (see
  // tierSpec in core/engine.ts); the screen size did not change, so ask for the
  // re-read explicitly (a `resize` event with an unchanged size is ignored).
  refreshViewport();
  dispatchEvent(new Event('resize'));

  // The TV owns the lobby / series events on this page (the phone UI in
  // online.ts registered its own handlers at boot; a TV never uses them).
  net.cb.onReady = onReady;
  net.cb.onRoom = onRoom;
  net.cb.onSeriesNext = onSeriesNext;
  net.cb.onMatchStart = onMatchStart;
  net.cb.onSeriesEnd = onSeriesEnd;
  net.cb.onPartyResult = onPartyResult;
  net.cb.onSeat = onSeat;
  // A screen has no seat: the AFK rule and "the others moved on" never concern it.
  net.cb.onAfkWarn = undefined;
  net.cb.onAfkRemoved = undefined;
  net.cb.onSeriesClosed = undefined;
  net.cb.onRematch = onRematch;
  net.cb.onReaction = onReaction;
  net.cb.onTvClosed = () => {
    // Current servers keep the room (its lobby comes back by room:update).
    // An older server closed it for good: open a new one.
    if (net.has('rooms2')) return;
    stopGame();
    notice = 'Everyone left — here is a new code for the next party.';
    openLobby(true);
  };
  net.cb.onDisconnect = () => {
    // socket.io re-connects by itself; onReady then re-attaches to the same room
    // — and to its series, if one is running.
    const was = watching;
    stopGame();
    showTv('scrTv');
    renderPlayers([]);
    notice = '';
    setReady(false); // the code on screen may not be valid when the server is back
    setStatus('CONNECTION LOST', was
      ? 'Reconnecting… the match carries on, on the phones — the TV re-joins it in a moment.'
      : 'Reconnecting to the game server…');
    (window as unknown as { __TV_LOST_AT?: number }).__TV_LOST_AT = Date.now(); // testing hook
  };
  net.cb.onQueue = undefined;

  addEventListener('keydown', onKey);
  const firstGesture = () => { removeEventListener('pointerdown', firstGesture); removeEventListener('keydown', firstGesture); wake(); };
  if (fromGesture) wake();
  else { addEventListener('pointerdown', firstGesture); addEventListener('keydown', firstGesture); $('tvGesture').classList.remove('hidden'); }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
  keepAwake(); // allowed without a press in most browsers; harmless when refused

  connect();
}

function connect() {
  // This page may already be signed in as a player (PLAY ONLINE, then back to the
  // title, then WATCH ON TV): drop that connection, a screen is a viewer only.
  net.socket?.close();
  net.socket = null;
  net.me = null;
  const server = resolveServerUrl();
  if (!server) {
    // No server at all: say so plainly, with a way back — never an empty code and a blank square.
    setOff('ONLINE PLAY IS NOT SWITCHED ON YET', 'The big screen needs the online game server, and it is not running yet.');
    return;
  }
  if (!offShown) setStatus('CONNECTING…', 'Waking the game server — this can take up to a minute.');
  // Still nothing after a few seconds: tell the people in front of the screen, and keep trying behind it.
  clearTimeout(slowTimer);
  slowTimer = setTimeout(() => { if (!net.connected && !room) setOff('THE GAME SERVER IS NOT ANSWERING', 'It may be asleep or switched off. The screen keeps trying…'); }, SLOW_MS);
  // Live status (connecting → waking, seconds so far → signing in) until that panel takes over.
  const onStatus = (st: { title: string; detail: string }) => { if (!offShown && !room) setStatus(st.title, st.detail); };
  net.connect(server, 'TV', { tv: true, onStatus }).then(() => clearTimeout(slowTimer)).catch((e: unknown) => {
    clearTimeout(slowTimer);
    // A refusal (site not allowed, server full) says so; anything else is "not answering".
    const why = e instanceof ConnectError && e.kind !== 'no-answer' ? e.message : 'It may be asleep or switched off.';
    setOff('THE GAME SERVER IS NOT ANSWERING', `${why} The screen keeps trying…`);
    setTimeout(connect, 4000);
  });
}

// --- no server: a friendly panel instead of an empty lobby ------------------------
const SLOW_MS = 6000;
let slowTimer: ReturnType<typeof setTimeout> | undefined;
let offShown = false;
/** Show (or with '' hide) the "online play is not switched on" panel of the TV lobby. */
function setOff(title: string, why = '') {
  offShown = !!title;
  $('tvOff').classList.toggle('hidden', !title);
  $('scrTv').classList.toggle('off', !!title);
  if (!title) return;
  $('tvOffTitle').textContent = title;
  $('tvOffWhy').textContent = why;
  setStatus('');
  (window as unknown as { __TV_OFF?: string }).__TV_OFF = title; // testing hook
}
/** The QR square, the code and the seats only show once there is a room to join. */
function setReady(on: boolean) {
  $('scrTv').classList.toggle('ready', on);
  if (on) setOff('');
}

/** First press on the TV: sound on, full screen, keep the screen awake. */
function wake() {
  $('tvGesture').classList.add('hidden');
  SFX.unlock();
  SFX.playMusic('menu');
  keepAwake();
  const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  try {
    if (!document.fullscreenElement) {
      if (root.requestFullscreen) root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      else root.webkitRequestFullscreen?.();
    }
  } catch { /* not allowed here (iframe, old TV browser) — the page still works windowed */ }
}

async function keepAwake() {
  try {
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock;
    if (wl && document.visibilityState === 'visible') wakeLock = await wl.request('screen');
  } catch { wakeLock = null; /* plain http or unsupported: the TV's own screen-saver setting applies */ }
  (window as unknown as { __TV_WAKELOCK?: boolean }).__TV_WAKELOCK = !!wakeLock;
}

function onKey(e: KeyboardEvent) {
  if (e.repeat) return;
  if ((e.key === 'Enter' || e.key === ' ') && inLobby && room && room.phase !== 'series' && room.players.length >= 1) {
    e.preventDefault();
    net.startRoom();
  } else if (e.key === 'm' || e.key === 'M') {
    SFX.muted = !SFX.muted;
    $('tvMuted').classList.toggle('hidden', !SFX.muted);
  } else if (e.key === 'Escape' && inLobby && !document.fullscreenElement) {
    exitTv();
  }
}

function exitTv() {
  rememberRoom('');
  const u = new URL(location.href);
  u.searchParams.delete('tv');
  location.href = u.toString(); // a clean reload is the simplest way back to the normal game
}

// --- DOM -----------------------------------------------------------------------

function build() {
  const wrap = el('div');
  wrap.id = 'tvRoot';
  wrap.innerHTML = `
  <div id="scrTv" class="screen tvScreen hidden">
    <div class="tvTop"><div class="tvLogo">BASH ARENA</div><div class="tvBadge">📺 TV MODE</div></div>
    <div class="tvMain">
      <div class="tvQrBox"><canvas id="tvQr" width="8" height="8"></canvas></div>
      <div class="tvJoin">
        <div class="tvJoinH">JOIN ON YOUR PHONE</div>
        <div class="tvStep"><b>1</b><span>Point your phone camera at the square code</span></div>
        <div class="tvStep"><b>2</b><span>or open <u id="tvHost" data-noi18n></u> → PLAY WITH FRIENDS → JOIN PARTY and type</span></div>
        <div id="tvCode" class="tvCode" data-noi18n>· · · ·</div>
      </div>
    </div>
    <div id="tvOff" class="tvOff hidden">
      <div class="tvOffIc" aria-hidden="true">📡</div>
      <div id="tvOffTitle" class="tvOffTitle"></div>
      <div id="tvOffWhy" class="tvOffText"></div>
      <div class="tvOffText">You can still play on a phone: tap PLAY for a party of 5 games against bots.</div>
      <button id="tvOffBack" class="tvOffBack">◀ BACK</button>
    </div>
    <div id="tvPlayers" class="tvPlayers"></div>
    <div id="tvNotice" class="tvNotice"></div>
    <div id="tvStatus" class="tvStatus"></div>
    <div id="tvHint" class="tvHint"></div>
    <button id="tvExit" class="tvExit" title="Leave TV mode">✕ EXIT TV MODE</button>
  </div>

  <div id="scrTvSeries" class="screen tvScreen hidden">
    <div id="tvSerTitle" class="tvSerTitle">GAME 1 OF 5</div>
    <div class="tvSerGame"><span id="tvSerIcon" class="tvSerIcon"></span><span id="tvSerName" class="tvSerName" data-noi18n></span></div>
    <div id="tvSerHow" class="tvSerHow" data-noi18n></div>
    <div id="tvSerScore" class="tvScoreRow"></div>
    <div id="tvSerLast" class="tvSerLast"></div>
    <div id="tvSerCount" class="tvSerCount">5</div>
  </div>

  <div id="scrTvResult" class="screen tvScreen tvResult hidden">
    <div class="tvResTop"><span id="tvResNum" class="tvSerTitle">GAME 1 OF 5</span><span id="tvResName" class="tvResName" data-noi18n></span></div>
    <div id="tvResRows" class="tvResRows"></div>
  </div>

  <div id="scrTvOver" class="screen tvScreen hidden">
    <div id="tvOverTitle" class="tvOverTitle">PARTY OVER</div>
    <div id="tvOverSub" class="tvSerBlurb"></div>
    <div id="tvPodium" class="tvPodium"></div>
    <div id="tvOverList" class="tvOverList"></div>
    <div id="tvRematch" class="tvStatus"></div>
    <div id="tvOverHint" class="tvHint">Tap 🔁 PLAY AGAIN on your phones — everyone still playing must tap it. The TV follows along.</div>
  </div>

  <div id="tvGesture" class="hidden">🔊 Click or press OK once for sound and full screen</div>
  <div id="tvMuted" class="hidden">🔇 MUTED · press M</div>
  <div id="tvPops"></div>`;
  document.getElementById('screens')!.appendChild(wrap);
  $('tvExit').addEventListener('click', exitTv);
  $('tvOffBack').addEventListener('click', exitTv);
  $('tvMuted').classList.toggle('hidden', !SFX.muted);
  renderPlayers([]);
}

function setStatus(big: string, small = '') {
  $('tvNotice').textContent = notice;
  $('tvStatus').textContent = big;
  $('tvHint').textContent = small;
}

// --- lobby ---------------------------------------------------------------------

function onReady(w: WelcomeMsg) {
  stamp('ready');
  if (!w.features?.includes('tv')) {
    setStatus('THIS GAME SERVER IS TOO OLD FOR TV MODE', 'Update the game server, then reload this page. Phones can still play online without the TV.');
    return;
  }
  openLobby(false);
}

/**
 * Attach to the room this screen was showing — it keeps its code all evening,
 * through its series and for a while even when everybody dropped — else open a
 * new one. If that room's series is running, the server puts the TV straight
 * back into it (countdown, match or results): those messages paint the screen.
 */
async function openLobby(fresh: boolean) {
  stopGame();
  const reuse = fresh ? '' : wantCode || code;
  room = null;
  showTv('scrTv');
  if (reuse) {
    setStatus('RE-JOINING ROOM ' + reuse.split('').join(' ') + '…');
    const ack = await net.watchRoom(reuse);
    if (ack.ok && ack.code) { // room:update (and the series messages, when live) fill the screen
      code = ack.code;
      rememberRoom(code);
      (window as unknown as { __TV_REJOINED?: { at: number; live: boolean } }).__TV_REJOINED = { at: Date.now(), live: !!ack.live }; // testing hook
      return;
    }
    if (wantCode) notice = `Room ${wantCode} was not found — here is a new one.`;
    wantCode = '';
  }
  const c = await net.createTvRoom();
  if (!c) {
    setStatus('COULD NOT OPEN A ROOM', 'The game server did not answer. Trying again…');
    setTimeout(() => { if (net.connected && !room && inLobby) openLobby(true); }, 4000);
    return;
  }
  code = c;
  rememberRoom(c);
  // Normally room:update has already painted the lobby; cover the case it has not yet.
  if (!room) renderLobby({ code: c, mode: 'ffa', gameId: 'random', players: [], tv: 1 });
}

/** The link phones open: this page's address + the room, + the server when the page is on a static host. */
export function tvInviteUrl(roomCode: string): string {
  const server = resolveServerUrl();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  // Opened as http://localhost:PORT on the machine that runs the server: a phone
  // cannot open "localhost", so use the home-network address the server reported.
  const lan = local && server === location.origin ? net.me?.lanUrl : undefined;
  const u = new URL(location.pathname, lan ?? location.origin);
  u.searchParams.set('room', roomCode);
  const baked = import.meta.env.VITE_SERVER_URL?.replace(/\/$/, '');
  if (server && server !== location.origin && server !== baked) u.searchParams.set('server', server);
  return u.toString();
}

function onRoom(m: RoomUpdateMsg) {
  const known = new Set((room?.players ?? []).map((p) => p.name));
  const joined = room ? m.players.filter((p) => !known.has(p.name)) : [];
  const first = !room;
  room = m;
  code = m.code;
  rememberRoom(code);
  if (joined.length || (first && m.players.length && !watching)) SFX.gem(); // someone joined
  if (watching && m.phase === 'series') {
    // LATE JOIN: someone scanned the code while a game is on screen. Welcome
    // them on the TV; the server seats them (a bot's seat) at the next game.
    for (const p of joined) pop(`📲 ${p.name.toUpperCase()} JOINED — IN FROM THE NEXT GAME`, heroOf(p.heroKey).col);
    renderLobby(m); // keep the (hidden) lobby current
    return;
  }
  if (watching && m.phase === 'lobby') {
    // The series is over and the room is a lobby again: same code, same QR.
    stopGame();
    notice = m.players.length
      ? 'Same room, same code — press START for another party. Friends can still join.'
      : 'Everyone left — the same code still works for the next party.';
    showTv('scrTv');
  }
  renderLobby(m);
}

function renderLobby(m: RoomUpdateMsg) {
  setReady(true);
  $('tvCode').textContent = m.code.split('').join(' ');
  const url = tvInviteUrl(m.code);
  if (url !== qrFor) {
    qrFor = url;
    try { drawQr($('tvQr') as HTMLCanvasElement, url, 640); } catch { /* absurdly long address: the code still works */ }
    const u = new URL(url);
    $('tvHost').textContent = u.host + (u.pathname === '/' ? '' : u.pathname.replace(/\/$/, ''));
    (window as unknown as { __TV_INVITE?: string }).__TV_INVITE = url; // testing hook
  }
  renderPlayers(m.players, m.mode === '2v2');
  const host = m.players.find((p) => p.host);
  if (m.phase === 'series') {
    // Attached while the room's series is between two screens: the next one follows by itself.
    setStatus('A PARTY IS BEING PLAYED', 'The TV joins in at the next screen…');
  } else if (!m.players.length) {
    setStatus('WAITING FOR PLAYERS…', 'First player in is the host — press START on your phone. Empty seats are played by bots.');
  } else {
    if (/not found|new code/.test(notice)) notice = '';
    setStatus(
      `${(host?.name ?? 'HOST').toUpperCase()} IS THE HOST — PRESS START ON YOUR PHONE`,
      `or press ENTER / OK on this screen · ${m.players.length} of 4 in${m.mode === '2v2' ? ' · 2 VS 2' : ''} · empty seats are played by bots`,
    );
  }
}

function renderPlayers(players: RoomUpdateMsg['players'], teams = false) {
  const row = $('tvPlayers');
  row.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const p = players[i];
    const card = el('div', 'tvCard' + (p ? '' : ' empty'));
    if (p) {
      const h = heroOf(p.heroKey);
      const img = el('img');
      img.src = heroImg(h);
      img.alt = '';
      const nm = el('div', 'tvCardName', p.name.toUpperCase() + (p.host ? ' 👑' : ''));
      nm.style.color = h.col;
      const hero = el('div', 'tvCardHero', h.name + (teams ? ' · ' + TEAM_NAMES[p.team % 2] : ''));
      card.style.borderColor = teams ? TEAM_COLS[p.team % 2] : h.col;
      card.append(img, nm, hero);
    } else {
      card.append(el('div', 'tvCardPlus', '+'), el('div', 'tvCardHero', 'scan to join'));
    }
    row.appendChild(card);
  }
}

// --- series --------------------------------------------------------------------

function stopGame() {
  hooks.stopMatch();
  stopCountdown();
}

function stopCountdown() {
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
}

function scoreRow(target: HTMLElement, mode: string, score: number[], players: SeriesNextMsg['players']) {
  target.innerHTML = '';
  if (mode === '2v2') {
    for (const t of [0, 1]) {
      const chip = el('div', 'tvScore team');
      chip.style.borderColor = TEAM_COLS[t];
      const who = el('div', 'tvScoreName', TEAM_NAMES[t]);
      who.style.color = TEAM_COLS[t];
      const sub = el('div', 'tvCardHero', players.filter((p) => p.team === t).map(label).join(' + '));
      chip.append(who, sub, el('div', 'tvScoreWins', String(score[t] ?? 0)));
      target.appendChild(chip);
    }
    return;
  }
  players.forEach((p, i) => {
    const h = heroOf(p.heroKey);
    const chip = el('div', 'tvScore');
    chip.style.borderColor = h.col;
    const img = el('img');
    img.src = heroImg(h);
    img.alt = '';
    const who = el('div', 'tvScoreName', label(p));
    who.style.color = h.col;
    who.dir = 'auto';
    chip.append(img, who, el('div', 'tvScoreWins', String(score[i] ?? 0)));
    if (p.bot && p.forName) chip.appendChild(forLine(p.forName));
    target.appendChild(chip);
  });
}

/** "playing for SARA" under a bot that took over a human's seat. */
function forLine(name: string): HTMLElement {
  const d = el('div', 'tvFor');
  const who = el('b', '', name.toUpperCase());
  who.dir = 'auto';
  d.append(el('span', '', 'playing for'), ' ', who);
  return d;
}

/** The HOW TO PLAY card before each game: number, game, goal / win / tip, the standings and a countdown. */
function onSeriesNext(m: SeriesNextMsg) {
  stopGame(); // halt the just-finished game's 3D during the countdown
  notice = '';
  seriesPlayers = m.players;
  const def = gameById(m.nextGameId);
  const h = howTo(def.id);
  $('tvSerTitle').textContent = `GAME ${m.gameNum} OF ${m.ofN}`;
  $('tvSerTitle').classList.toggle('hidden', m.ofN <= 1);
  $('tvSerIcon').textContent = def.icon;
  $('tvSerName').textContent = gameName(def.id, def.name).toUpperCase();
  const how = $('tvSerHow');
  how.innerHTML = '';
  for (const [ic, text] of [['🎯', h.goal], ['🏆', h.win], ['💡', h.tip]] as const) {
    const line = el('div', 'tvHowLine');
    line.append(el('span', 'tvHowIc', ic), el('span', '', text));
    how.appendChild(line);
  }
  // The standings so far, best first (2 v 2: the two teams).
  const points = m.points ?? m.score;
  if (m.mode === '2v2' || m.gameNum <= 1) scoreRow($('tvSerScore'), m.mode, points, m.players);
  else {
    const order = rankParty(points, m.score, (m.lastRanking ?? []).map((r) => r.slot));
    scoreRow($('tvSerScore'), m.mode, order.map((i) => points[i]), order.map((i) => m.players[i]));
  }
  $('tvSerLast').textContent = m.gameNum > 1 ? 'Points so far' : 'Get ready…';
  let n = Math.max(1, Math.round(m.inSec));
  const cnt = $('tvSerCount');
  cnt.textContent = String(n);
  countdownTimer = setInterval(() => {
    n -= 1;
    cnt.textContent = n > 0 ? String(n) : 'GO!';
    if (n > 0) SFX.countdown();
    if (n <= 0) stopCountdown();
  }, 1000);
  showTv('scrTvSeries');
}

/** The quick result after each game, over the victory parade: who finished where and the points it paid. */
function onPartyResult(m: PartyResultMsg) {
  stopCountdown();
  seriesPlayers = m.players;
  const def = gameById(m.gameId);
  $('tvResNum').textContent = `GAME ${m.gameNum} OF ${m.ofN}`;
  $('tvResNum').classList.toggle('hidden', m.ofN <= 1);
  $('tvResName').textContent = `${def.icon} ${gameName(def.id, def.name).toUpperCase()}`;
  const rows = $('tvResRows');
  rows.innerHTML = '';
  m.ranking.forEach((r, i) => {
    const h = heroOf(r.heroKey);
    const p = m.players[r.slot];
    const place = m.mode === '2v2' ? (r.team === m.winnerTeam ? 0 : 1) : i;
    const row = el('div', 'tvOverRow' + (place === 0 ? ' first' : ''));
    row.style.setProperty('--i', String(i));
    const img = el('img');
    img.src = heroImg(h);
    img.alt = '';
    const nm = el('div', 'tvOverName');
    const who = el('span', '', label({ name: r.name, bot: p?.bot }));
    who.dir = 'auto';
    nm.append(`${place + 1}. `, who);
    nm.style.color = m.mode === '2v2' ? TEAM_COLS[r.team % 2] : h.col;
    row.append(img, nm);
    if (p?.bot && p.forName) row.appendChild(forLine(p.forName));
    const pts = el('div', 'tvOverWins', `+${r.pts}`);
    pts.dir = 'ltr';
    row.appendChild(pts);
    rows.appendChild(row);
  });
  showTv('scrTvResult');
}

/** A seat changed hands while the party runs: say it once on the big screen. */
function onSeat(m: SeatUpdateMsg) {
  seriesPlayers = m.players;
  const who = m.name.toUpperCase();
  const col = heroOf(m.players[m.slot]?.heroKey ?? '').col;
  if (m.kind === 'afk') pop(`🤖 A BOT NOW PLAYS FOR ${who}`, col);
  else if (m.kind === 'away') pop(`📡 ${who} LOST THE CONNECTION — A BOT FILLS IN`, col);
  else if (m.kind === 'back') pop(`👋 ${who} IS BACK`, col);
  else if (m.kind === 'left') pop(`🚪 ${who} LEFT — A BOT PLAYS ON`, col);
}

function onMatchStart(m: MatchStartMsg) {
  stamp('start');
  stopCountdown();
  seriesPlayers = m.players; // (a TV that attached mid-game never saw the series:next)
  showTv(null);
  hooks.onMatchStart(m);
  // Names on the score cards: the phones show "you", a room full of people needs names.
  document.querySelectorAll('#hudHeads .head').forEach((head, i) => {
    const p = m.players[i];
    if (!p || head.querySelector('.nm')) return;
    const nm = el('div', 'nm', label(p));
    nm.style.color = heroOf(p.heroKey).col;
    head.insertBefore(nm, head.querySelector('.sc'));
  });
  // The TV is the room's speakers: one of the real players shouts the opener.
  const humans = m.players.filter((p) => !p.bot);
  const who = humans[Math.floor(Math.random() * humans.length)];
  if (who) characterVoice.spawn(who.heroKey).catch(() => {});
}

/** The final podium: top 3 by total points on the steps, 4th below. */
function onSeriesEnd(m: SeriesEndMsg) {
  stopGame();
  seriesPlayers = m.players;
  const teams = m.mode === '2v2';
  // The server sends the standings best first (points, then 1st places, then the last game).
  const ranked = m.points ? m.standings : [...m.standings].sort((a, b) => b.wins - a.wins);
  const ptsOf = (r: (typeof ranked)[0]) => r.points ?? (teams ? m.score[r.team] : r.wins) ?? 0;
  const top = ranked[0];
  const title = $('tvOverTitle');
  if (teams) {
    title.textContent = `🏆 ${TEAM_NAMES[m.winnerTeam] ?? 'TEAM'} WIN THE PARTY!`;
    title.style.color = TEAM_COLS[m.winnerTeam] ?? '';
    const p = m.points ?? m.score;
    $('tvOverSub').textContent = `Final: BLUE ${p[0]} – ${p[1]} RED`;
  } else {
    const bot = m.players[top?.slot ?? 0]?.bot;
    title.textContent = top ? `🏆 ${label({ name: top.name, bot })} WINS THE PARTY!` : 'PARTY OVER';
    title.style.color = top ? heroOf(top.heroKey).col : '';
    $('tvOverSub').textContent = (m.games ?? 5) > 1 ? `${m.games ?? 5} games played` : 'Game over';
  }
  // The steps: 2nd, 1st, 3rd — gold in the middle.
  const pod = $('tvPodium');
  pod.innerHTML = '';
  pod.classList.toggle('hidden', teams);
  const live: HeroView[] = [];
  if (!teams) {
    for (const i of [1, 0, 2]) {
      const r = ranked[i];
      if (!r) continue;
      const h = heroOf(r.heroKey);
      const col = el('div', `tvPodCol tvPod${i + 1}`);
      const img = el('img');
      img.src = heroImg(h);
      img.alt = '';
      const step = el('div', 'tvPodStep');
      const nm = el('span', 'tvPodName', label({ name: r.name, bot: m.players[r.slot]?.bot }));
      nm.style.color = h.col;
      nm.dir = 'auto';
      const pts = el('em', '', `${ptsOf(r)} pts`);
      step.append(el('b', '', ['🥇', '🥈', '🥉'][i]), nm, pts);
      const p = m.players[r.slot];
      if (p?.bot && p.forName) step.appendChild(forLine(p.forName));
      col.append(img, step);
      pod.appendChild(col);
      // The winner dances the same dance as on every phone; the others clap (the last of three slumps).
      live.push({ key: h.key, el: img, pose: i === 0 ? 'cheer' : i === ranked.length - 1 ? 'defeat' : 'clap', pad: i === 0 ? 1.28 : 1.14, dance: i === 0 ? danceOf(h.key, p?.dance) : undefined });
    }
  }
  const list = $('tvOverList');
  list.innerHTML = '';
  (teams ? ranked : ranked.slice(3)).forEach((r, k) => {
    const i = teams ? k : k + 3;
    const h = heroOf(r.heroKey);
    const row = el('div', 'tvOverRow' + (teams && r.team === m.winnerTeam ? ' first' : ''));
    const img = el('img');
    img.src = heroImg(h);
    img.alt = '';
    const nm = el('div', 'tvOverName');
    const who = el('span', '', label({ name: r.name, bot: m.players[r.slot]?.bot }));
    who.dir = 'auto';
    nm.append(teams ? '' : `${i + 1}. `, who);
    nm.style.color = h.col;
    row.append(img, nm);
    if (teams) {
      const team = el('div', 'tvCardHero', TEAM_NAMES[r.team % 2]);
      team.style.color = TEAM_COLS[r.team % 2];
      row.appendChild(team);
    }
    row.appendChild(el('div', 'tvOverWins', `${ptsOf(r)} pts`));
    list.appendChild(row);
  });
  const humans = m.players.filter((p) => !p.bot).length;
  $('tvRematch').textContent = `PLAY AGAIN? 0 / ${Math.max(1, humans)} READY`;
  $('tvOverHint').textContent = m.room
    ? `Tap 🔁 PLAY AGAIN on your phones — or this room (${m.room}) is back in its lobby in ${m.lobbyInSec ?? 30} s. Same code all evening.`
    : 'Tap 🔁 PLAY AGAIN on your phones — everyone still playing must tap it. The TV follows along.';
  if (top) characterVoice.victory(top.heroKey).catch(() => {});
  SFX.playMusic('menu');
  showTv('scrTvOver');
  // After showTv(): live posed 3D heroes take over from the still pictures once their models are ready.
  if (live.length) startPodium3d(live);
}

function onRematch(m: RematchUpdateMsg) {
  $('tvRematch').textContent = `PLAY AGAIN? ${m.votedSlots.length} / ${Math.max(1, m.humanSlots.length)} READY`;
}

function onReaction(m: ReactionShowMsg) {
  const who = seriesPlayers[m.slot];
  pop(`${m.emoji} ${who ? label(who) : ''}`.trim(), who ? heroOf(who.heroKey).col : '', 12 + Math.random() * 70);
}

/** A big floating line over whatever is on screen (reactions, "DAD JOINED"). */
function pop(text: string, col = '', leftPct = 8) {
  const d = el('div', 'tvPop', text);
  if (col) d.style.color = col;
  d.style.left = leftPct + '%';
  $('tvPops').appendChild(d);
  requestAnimationFrame(() => d.classList.add('go'));
  setTimeout(() => d.remove(), 2400);
}
