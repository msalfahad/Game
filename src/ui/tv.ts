import { HEROES, heroImg } from '../data/characters';
import { gameById } from '../data/maps';
import { SFX } from '../core/audio';
import { characterVoice } from '../core/voice-barks';
import { net, resolveServerUrl } from '../net/client';
import { ConnectError } from '../net/wake';
import type {
  MatchStartMsg, ReactionShowMsg, RematchUpdateMsg, RoomUpdateMsg, SeriesEndMsg, SeriesNextMsg, WelcomeMsg,
} from '../net/protocol';
import { hideScreens } from './screens';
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
// simply carry on; if every player leaves, the TV opens a fresh lobby.

export interface TvHooks {
  /** Build + start the 3D controller for this game (same one the phones use). */
  onMatchStart: (m: MatchStartMsg) => void;
  /** Halt the 3D controller (intermission, series end, connection lost). */
  stopMatch: () => void;
}

// Landscape big screens have room to spare around the arena, so the TV camera
// sits closer than a phone's. Used by the three online controllers for a viewer.
const TV_ZOOM = 0.76;
export function tvZoom(zoom: number): number {
  return innerWidth / innerHeight >= 1.3 ? zoom * TV_ZOOM : zoom;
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
const SCREENS = ['scrTv', 'scrTvSeries', 'scrTvOver'];

let hooks: TvHooks;
let started = false;
let room: RoomUpdateMsg | null = null;
let code = ''; // the lobby code this screen is showing ('' = none yet)
let wantCode = ''; // ?tv=CODE: a phone-made room to attach to
let qrFor = '';
let notice = ''; // one-off line above the status ("Everyone left — here is a new code")
let inLobby = false;
let watching = false; // a series is on screen (intermission, match or series end)
let lostWhileWatching = false;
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
  hooks = h;
  document.documentElement.classList.add('tv');
  const param = tvParam();
  if (param && /^[A-Z]{4}$/.test(param)) wantCode = param;
  if (!param) {
    // Entered from the title button: make the address bookmarkable / reload-safe.
    const u = new URL(location.href);
    u.searchParams.set('tv', '1');
    history.replaceState(null, '', u.toString());
  }
  build();
  showTv('scrTv');

  // The TV owns the lobby / series events on this page (the phone UI in
  // online.ts registered its own handlers at boot; a TV never uses them).
  net.cb.onReady = onReady;
  net.cb.onRoom = onRoom;
  net.cb.onSeriesNext = onSeriesNext;
  net.cb.onMatchStart = onMatchStart;
  net.cb.onSeriesEnd = onSeriesEnd;
  net.cb.onRematch = onRematch;
  net.cb.onReaction = onReaction;
  net.cb.onTvClosed = () => { stopGame(); notice = 'Everyone left — here is a new code for the next party.'; openLobby(true); };
  net.cb.onDisconnect = () => {
    // socket.io re-connects by itself; onReady then opens a lobby again.
    lostWhileWatching = watching;
    stopGame();
    showTv('scrTv');
    renderPlayers([]);
    notice = '';
    setStatus('CONNECTION LOST', 'Reconnecting to the game server… (a match in progress carries on, on the phones)');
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
  setStatus('CONNECTING…', 'Waking the game server — this can take up to a minute.');
  const server = resolveServerUrl();
  if (!server) {
    setStatus('NO GAME SERVER SET', 'TV mode needs the online game server. Add ?tv=1&server=https://your-server to the address of this page.');
    return;
  }
  net.connect(server, 'TV', { tv: true, onStatus: (st) => setStatus(st.title, st.detail) }).catch((e: unknown) => {
    // A refusal (site not allowed, server full) says so; anything else is "not answering".
    const why = e instanceof ConnectError && e.kind !== 'no-answer' ? `${e.message} ` : '';
    setStatus('GAME SERVER NOT ANSWERING', `${why}Trying again in a few seconds…`);
    setTimeout(connect, 4000);
  });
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
  if ((e.key === 'Enter' || e.key === ' ') && inLobby && room && room.players.length >= 1) {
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
        <div class="tvStep"><b>2</b><span>or open <u id="tvHost"></u> → PLAY ONLINE → JOIN PARTY and type</span></div>
        <div id="tvCode" class="tvCode">· · · ·</div>
      </div>
    </div>
    <div id="tvPlayers" class="tvPlayers"></div>
    <div id="tvNotice" class="tvNotice"></div>
    <div id="tvStatus" class="tvStatus"></div>
    <div id="tvHint" class="tvHint"></div>
    <button id="tvExit" class="tvExit" title="Leave TV mode">✕ EXIT TV MODE</button>
  </div>

  <div id="scrTvSeries" class="screen tvScreen hidden">
    <div id="tvSerTitle" class="tvSerTitle">GAME 1 / 5</div>
    <div class="tvSerGame"><span id="tvSerIcon" class="tvSerIcon"></span><span id="tvSerName" class="tvSerName"></span></div>
    <div id="tvSerBlurb" class="tvSerBlurb"></div>
    <div id="tvSerScore" class="tvScoreRow"></div>
    <div id="tvSerLast" class="tvSerLast"></div>
    <div id="tvSerCount" class="tvSerCount">5</div>
  </div>

  <div id="scrTvOver" class="screen tvScreen hidden">
    <div id="tvOverTitle" class="tvOverTitle">SERIES OVER</div>
    <div id="tvOverSub" class="tvSerBlurb"></div>
    <div id="tvOverList" class="tvOverList"></div>
    <div id="tvRematch" class="tvStatus"></div>
    <div class="tvHint">Tap 🔁 REMATCH on your phones — everyone still playing must accept. The TV follows along.</div>
  </div>

  <div id="tvGesture" class="hidden">🔊 Click or press OK once for sound and full screen</div>
  <div id="tvMuted" class="hidden">🔇 MUTED · press M</div>
  <div id="tvPops"></div>`;
  document.getElementById('screens')!.appendChild(wrap);
  $('tvExit').addEventListener('click', exitTv);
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
  if (!w.features?.includes('tv')) {
    setStatus('THIS GAME SERVER IS TOO OLD FOR TV MODE', 'Update the game server, then reload this page. Phones can still play online without the TV.');
    return;
  }
  if (lostWhileWatching) {
    // The series this screen was showing cannot be re-joined yet (round 2).
    lostWhileWatching = false;
    code = '';
    notice = 'The TV lost its connection — the match carries on, on the phones. Scan this new code for the next party.';
  }
  openLobby(false);
}

/** Attach to the room we were showing (it survives while phones are in it), else open a new one. */
async function openLobby(fresh: boolean) {
  stopGame();
  const reuse = fresh ? '' : wantCode || code;
  room = null;
  showTv('scrTv');
  if (reuse) {
    const ack = await net.watchRoom(reuse);
    if (ack.ok && ack.code) { code = ack.code; return; } // room:update fills the screen
    if (wantCode) notice = `Room ${wantCode} was not found (or already started) — here is a new one.`;
    wantCode = '';
  }
  const c = await net.createTvRoom();
  if (!c) {
    setStatus('COULD NOT OPEN A ROOM', 'The game server did not answer. Trying again…');
    setTimeout(() => { if (net.connected && !room && inLobby) openLobby(true); }, 4000);
    return;
  }
  code = c;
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
  const before = room?.players.length ?? 0;
  room = m;
  code = m.code;
  if (m.players.length > before) SFX.gem(); // someone joined
  renderLobby(m);
}

function renderLobby(m: RoomUpdateMsg) {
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
  if (!m.players.length) {
    setStatus('WAITING FOR PLAYERS…', 'First player in is the host — press START on your phone. Empty seats are played by bots.');
  } else {
    notice = '';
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
      chip.append(who, sub, el('div', 'tvScoreWins', `${score[t] ?? 0} 🏆`));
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
    chip.append(img, who, el('div', 'tvScoreWins', `${score[i] ?? 0} 🏆`));
    target.appendChild(chip);
  });
}

function onSeriesNext(m: SeriesNextMsg) {
  stopGame(); // halt the just-finished game's 3D during the countdown
  room = null;
  seriesPlayers = m.players;
  const def = gameById(m.nextGameId);
  $('tvSerTitle').textContent = `GAME ${m.gameNum} / ${m.ofN} · FIRST TO 3 WINS`;
  $('tvSerIcon').textContent = def.icon;
  $('tvSerName').textContent = def.name.toUpperCase();
  $('tvSerBlurb').textContent = def.blurb;
  scoreRow($('tvSerScore'), m.mode, m.score, m.players);
  $('tvSerLast').textContent = m.lastRanking?.length
    ? (m.mode === '2v2' ? `${TEAM_NAMES[m.lastWinnerTeam ?? 0]} took the last game.` : `${m.lastRanking[0].name} won the last game.`)
    : 'Get ready…';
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

function onMatchStart(m: MatchStartMsg) {
  stopCountdown();
  room = null;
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

function onSeriesEnd(m: SeriesEndMsg) {
  stopGame();
  seriesPlayers = m.players;
  const ranked = [...m.standings].sort((a, b) => b.wins - a.wins);
  const top = ranked[0];
  const title = $('tvOverTitle');
  if (m.mode === '2v2') {
    title.textContent = `🏆 ${TEAM_NAMES[m.winnerTeam] ?? 'TEAM'} WIN THE SERIES!`;
    title.style.color = TEAM_COLS[m.winnerTeam] ?? '';
    $('tvOverSub').textContent = `Final: BLUE ${m.score[0]} – ${m.score[1]} RED`;
  } else {
    const bot = m.players[top?.slot ?? 0]?.bot;
    title.textContent = top ? `🏆 ${label({ name: top.name, bot })} WINS THE SERIES!` : 'SERIES OVER';
    title.style.color = top ? heroOf(top.heroKey).col : '';
    $('tvOverSub').textContent = 'Best of 5 complete.';
  }
  const list = $('tvOverList');
  list.innerHTML = '';
  ranked.forEach((r, i) => {
    const h = heroOf(r.heroKey);
    const row = el('div', 'tvOverRow' + (i === 0 ? ' first' : ''));
    const img = el('img');
    img.src = heroImg(h);
    img.alt = '';
    const nm = el('div', 'tvOverName', `${i + 1}. ${label({ name: r.name, bot: m.players[r.slot]?.bot })}`);
    nm.style.color = h.col;
    row.append(img, nm);
    if (m.mode === '2v2') {
      const team = el('div', 'tvCardHero', TEAM_NAMES[r.team % 2]);
      team.style.color = TEAM_COLS[r.team % 2];
      row.appendChild(team);
    }
    row.appendChild(el('div', 'tvOverWins', `${r.wins} 🏆`));
    list.appendChild(row);
  });
  const humans = m.players.filter((p) => !p.bot).length;
  $('tvRematch').textContent = `REMATCH? 0 / ${Math.max(1, humans)} ACCEPTED`;
  if (top) characterVoice.victory(top.heroKey).catch(() => {});
  SFX.playMusic('menu');
  showTv('scrTvOver');
}

function onRematch(m: RematchUpdateMsg) {
  $('tvRematch').textContent = `REMATCH? ${m.votedSlots.length} / ${Math.max(1, m.humanSlots.length)} ACCEPTED`;
}

function onReaction(m: ReactionShowMsg) {
  const pops = $('tvPops');
  const who = seriesPlayers[m.slot];
  const d = el('div', 'tvPop', `${m.emoji} ${who ? label(who) : ''}`.trim());
  if (who) d.style.color = heroOf(who.heroKey).col;
  d.style.left = 12 + Math.random() * 70 + '%';
  pops.appendChild(d);
  requestAnimationFrame(() => d.classList.add('go'));
  setTimeout(() => d.remove(), 2400);
}
