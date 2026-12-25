import { HEROES, heroImg, type Hero } from '../data/characters';
import { portraitImg, attachPortraitFallback, faceIcon, attachFaces } from './portrait';
import { characterVoice } from '../core/voice-barks';
import { GAMES, FAMILIES, gameById } from '../data/maps';
import { howToCardHtml, gameName } from '../data/howto';
import { net, resolveServerUrl, rememberServerUrl, savedName, markLive, isMarkedLive } from '../net/client';
import { ConnectError, nudgeAwake } from '../net/wake';
import { showNetChip } from '../net/netchip';
import { renderConnectStatus, showConnectFailure } from './connecting';
import type {
  AfkWarnMsg, MatchPlayerInfo, MatchStartMsg, PartyResultMsg, ReactionShowMsg, RematchUpdateMsg, SeatUpdateMsg,
  SeriesEndMsg, SeriesNextMsg,
} from '../net/protocol';
import { show, hideScreens, partyHero, setPartyHero, mountPodium } from './screens';
import { confetti } from './menuart';
import { SFX } from '../core/audio';
import { ONLINE_TRY_MS, pickRivals, rankParty } from '../data/party';
import { t } from '../data/i18n';

// Clickable between-game reactions.
const REACTIONS = ['GG', 'EZ', '😂', '😢', '👍'];

// Which games are playable online (mirrors server/src/catalog.ts): only the
// mechanics the server can simulate. The bespoke offline-only games (kart, maze,
// boat, raft, foosball, sprint, …) are excluded so the picker never offers a
// game the server can't run.
const ONLINE_MECHANICS = new Set(['goal', 'icepush', 'climb', 'breaktiles', 'pushout', 'throwfight', 'dodge', 'collect', 'paint', 'mash']);
const TEAM_MECHANICS = new Set(['pushout', 'throwfight', 'breaktiles', 'dodge', 'icepush']);
function onlinePool(mode: 'ffa' | '2v2') {
  return GAMES.filter((g) => ONLINE_MECHANICS.has(g.mechanic) && (mode === 'ffa' || TEAM_MECHANICS.has(g.mechanic)));
}

// The PARTY screens — finding players, the HOW TO PLAY card with the standings,
// the quick result, the podium — plus PLAY WITH FRIENDS (party rooms with
// 4-letter codes). One set of screens serves both the online party (driven by
// the server's messages) and the offline party against bots (driven by
// src/game/party.ts), so the two look and behave the same.
//
//   PLAY            startPlay(): try the server for a moment; reachable → the
//                   matchmaking queue, else the same party offline. No error.
//   PLAY WITH FRIENDS  enterOnline(): rooms, invite codes, the TV. Needs the
//                   server; without one a friendly "not switched on yet" screen.

interface OnlineHooks {
  onMatchStart: (m: MatchStartMsg) => void;
  stopMatch?: () => void; // halt the 3D controller (series intermission / leave)
  /** PLAY found no server: run the same party against these three bots. */
  startOffline?: (hero: Hero, rivals: Hero[]) => void;
  /** Stop an offline party that is running (the player left it from one of the party screens). */
  stopOffline?: () => void;
}

// --- what the party screens show (online and offline alike) -----------------------
export interface PartySeat {
  name: string;
  heroKey: string;
  bot: boolean;
  you: boolean;
  /** A bot playing for a human who was idle (or is away): that human's name. */
  forName?: string;
  team?: number;
}
export interface PartyCardView {
  gameNum: number;
  ofN: number;
  gameId: string;
  mode: 'ffa' | '2v2';
  seats: PartySeat[];
  /** Party points per seat (2 v 2: per team). */
  points: number[];
  /** Games won per seat (2 v 2: per team) and the last game's order: they sort the standings. */
  firsts: number[];
  lastOrder: number[];
  inSec: number;
  /** The local player was idle for a whole game: ask "are you still there?". */
  askStay: boolean;
}
export interface PartyResultView {
  gameNum: number;
  ofN: number;
  gameId: string;
  mode: 'ffa' | '2v2';
  seats: PartySeat[];
  /** Finishing order of the game. */
  rows: { seat: number; pts: number; label: string }[];
  winnerTeam: number;
  inSec: number;
  last: boolean;
}
export interface PartyPodiumView {
  mode: 'ffa' | '2v2';
  seats: PartySeat[];
  /** Seats, best first. */
  order: number[];
  points: number[];
  games: number;
  winnerTeam: number;
  /** XP the local player earned (online only). */
  xp?: number;
  room?: string;
  lobbyInSec?: number;
}
export interface PartyHandlers {
  /** Offline only: start the game now instead of waiting for the countdown. */
  skip?: () => void;
  leave?: () => void;
  stay?: () => void;
  next?: () => void;
  again?: () => void;
  home?: () => void;
}

let hooks: OnlineHooks;
let hero: Hero = HEROES[0];
let seriesPlayers: SeriesNextMsg['players'] = [];
let mySlot = 0;
let countdownTimer: ReturnType<typeof setInterval> | null = null;
/** The party room this device is in ('' = none); survives a series, so a drop can re-join it. */
let roomCode = '';
/** The game this device was last put into (to recognise "the same game" after a short drop). */
let lastStart: MatchStartMsg | null = null;
/** How the player got here: the PLAY button (matchmaking) or PLAY WITH FRIENDS (rooms). */
let flow: 'play' | 'friends' = 'friends';
/** Handlers of the party screen that is showing when an OFFLINE party drives it (null = online). */
let local: PartyHandlers | null = null;

const ids = ['scrOnlineHome', 'scrQueue', 'scrParty', 'scrSeries', 'scrResult', 'scrOnlineOver', 'scrBoard', 'scrNoServer', 'scrAway'];
/** Screens that mean "this device is in the online flow" (a seat, a queue, a room). */
const FLOW_SCREENS = ['scrOnlineHome', 'scrQueue', 'scrParty', 'scrSeries', 'scrResult', 'scrOnlineOver'];
/** True from match:start until the player is back on an online menu screen. */
let liveMatch = false;
const visible = (id: string) => document.getElementById(id)?.classList.contains('hidden') === false;
const $ = (id: string) => document.getElementById(id)!;
function showOnline(id: string) {
  liveMatch = false;
  showNetChip(false);
  // Only the series screens mean "this device holds a seat" (see markLive).
  if (id !== 'scrSeries' && id !== 'scrOnlineOver' && id !== 'scrResult') markLive(false);
  if (id === 'scrOnlineHome') { setTv(0); roomCode = ''; }
  hideScreens(); // hides every screen, the online ones included
  document.getElementById(id)?.classList.remove('hidden');
}
/** Halt the 3D controller of the running online game (and its connection chip). */
function haltMatch() {
  hooks?.stopMatch?.();
  showNetChip(false);
}

// --- a TV is attached to the room: it is the speakers ---------------------------
// Several devices playing the same track out of sync is noise, so while a big
// screen watches the room the phones mute their MUSIC (effects stay) and show
// a small chip. The player's own music setting comes back when the TV is gone.
let tvOn = false;
let musicBeforeTv: boolean | null = null;
function setTv(n: number | undefined) {
  const on = (n ?? 0) > 0;
  document.getElementById('partyTv')?.classList.toggle('hidden', !on);
  if (on === tvOn) return;
  tvOn = on;
  if (on) { musicBeforeTv = SFX.musicMuted; SFX.musicMuted = true; }
  else if (musicBeforeTv !== null) { SFX.musicMuted = musicBeforeTv; musicBeforeTv = null; }
  (window as unknown as { __TV_ATTACHED?: boolean }).__TV_ATTACHED = on; // testing hook
}

// --- connection lost: hold on, the seat is kept ----------------------------------
// A drop no longer throws the player back to the title. socket.io re-connects by
// itself (and at once when the page becomes visible again); the server gives the
// same seat back. Only after GIVE_UP_MS without a connection do we stop.
const GIVE_UP_MS = 25000;
let lostTimer: ReturnType<typeof setInterval> | null = null;
function showReconnect() {
  if (lostTimer) return;
  const t0 = Date.now();
  const el = document.createElement('div');
  el.id = 'netLost';
  el.setAttribute('role', 'status');
  el.innerHTML = '<div class="box"><b>📡 CONNECTION LOST</b><span id="netLostSub"></span><button id="netLostLeave">✕ LEAVE</button></div>';
  document.body.appendChild(el);
  el.querySelector('#netLostLeave')!.addEventListener('click', () => { markLive(false); giveUp(false); });
  // Only time the page was awake counts: a phone that sat locked for a minute
  // gets its full chance to re-connect when it wakes up, not an instant give-up.
  let waited = 0, last = Date.now();
  const paint = () => {
    const now = Date.now();
    waited += Math.min(now - last, 1000);
    last = now;
    const sub = document.getElementById('netLostSub');
    const seat = liveMatch || visible('scrSeries') || visible('scrResult') || visible('scrOnlineOver');
    if (sub) sub.textContent = `Reconnecting… ${Math.round(waited / 1000)}s${seat ? ' — your seat is being held' : ''}`;
    if (waited > GIVE_UP_MS) { markLive(false); giveUp(true); }
  };
  paint();
  lostTimer = setInterval(paint, 500);
  (window as unknown as { __NET_LOST_AT?: number }).__NET_LOST_AT = t0; // testing hook
}
function hideReconnect() {
  if (lostTimer) { clearInterval(lostTimer); lostTimer = null; }
  document.getElementById('netLost')?.remove();
}
function giveUp(say: boolean) {
  hideReconnect();
  hideAfkPrompt();
  net.close();
  stopCountdown();
  haltMatch(); // stop the 3D match + HUD instead of leaving a zombie running
  liveMatch = false;
  setTv(0);
  hideOnlineScreens();
  SFX.playMusic('menu');
  show('scrTitle');
  if (say) notice('📡 Connection lost — the online game was stopped. Tap PLAY to start a new party.');
}

export function hideOnlineScreens() {
  for (const s of ids) document.getElementById(s)?.classList.add('hidden');
}
/** Is the player currently inside the online flow (lobby screens or a live match)? */
function onlineFlowActive(): boolean {
  if (liveMatch) return true;
  if (local) return false; // an offline party is using the party screens
  return FLOW_SCREENS.some((s) => document.getElementById(s)?.classList.contains('hidden') === false);
}
/**
 * Back out of whatever online state we are in (queue, party room, series) —
 * called when the player returns to the title, e.g. with the phone BACK button.
 */
export function leaveOnline() {
  stopCountdown();
  hideReconnect();
  hideAfkPrompt();
  cancelPlay();
  if (onlineFlowActive()) {
    net.leaveQueue();
    net.leaveRoom();
    net.leaveSeries();
    haltMatch();
  }
  local = null;
  liveMatch = false;
  markLive(false); // left on purpose: the seat is not wanted back
  setTv(0);
  roomCode = '';
  hideOnlineScreens();
}

/** Out of a party: PLAY players go back to the title, room players to PLAY WITH FRIENDS. */
function afterLeave() {
  hideAfkPrompt();
  if (flow === 'friends' && net.connected) {
    showOnline('scrOnlineHome');
    refreshWho();
    return;
  }
  liveMatch = false;
  showNetChip(false);
  markLive(false);
  setTv(0);
  roomCode = '';
  hideOnlineScreens();
  SFX.playMusic('menu');
  show('scrTitle');
}

/** The ✕ / BACK button during an online game: give the seat up and go back to the menu. */
export function quitOnline() {
  net.leaveSeries();
  stopCountdown();
  afterLeave();
}

export function buildOnlineScreens(h: OnlineHooks) {
  hooks = h;
  hero = partyHero();
  const root = document.getElementById('screens')!;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
  <div id="scrOnlineHome" class="screen hidden">
    <h2>👥 PLAY WITH FRIENDS</h2>
    <p class="tag" id="onlineWho"></p>
    <div class="charGrid" id="onlineCharGrid"></div>
    <div class="gameRow">
      <div class="gameBtn" id="btnCreateParty"><div class="ico">🎉</div>
        <div><div class="nm">CREATE PARTY</div><div class="ds">Get a 4-letter code, friends join you.</div></div></div>
      <div class="gameBtn" id="btnJoinParty"><div class="ico">🔑</div>
        <div><div class="nm">JOIN PARTY</div><div class="ds">Enter a friend's room code.</div></div></div>
      <div class="gameBtn" id="btnTv"><div class="ico">📺</div>
        <div><div class="nm">CONNECT TO TV</div><div class="ds">Show the game on a TV, laptop or iPad. Phones scan a code to join.</div></div></div>
    </div>
    <p class="tag" id="onlineErr" style="color:var(--red)"></p>
    <button class="alt" id="onlineBack">◀ BACK</button>
  </div>

  <div id="scrQueue" class="screen hidden">
    <h2>FINDING PLAYERS…</h2>
    <div class="findSeats" id="findSeats"></div>
    <div class="charGrid hidden" id="findHeroGrid"></div>
    <p class="tag" id="queueStatus">Looking for players…</p>
    <button class="alt" id="findHero">🔁 CHANGE HERO</button>
    <button class="alt" id="queueCancel">CANCEL</button>
  </div>

  <div id="scrParty" class="screen hidden">
    <h2>🎉 PARTY ROOM</h2>
    <h1 id="partyCode" style="letter-spacing:12px"></h1>
    <p class="tag">Send the invite — friends tap the link and land right in your room. Empty seats become bots.</p>
    <p class="tvChip hidden" id="partyTv">📺 TV connected — music plays on the TV</p>
    <p class="tvChip hidden" id="partyWait">⏳ A game is being played — you jump in at the next one</p>
    <button class="big" id="partyInvite">📲 INVITE FRIENDS</button>
    <div class="diffRow" id="modeRow">
      <div class="diff sel" data-mode="ffa">⚔️ FREE-FOR-ALL</div>
      <div class="diff" data-mode="2v2">🤝 2 VS 2</div>
    </div>
    <div class="settingRow" id="mapRow"><span>GAMES</span><select id="partyGameSel"></select></div>
    <div id="teamCols" class="teamCols hidden">
      <div class="teamCol" id="teamCol0"><div class="teamName" style="color:#4DC3FF">TEAM BLUE</div></div>
      <div class="teamCol" id="teamCol1"><div class="teamName" style="color:#FF4D4D">TEAM RED</div></div>
    </div>
    <div class="vsRow" id="partyList"></div>
    <button class="alt" id="teamSwitch" style="display:none">🔁 SWITCH TEAM</button>
    <button class="big" id="partyStart">START PARTY ▶</button>
    <button class="alt" id="partyLeave">LEAVE</button>
  </div>

  <div id="scrSeries" class="screen hidden">
    <h2 id="serTitle">GAME 1 OF 5</h2>
    <div id="serScore" class="serScore"></div>
    <div id="serGame" class="serGame"></div>
    <p class="tag hidden" id="serLast"></p>
    <div id="serCount" class="serCount">5</div>
    <p class="tinyTag">Get ready…</p>
    <button class="big hidden" id="serSkip">START NOW ▶</button>
    ${reactBarHtml('serReact')}
    <button class="alt" id="serLeave">✕ LEAVE PARTY</button>
  </div>

  <div id="scrResult" class="screen hidden">
    <div class="pResTop">
      <h2 id="resGameNum">GAME 1 OF 5</h2>
      <div id="resTitle" class="pResTitle"></div>
    </div>
    <div class="pResBottom">
      <div id="resRows"></div>
      <p class="tinyTag" id="resNextLine"></p>
      <button class="alt hidden" id="resNext">NEXT ▶</button>
    </div>
  </div>

  <div id="scrOnlineOver" class="screen hidden">
    <div class="confetti" id="partyConfetti" aria-hidden="true"></div>
    <h2 id="onlineOverTitle">PARTY OVER</h2>
    <p class="tag" id="onlineOverSub"></p>
    <div id="partyPodium" class="partyPodium"></div>
    <div id="onlineResList"></div>
    ${reactBarHtml('endReact')}
    <button class="big" id="onlineRematch">🔁 PLAY AGAIN</button>
    <p class="tinyTag" id="rematchStatus"></p>
    <button class="alt hidden" id="onlineToParty">🎉 BACK TO PARTY ROOM</button>
    <button class="alt" id="onlineFindNew">🏠 HOME</button>
  </div>

  <div id="scrNoServer" class="screen hidden">
    <div class="noSrvIc" aria-hidden="true">📡</div>
    <h2>ONLINE PLAY IS NOT SWITCHED ON YET</h2>
    <p class="tag" id="noSrvWhy">Playing with friends needs the online game server, and it is not running yet.</p>
    <p class="tag">You can still play: tap PLAY for a party of 5 games against bots.</p>
    <button class="big" id="noSrvPlay">▶ PLAY</button>
    <button class="alt hidden" id="noSrvRetry">🔄 TRY AGAIN</button>
    <button class="alt" id="noSrvBack">◀ BACK</button>
  </div>

  <div id="scrAway" class="screen hidden">
    <div class="noSrvIc" aria-hidden="true">😴</div>
    <h2>YOU WERE AWAY</h2>
    <p class="tag" id="awayWhy">Nobody touched the controls, so the party was stopped.</p>
    <p class="tag">No problem — tap PLAY to start a new party.</p>
    <button class="big" id="awayPlay">▶ PLAY</button>
    <button class="alt" id="awayHome">🏠 HOME</button>
  </div>`;
  root.appendChild(wrap);

  const board = document.createElement('div');
  board.id = 'scrBoard';
  board.className = 'screen hidden';
  board.innerHTML = `
    <h2>🏆 LEADERBOARD</h2>
    <p class="tag" id="boardTag">Top players by party wins</p>
    <div id="boardList" style="width:min(92vw,420px);display:flex;flex-direction:column;gap:6px"></div>
    <button class="big hidden" id="boardPlay">▶ PLAY</button>
    <button class="alt" id="boardBack">◀ BACK</button>`;
  root.appendChild(board);
  $('boardBack').addEventListener('click', () => show('scrTitle'));
  $('boardPlay').addEventListener('click', () => startPlay());

  // Floating reaction pop-ups layer (over everything).
  if (!document.getElementById('reactPops')) {
    const pops = document.createElement('div');
    pops.id = 'reactPops';
    pops.style.cssText = 'position:fixed;inset:0;z-index:45;pointer-events:none;overflow:hidden;';
    document.body.appendChild(pops);
  }

  // Hero pickers: the PLAY WITH FRIENDS screen and the "change hero" strip of PLAY.
  for (const gridId of ['onlineCharGrid', 'findHeroGrid']) {
    const grid = $(gridId);
    HEROES.forEach((hh) => {
      const d = document.createElement('div');
      d.className = 'cc';
      d.dataset.hero = hh.key;
      d.innerHTML = `${portraitImg(hh)}<div class="n" style="color:${hh.col}">${hh.name.toUpperCase()}</div>`;
      d.onclick = () => {
        pickHero(hh);
        if (gridId === 'findHeroGrid') startPlay(); // picked: look for players again with the new hero
      };
      grid.appendChild(d);
    });
    attachPortraitFallback(grid);
  }
  markHero();

  $('onlineBack').addEventListener('click', () => show('scrTitle'));
  // --- PLAY: finding players ---
  $('queueCancel').addEventListener('click', () => {
    cancelPlay();
    net.leaveQueue();
    showOnline('scrTitle');
    show('scrTitle');
  });
  $('findHero').addEventListener('click', () => {
    // Choosing a hero pauses the search; picking one starts it again.
    cancelPlay();
    net.leaveQueue();
    $('findSeats').classList.add('hidden');
    $('findHero').classList.add('hidden');
    $('findHeroGrid').classList.remove('hidden');
    $('queueStatus').textContent = 'Pick your hero';
  });
  // --- PLAY WITH FRIENDS ---
  $('btnCreateParty').addEventListener('click', async () => {
    net.setHero(hero.key);
    const code = await net.createRoom();
    if (code) {
      $('partyCode').textContent = code;
      showOnline('scrParty');
    } else setErr('Could not open a room. Please try again.');
  });
  $('btnJoinParty').addEventListener('click', async () => {
    const code = await askPartyCode();
    if (code) await joinPartyCode(code);
  });
  $('partyInvite').addEventListener('click', () => {
    const code = $('partyCode').textContent ?? '';
    if (code) shareInvite(code);
  });
  $('partyStart').addEventListener('click', () => net.startRoom());
  $('teamSwitch').addEventListener('click', () => net.toggleTeam());
  document.querySelectorAll('#modeRow .diff').forEach((d) =>
    d.addEventListener('click', () => net.setRoomMode((d as HTMLElement).dataset.mode as 'ffa' | '2v2')),
  );
  $('partyGameSel').addEventListener('change', (e) =>
    net.setRoomGame((e.target as HTMLSelectElement).value),
  );
  $('partyLeave').addEventListener('click', () => {
    net.leaveRoom();
    showOnline('scrOnlineHome');
  });
  // --- the card: never a trap ---
  $('serLeave').addEventListener('click', () => {
    if (local) { const l = local.leave; local = null; stopCountdown(); hideAfkPrompt(); l?.(); return; }
    net.leaveSeries();
    haltMatch();
    stopCountdown();
    afterLeave();
  });
  $('serSkip').addEventListener('click', () => local?.skip?.());
  $('resNext').addEventListener('click', () => local?.next?.());
  // --- the podium: PLAY AGAIN needs everyone online; HOME leaves ---
  $('onlineRematch').addEventListener('click', () => {
    if (local) { const again = local.again; local = null; again?.(); return; }
    net.voteRematch();
    ($('onlineRematch') as HTMLButtonElement).disabled = true;
    $('rematchStatus').textContent = 'Waiting for the others…';
  });
  $('onlineFindNew').addEventListener('click', () => {
    if (local) { const home = local.home; local = null; home?.(); return; }
    net.leaveSeries();
    haltMatch();
    stopCountdown();
    afterLeave();
  });
  // Party-room series: the room is still there. This takes everyone back to it
  // (the server answers with a room:update in its lobby phase).
  $('onlineToParty').addEventListener('click', () => net.backToLobby());
  // --- no server / away ---
  $('noSrvPlay').addEventListener('click', () => startPlay());
  $('noSrvBack').addEventListener('click', () => show('scrTitle'));
  $('noSrvRetry').addEventListener('click', () => enterOnline());
  $('awayPlay').addEventListener('click', () => startPlay());
  $('awayHome').addEventListener('click', () => show('scrTitle'));
  // Clickable reactions (delegated) — sent to everyone, shown between games.
  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.reactBtn') as HTMLElement | null;
    if (btn?.dataset.emoji) net.sendReaction(btn.dataset.emoji);
  });

  // Party flow.
  net.cb.onSeriesNext = (m) => renderIntermission(m);
  net.cb.onPartyResult = (m) => renderGameResult(m);
  net.cb.onSeriesEnd = (m) => renderSeriesEnd(m);
  net.cb.onReaction = (m) => popReaction(m);
  net.cb.onRematch = (m) => updateRematch(m);
  net.cb.onSeat = (m) => onSeat(m);
  net.cb.onAfkWarn = (m) => onAfkWarn(m);
  net.cb.onAfkRemoved = () => onAfkRemoved();
  net.cb.onSeriesClosed = () => {
    // The others tapped PLAY AGAIN and went on; this device did not answer in time.
    haltMatch();
    stopCountdown();
    afterLeave();
    notice('👋 The others started a new party. Tap PLAY to join one!', 'ok', true);
  };

  // Lobby events.
  net.cb.onQueue = (m) => {
    if (!visible('scrQueue') || !finding) return;
    // Seats: you, then one silhouette per other player already waiting.
    paintSeats([youSeat(), ...Array.from({ length: Math.max(0, m.count - 1) }, () => ({ name: 'PLAYER', heroKey: '', bot: false, you: false }))]);
    $('queueStatus').textContent = m.count > 1 ? `${m.count} of ${m.needed} players found…` : 'Looking for players…';
  };
  net.cb.onRoom = (m) => {
    $('partyCode').textContent = m.code;
    roomCode = m.code;
    flow = 'friends';
    setTv(m.tv);
    const is2v2 = m.mode === '2v2';
    // While the room's series runs, the lobby controls are parked: a late
    // joiner just waits here for the next game.
    const inSeries = m.phase === 'series';
    const meHost = m.players.some((p) => p.you && p.host) && !inSeries;
    $('partyWait').classList.toggle('hidden', !inSeries);

    // Mode toggle: reflect server state; only the host can click it.
    document.querySelectorAll('#modeRow .diff').forEach((d) => {
      const el = d as HTMLElement;
      el.classList.toggle('sel', el.dataset.mode === m.mode);
      el.style.pointerEvents = meHost ? '' : 'none';
      el.style.opacity = meHost || el.dataset.mode === m.mode ? '1' : '.4';
    });

    // What to play: the PARTY (5 random games) or one specific game, grouped by world.
    const sel2 = $('partyGameSel') as HTMLSelectElement;
    sel2.disabled = !meHost;
    sel2.innerHTML = '';
    const party = document.createElement('option');
    party.value = 'random';
    party.textContent = '🎉 PARTY · 5 GAMES';
    sel2.appendChild(party);
    for (const f of FAMILIES) {
      const games = onlinePool(m.mode).filter((g) => g.familyId === f.id);
      if (!games.length) continue;
      const og = document.createElement('optgroup');
      og.label = `${f.icon} ${f.name}`;
      for (const g of games) {
        const o = document.createElement('option');
        o.value = g.id;
        o.textContent = `${g.icon} ${g.name}`;
        og.appendChild(o);
      }
      sel2.appendChild(og);
    }
    sel2.value = m.gameId ?? 'random';
    if (sel2.selectedIndex < 0) sel2.value = 'random';

    const makeCard = (p: (typeof m.players)[0]) => {
      const hh = HEROES.find((x) => x.key === p.heroKey) ?? HEROES[0];
      const d = document.createElement('div');
      d.className = 'vsCard' + (p.you ? ' you' : '');
      d.innerHTML = `<img src="${heroImg(hh)}"><div class="n" style="color:${hh.col}">${esc(p.name)}${p.host ? ' 👑' : ''}${p.you ? '<br>(YOU)' : ''}</div>`;
      return d;
    };

    const flat = $('partyList');
    const cols = $('teamCols');
    flat.innerHTML = '';
    cols.classList.toggle('hidden', !is2v2);
    flat.classList.toggle('hidden', is2v2);
    ($('teamSwitch') as HTMLElement).style.display = is2v2 ? '' : 'none';

    if (is2v2) {
      for (const t of [0, 1]) {
        const col = $('teamCol' + t);
        col.querySelectorAll('.vsCard').forEach((e) => e.remove());
        for (const p of m.players.filter((q) => q.team === t)) col.appendChild(makeCard(p));
      }
    } else {
      for (const p of m.players) flat.appendChild(makeCard(p));
    }

    const start = $('partyStart') as HTMLButtonElement;
    start.style.display = meHost ? '' : 'none';
    start.textContent = m.gameId && m.gameId !== 'random' ? 'START GAME ▶' : 'START PARTY ▶';
    // The room is a lobby again (the results time ran out, or someone tapped
    // BACK TO PARTY ROOM): everyone lands in the party room, same code.
    if (m.phase === 'lobby' && (visible('scrOnlineOver') || visible('scrSeries') || visible('scrResult'))) {
      haltMatch();
      stopCountdown();
      hideAfkPrompt();
      showOnline('scrParty');
    }
  };
  net.cb.onMatchStart = (m) => {
    mySlot = m.youSlot;
    cancelPlay();
    stopCountdown();
    hideReconnect();
    hideAfkPrompt();
    setTv(m.tv);
    markLive(true);
    local = null;
    seriesPlayers = m.players;
    // Back in the SAME running game after a short drop: keep the scene on
    // screen, the controller only clears its snapshot buffer and prediction.
    const same = lastStart && lastStart.gameId === m.gameId && lastStart.youSlot === m.youSlot && lastStart.gameNum === m.gameNum;
    if (m.resume && liveMatch && same && net.cb.onResync) { net.cb.onResync(); return; }
    lastStart = m;
    if (m.resume && !roomCode) flow = 'play'; // reloaded into a running PLAY party: leaving it goes to the title
    hideOnlineScreens();
    hideScreens();
    liveMatch = true;
    hooks.onMatchStart(m);
    showNetChip(true, tvOn);
  };
  net.cb.onDisconnect = () => {
    // Closed on purpose, or a first connect attempt (which retries by itself).
    if (!net.socket || !net.me) return;
    // PLAY was still looking for players: no waiting, no message — the same party starts against bots.
    if (finding && visible('scrQueue')) { net.close(); goOffline(finding); return; }
    // On the title or playing offline there is nothing to hold on to: drop the
    // connection quietly; the next PLAY signs in again.
    if (!onlineFlowActive()) { net.close(); return; }
    // In the online flow: keep everything on screen and wait for the re-connect.
    // The server holds the seat (a bot plays it) and hands it back in onReady.
    hideAfkPrompt();
    showReconnect();
  };
  net.cb.onReady = (w, again) => {
    if (!again) return; // the first sign-in is handled by startPlay() / enterOnline()
    hideReconnect();
    if (w.resumed) return; // the series messages that follow repaint the right screen
    net.setHero(hero.key);
    // Not in a series (or the server no longer has it): put the player back
    // where they were — the queue and a party lobby are simply re-entered.
    if (visible('scrQueue')) { net.joinQueue(); return; }
    const wasInSeries = liveMatch || visible('scrSeries') || visible('scrResult') || visible('scrOnlineOver');
    if (visible('scrParty') || (wasInSeries && roomCode)) { rejoinParty(wasInSeries); return; }
    if (wasInSeries) seriesLost();
  };
  // A phone that was locked or switched apps: timers were frozen, so do not wait
  // for socket.io's next retry — try again the moment the page is back.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') net.kick(); });
  addEventListener('online', () => net.kick());
  addEventListener('pageshow', () => net.kick());
  setTimeout(resumeOnBoot, 0);
}

function pickHero(h: Hero) {
  hero = h;
  setPartyHero(h); // remembered: PLAY uses it next time without asking
  markHero();
  net.setHero(h.key);
}
function markHero() {
  hero = partyHero();
  document.querySelectorAll<HTMLElement>('#onlineCharGrid .cc, #findHeroGrid .cc').forEach((e) => e.classList.toggle('sel', e.dataset.hero === hero.key));
}

/** The series this device was in is gone (away too long, or an old server): say so. */
function seriesLost() {
  haltMatch();
  stopCountdown();
  afterLeave();
  notice('📡 You were away too long — that party ended without you. Start a new one!');
}

/** After a re-connect: walk back into the party room we were in (it keeps its code). */
async function rejoinParty(wasInSeries: boolean) {
  const code = roomCode || ($('partyCode').textContent ?? '');
  const ok = code ? await net.joinRoom(code) : null;
  if (ok) {
    if (wasInSeries) { haltMatch(); stopCountdown(); }
    showOnline('scrParty');
    return;
  }
  if (wasInSeries) { seriesLost(); return; }
  showOnline('scrOnlineHome');
  refreshWho();
  setErr('The party room closed while you were away.');
}

/**
 * The page was reloaded (or closed and opened again) while this device held a
 * seat in a series: sign in quietly and ask for the seat back. If the server
 * still has it, the series screens take over; if not, nothing happens.
 */
async function resumeOnBoot() {
  if (!isMarkedLive() || net.socket) return;
  if (document.documentElement.classList.contains('tv') || document.getElementById('inviteJoin')) return;
  const server = resolveServerUrl();
  const name = savedName();
  if (!server || !name) { markLive(false); return; }
  const guard = setTimeout(() => net.cancelConnect?.(), 8000); // a sleeping server must not hold the title up
  try {
    const w = await net.connect(server, name);
    if (w.resumed) notice('⚡ Back in your game — your seat was held for you.', 'ok');
    else { markLive(false); net.close(); }
  } catch {
    markLive(false);
  } finally {
    clearTimeout(guard);
  }
}

function setErr(text: string) {
  const el = document.getElementById('onlineErr');
  if (el) el.textContent = text;
}

/**
 * Ask for the party code in the page itself. The browser's own text box froze
 * the page while it was open, so the phone could not answer the server's
 * "still there?" and was dropped after 15 seconds: a friend who took that long
 * to type four letters was told the room did not exist.
 */
function askPartyCode(): Promise<string | null> {
  return new Promise((res) => {
    document.getElementById('codeAsk')?.remove();
    const d = document.createElement('div');
    d.id = 'codeAsk';
    d.innerHTML = `<div class="box">
      <b>${t('Enter the 4-letter party code:')}</b>
      <input id="codeAskIn" type="text" maxlength="4" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-label="${t('Enter the 4-letter party code:')}">
      <div class="row"><button class="alt" id="codeAskNo">${t('CANCEL')}</button><button id="codeAskOk" disabled>${t('JOIN')}</button></div>
    </div>`;
    document.body.appendChild(d);
    const inp = d.querySelector<HTMLInputElement>('#codeAskIn')!;
    const okBtn = d.querySelector<HTMLButtonElement>('#codeAskOk')!;
    const done = (v: string | null) => { d.remove(); res(v); };
    inp.addEventListener('input', () => {
      inp.value = inp.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
      okBtn.disabled = inp.value.length !== 4;
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && inp.value.length === 4) done(inp.value); });
    okBtn.addEventListener('click', () => done(inp.value));
    d.querySelector('#codeAskNo')!.addEventListener('click', () => done(null));
    d.addEventListener('click', (e) => { if (e.target === d) done(null); });
    inp.focus();
  });
}

async function joinPartyCode(code: string) {
  // The connection may have just dropped (the phone was in another app): give
  // the automatic re-connect a few seconds before asking, instead of calling
  // a room "not found" that was never asked for.
  for (let i = 0; i < 40 && !net.connected; i++) await new Promise((r) => setTimeout(r, 200));
  net.setHero(hero.key);
  const ok = await net.joinRoom(code.trim().toUpperCase());
  if (ok) {
    $('partyCode').textContent = ok;
    showOnline('scrParty');
  } else {
    showOnline('scrOnlineHome');
    setErr('Room not found (or it is full).');
  }
}

/** Invite link that drops a friend straight into this room. */
function inviteUrl(code: string): string {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('room', code);
  // On a static host (GitHub Pages) the friend also needs to know where the game server is.
  const server = resolveServerUrl();
  if (server && server !== location.origin) u.searchParams.set('server', server);
  return u.toString();
}

async function shareInvite(code: string) {
  const url = inviteUrl(code);
  const text = `Join my Bash Arena party! Room ${code} 🎮💥`;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Bash Arena', text, url });
      return;
    }
  } catch { /* user dismissed the sheet — fall through to copy */ }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    notice('📋 Invite link copied — paste it in WhatsApp / any chat!', 'ok');
  } catch {
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`, '_blank');
  }
}

/** If the page was opened from an invite link, offer a one-tap join on the title screen. */
export function offerInviteJoin() {
  const code = new URLSearchParams(location.search).get('room')?.trim().toUpperCase();
  if (!code || !/^[A-Z0-9]{3,8}$/.test(code)) return;
  const d = document.createElement('button');
  d.className = 'big';
  d.id = 'inviteJoin';
  d.style.cssText = 'background:#FF5C8A;box-shadow:0 5px 0 #B3335A;animation:pulse 1.2s infinite alternate';
  d.textContent = `🎉 JOIN FRIEND'S PARTY (${code})`;
  d.onclick = () => { d.remove(); enterOnline(code); };
  const title = $('scrTitle');
  title.insertBefore(d, title.querySelector('button'));
  // Read (and remember) a ?server= from the link BEFORE the query is stripped,
  // otherwise the invited friend has no server to join on.
  resolveServerUrl();
  history.replaceState(null, '', location.pathname); // don't re-offer after reload
}

// --- no server: a clear, friendly message instead of a dead end ---------------------
/**
 * "Online play is not switched on yet": shown when PLAY WITH FRIENDS (or the TV)
 * cannot reach a game server. `configured` = a server address exists but did not
 * answer, so TRY AGAIN makes sense (a sleeping free server wakes in a minute).
 */
export function showNoServer(configured: boolean) {
  hideOnlineScreens();
  hideScreens();
  $('noSrvWhy').textContent = configured
    ? 'The online game server did not answer. It may be asleep or switched off.'
    : 'Playing with friends needs the online game server, and it is not running yet.';
  $('noSrvRetry').classList.toggle('hidden', !configured);
  $('scrNoServer').classList.remove('hidden');
}

/** Entry point of PLAY WITH FRIENDS: connect, then show the rooms screen (or the friendly no-server message). */
export async function enterOnline(joinCode?: string) {
  setErr('');
  flow = 'friends';
  cancelPlay();
  markHero();
  // PLAY signs in without asking for a name (the server makes one up: "Basher1234").
  // Friends should see a real name, so ask once here.
  const madeUp = /^Basher\d{4}$/.test(savedName() ?? '');
  if (net.connected && !madeUp) {
    showOnline('scrOnlineHome');
    refreshWho();
    if (joinCode) await joinPartyCode(joinCode);
    return;
  }
  const server = resolveServerUrl();
  if (!server) { showNoServer(false); return; }
  const name = (!madeUp && savedName()) || prompt(t('Pick a player name:')) || savedName() || '';
  if (net.connected) net.close(); // sign in again under the chosen name
  const loading = $('loading');
  // Connecting overlay with a live count + CANCEL: a dead server must never trap the player.
  loading.innerHTML =
    `<div style="display:flex;flex-direction:column;align-items:center;gap:16px;padding:0 20px;text-align:center">
      <span id="connMsg">CONNECTING…</span>
      <span id="connSub" style="font-size:12px;opacity:.75">this takes a few seconds</span>
      <button id="connCancel" style="pointer-events:auto">✕ CANCEL</button>
    </div>`;
  loading.style.display = 'flex';
  let cancelled = false;
  $('connCancel').addEventListener('click', () => { cancelled = true; net.cancelConnect?.(); });
  const serverUrl = server;
  try {
    // Live status twice a second: connecting → waking (seconds so far + bar) → signing in.
    const w = await net.connect(server, name, { onStatus: renderConnectStatus });
    // This device still held a seat in a running series (it gave up waiting, or
    // the page was re-opened): the series messages that follow take over.
    if (w.resumed && !joinCode) { notice('⚡ Back in your game — your seat was held for you.', 'ok'); return; }
    if (w.resumed) net.leaveSeries();
    net.setHero(hero.key);
    showOnline('scrOnlineHome');
    refreshWho();
    if (joinCode) await joinPartyCode(joinCode);
  } catch (e) {
    const kind = e instanceof ConnectError ? e.kind : 'no-answer';
    if (cancelled || kind === 'cancelled') show('scrTitle');
    // Nothing answered in a minute and a half (a sleeping free server is back well within that):
    // the friendly "not switched on" screen, with BACK, PLAY and TRY AGAIN.
    else if (kind === 'no-answer') showNoServer(true);
    else {
      // The server answered and said no (site not allowed, full, blocked): say why, offer TRY AGAIN.
      show('scrTitle');
      showConnectFailure(e, () => { rememberServerUrl(serverUrl); void enterOnline(joinCode); });
    }
  } finally {
    loading.style.display = 'none';
    loading.textContent = 'LOADING ARENA…';
  }
}

// --- PLAY: find players, or start the same party against bots ------------------------
/** The search that is running (null = none). A new search or CANCEL replaces it, so a late answer is ignored. */
let finding: { hero: Hero; rivals: Hero[] } | null = null;
let findTimers: ReturnType<typeof setTimeout>[] = [];
/** The server did not answer a moment ago: skip the wait for the next minute. */
let offlineUntil = 0;
/** No game started this long after joining the queue (the server fills with bots after 5 s): play offline. */
const QUEUE_GIVE_UP_MS = 11000;

function later(fn: () => void, ms: number) {
  findTimers.push(setTimeout(fn, ms));
}
function cancelPlay() {
  for (const t of findTimers) clearTimeout(t);
  findTimers = [];
  finding = null;
}
const youSeat = (): PartySeat => ({ name: hero.name, heroKey: hero.key, bot: false, you: true });

/** The four seats of the finding-players screen (missing ones are shown as "searching"). */
function paintSeats(seats: PartySeat[]) {
  const box = $('findSeats');
  let html = '';
  for (let i = 0; i < 4; i++) {
    const s = seats[i];
    const h = s ? HEROES.find((x) => x.key === s.heroKey) : undefined;
    if (!s) html += `<div class="findSeat empty"><span class="pFace anon">?</span><div class="n" data-noi18n>…</div></div>`;
    else html += `<div class="findSeat${s.you ? ' you' : ''}" style="--pc:${h?.col ?? '#8C95C4'}">` +
      (h ? faceIcon(h, 'pFace') : '<span class="pFace anon">🙂</span>') +
      `<div class="n">${seatNameHtml(s)}</div></div>`;
  }
  box.innerHTML = html;
  attachFaces(box);
}

/**
 * The PLAY button. Shows "finding players" with the four seats, tries the game
 * server for a moment and — if it is not there — starts the SAME party against
 * three bots. The player never sees an error and never has to choose.
 */
export async function startPlay() {
  cancelPlay();
  hideAfkPrompt();
  if (local || onlineFlowActive()) { hooks.stopOffline?.(); net.leaveQueue(); net.leaveSeries(); haltMatch(); }
  local = null;
  flow = 'play';
  markHero();
  const me = { hero, rivals: pickRivals(hero) };
  finding = me;
  $('findSeats').classList.remove('hidden');
  $('findHero').classList.remove('hidden');
  $('findHeroGrid').classList.add('hidden');
  $('queueStatus').textContent = 'Looking for players…';
  paintSeats([youSeat()]);
  showOnline('scrQueue');

  const server = Date.now() < offlineUntil ? null : resolveServerUrl();
  if (!server) {
    // No server set up for this site: the bots simply take their seats.
    later(() => { if (finding === me) goOffline(me); }, 500);
    return;
  }
  if (!net.connected) {
    const guard = setTimeout(() => net.cancelConnect?.(), ONLINE_TRY_MS);
    let w = null;
    try { w = await net.connect(server, savedName() ?? ''); } catch { /* not reachable: play offline */ }
    clearTimeout(guard);
    if (finding !== me) { if (w && !w.resumed && !onlineFlowActive()) net.close(); return; } // cancelled meanwhile
    if (!w) {
      // No answer yet: play the same party against bots now. A free server may only be
      // asleep, so leave it a wake-up call — it is up by the time this party ends.
      nudgeAwake(server);
      offlineUntil = Date.now() + 60000; goOffline(me); return;
    }
    if (w.resumed) { finding = null; notice('⚡ Back in your game — your seat was held for you.', 'ok'); return; }
  }
  net.setHero(hero.key);
  net.joinQueue();
  // The server starts a bot-filled party within seconds. If nothing comes, do not wait for ever.
  later(() => {
    if (finding !== me || !visible('scrQueue')) return;
    net.leaveQueue();
    goOffline(me);
  }, QUEUE_GIVE_UP_MS);
}

/** Seat the three bots one after the other, then hand over to the offline party. */
function goOffline(me: { hero: Hero; rivals: Hero[] }) {
  if (finding !== me) return;
  for (const t of findTimers) clearTimeout(t);
  findTimers = [];
  const seats: PartySeat[] = [youSeat()];
  const STEP = 220;
  me.rivals.forEach((r, i) => later(() => {
    if (finding !== me) return;
    seats.push({ name: r.name, heroKey: r.key, bot: true, you: false });
    paintSeats(seats);
    $('queueStatus').textContent = `${seats.length} of 4 players found…`;
    SFX.gem();
  }, STEP * (i + 1)));
  later(() => {
    if (finding !== me) return;
    finding = null;
    $('queueStatus').textContent = 'Party ready!';
    hooks.startOffline?.(me.hero, me.rivals);
  }, STEP * 3 + 300);
}

/**
 * Dismissable notice (replaces blocking alert()s). It floats above whichever
 * screen is showing. `sticky` = it stays until tapped (for a player who is not
 * looking at the phone right now).
 */
function notice(text: string, kind: 'warn' | 'ok' = 'warn', sticky = false) {
  document.getElementById('titleBanner')?.remove();
  const d = document.createElement('div');
  d.id = 'titleBanner';
  d.setAttribute('role', 'status');
  d.style.cssText =
    'position:fixed;left:50%;top:max(10px,env(safe-area-inset-top));transform:translateX(-50%);z-index:46;' +
    'width:max-content;max-width:min(420px,92vw);box-sizing:border-box;color:#fff;text-align:center;' +
    `background:${kind === 'ok' ? 'rgba(24,130,78,.96)' : 'rgba(170,40,50,.96)'};` +
    'border-radius:12px;padding:10px 14px;font-size:13px;font-weight:700;line-height:1.35;cursor:pointer;' +
    'box-shadow:0 6px 18px rgba(0,0,0,.45)';
  d.textContent = text;
  d.onclick = () => d.remove();
  document.body.appendChild(d);
  if (!sticky) setTimeout(() => d.remove(), kind === 'ok' ? 5000 : 12000);
}

function refreshWho() {
  const el = document.getElementById('onlineWho');
  if (el && net.me) el.textContent = `Signed in as ${net.me.name} · ${net.me.xp} XP · ${net.me.wins} wins in ${net.me.games} games`;
}

const TEAM_NAMES = ['TEAM BLUE', 'TEAM RED'];
/** Names come from the server: show them as text, never as markup (a `?server=` link can name any server). */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const TEAM_COLS = ['#4DC3FF', '#FF4D4D'];

// --- AFK: "are you still there?" ---------------------------------------------------
let afkTimer: ReturnType<typeof setInterval> | null = null;
/**
 * The prompt over a game (idle for a while) or over a card (idle for a whole
 * game). One tap anywhere on it answers; `onStay` tells whoever is counting.
 */
export function showAfkPrompt(sec: number, onStay: () => void) {
  hideAfkPrompt();
  const el = document.createElement('div');
  el.id = 'afkAsk';
  el.setAttribute('role', 'alertdialog');
  el.innerHTML = '<div class="box"><div class="afkIc" aria-hidden="true">👋</div><b>ARE YOU STILL THERE?</b>' +
    '<span>Tap to stay in the party.</span><button id="afkStay">TAP TO STAY</button><em id="afkSec" dir="ltr"></em></div>';
  document.body.appendChild(el);
  let left = Math.max(1, Math.round(sec));
  const paint = () => { const e = document.getElementById('afkSec'); if (e) e.textContent = String(left); };
  paint();
  afkTimer = setInterval(() => { left = Math.max(0, left - 1); paint(); }, 1000);
  // The answer counts on the first touch; the prompt itself stays up until the tap is over, so the
  // tap cannot fall through to a button under it (START NOW, LEAVE PARTY on the card).
  let answered = false;
  const gone = () => { if (document.getElementById('afkAsk') === el) hideAfkPrompt(); };
  const stay = (e: Event) => {
    e.stopPropagation();
    if (!answered) { answered = true; el.classList.add('done'); onStay(); setTimeout(gone, 400); }
    if (e.type === 'click') gone();
  };
  el.addEventListener('pointerdown', stay);
  el.addEventListener('click', stay);
  SFX.countdown();
}
export function hideAfkPrompt() {
  if (afkTimer) { clearInterval(afkTimer); afkTimer = null; }
  document.getElementById('afkAsk')?.remove();
}
function onAfkWarn(m: AfkWarnMsg) {
  if (m.sec <= 0) { hideAfkPrompt(); return; }
  if (!liveMatch) return;
  showAfkPrompt(m.sec, () => net.afkHere());
  // Any real input answers it too (the server sees the input): take the prompt away then.
  const off = () => { removeEventListener('keydown', off, true); removeEventListener('pointerdown', off, true); hideAfkPrompt(); net.afkHere(); };
  addEventListener('keydown', off, true);
  addEventListener('pointerdown', off, true);
}
/** The server gave this seat to a bot: back to the title with a message that waits for the player. */
function onAfkRemoved() {
  haltMatch();
  stopCountdown();
  hideAfkPrompt();
  hideReconnect();
  net.leaveQueue();
  liveMatch = false;
  local = null;
  markLive(false);
  setTv(0);
  roomCode = '';
  hideOnlineScreens();
  SFX.playMusic('menu');
  show('scrTitle');
  notice('😴 You were away, so a bot took your seat. Tap PLAY to jump back in!', 'ok', true);
}
/** Offline: nobody touched the controls — the party stops here instead of the bots playing alone. */
export function showAway() {
  local = null;
  stopCountdown();
  hideAfkPrompt();
  hideOnlineScreens();
  hideScreens();
  SFX.playMusic('menu');
  $('scrAway').classList.remove('hidden');
}

/** A seat changed hands while the party runs: keep the names current and say it once. */
function onSeat(m: SeatUpdateMsg) {
  seriesPlayers = m.players;
  if (m.slot === mySlot) return;
  const who = m.name;
  if (m.kind === 'afk') toast(`🤖 A bot is now playing for ${who}`);
  else if (m.kind === 'away') toast(`📡 ${who} lost the connection — a bot is filling in`);
  else if (m.kind === 'back') toast(`👋 ${who} is back`);
  else if (m.kind === 'left') toast(`🚪 ${who} left — a bot plays on`);
  // The card on screen shows the seats: repaint its standings with the new names.
  if (visible('scrSeries') && lastCard) { lastCard.seats = seatsOf(m.players); paintStandings(lastCard); }
}
/** A short line at the top of the screen that goes away by itself (does not block the game). */
function toast(text: string) {
  document.getElementById('partyToast')?.remove();
  const d = document.createElement('div');
  d.id = 'partyToast';
  d.setAttribute('role', 'status');
  d.textContent = text;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 3500);
}

// --- the party screens ---------------------------------------------------------------

function reactBarHtml(id: string): string {
  const btns = REACTIONS.map((e) =>
    `<button class="reactBtn" data-emoji="${e}" style="pointer-events:auto;background:rgba(20,28,54,.85);border:1px solid rgba(255,255,255,.28);color:#fff;font-family:Bungee,system-ui,sans-serif;font-size:16px;border-radius:12px;padding:8px 13px;cursor:pointer;">${e}</button>`,
  ).join('');
  return `<div id="${id}" class="reactBar" data-noi18n style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px;">${btns}</div>`;
}

const heroOf = (key: string) => HEROES.find((x) => x.key === key) ?? HEROES[0];
/** "Zap (bot)" → "Zap": the 🤖 mark says it is a bot. */
const plainName = (s: PartySeat) => (s.bot ? s.name.replace(/\s*\(bot\)$/i, '') : s.name);
/** Name as shown on the party screens: 🤖 for a bot, a YOU tag for the local player. */
function seatNameHtml(s: PartySeat): string {
  return `<span dir="auto" data-noi18n>${esc(plainName(s))}</span>${s.bot ? ' 🤖' : ''}${s.you ? ' <i class="youTag">YOU</i>' : ''}`;
}
/** "playing for Sara" under a bot that took over a human's seat. */
function forHtml(s: PartySeat): string {
  return s.bot && s.forName ? `<small class="pFor"><span>playing for</span> <b dir="auto" data-noi18n>${esc(s.forName)}</b></small>` : '';
}
function seatsOf(players: MatchPlayerInfo[]): PartySeat[] {
  return players.map((p) => ({ name: p.name, heroKey: p.heroKey, bot: p.bot, you: p.slot === mySlot, forName: p.forName, team: p.team }));
}

/** The standings strip of the card: four seats, best first, with their points. */
function paintStandings(v: PartyCardView) {
  const box = $('serScore');
  if (v.mode === '2v2') {
    box.className = 'serScore';
    box.innerHTML = `<div class="pTeams">` + [0, 1].map((t) =>
      `<div class="pTeam" style="--pc:${TEAM_COLS[t]}"><b>${TEAM_NAMES[t]}</b>` +
      `<span>${v.seats.filter((s) => s.team === t).map((s) => seatNameHtml(s)).join(' + ')}</span><em dir="ltr">${v.points[t] ?? 0}</em></div>`).join('') + `</div>`;
    return;
  }
  const order = v.gameNum > 1 ? rankParty(v.points, v.firsts, v.lastOrder) : v.seats.map((_, i) => i);
  const top = v.gameNum > 1 ? Math.max(...v.points) : -1;
  box.className = 'serScore pStand';
  box.innerHTML = order.map((i) => {
    const s = v.seats[i];
    const h = heroOf(s.heroKey);
    const lead = (v.points[i] ?? 0) === top && top > 0;
    return `<div class="pSeat${s.you ? ' you' : ''}${lead ? ' lead' : ''}" style="--pc:${h.col}">${faceIcon(h, 'pFace')}` +
      `<div class="n">${seatNameHtml(s)}</div>${forHtml(s)}<em dir="ltr">${v.points[i] ?? 0}</em></div>`;
  }).join('');
  attachFaces(box);
}

let lastCard: PartyCardView | null = null;
/**
 * The HOW TO PLAY card before each game: "GAME 2 OF 5", the standings so far,
 * the existing move / goal / win / tip card and a countdown. `on` is given by an
 * offline party (which also may skip the wait); online the server decides.
 */
export function showPartyCard(v: PartyCardView, on: PartyHandlers | null = null) {
  local = on;
  lastCard = v;
  const def = gameById(v.gameId);
  $('serTitle').textContent = `GAME ${v.gameNum} OF ${v.ofN}`;
  $('serTitle').classList.toggle('hidden', v.ofN <= 1);
  paintStandings(v);
  $('serGame').innerHTML = howToCardHtml(def.id, def.icon, def.name);
  $('serSkip').classList.toggle('hidden', !on?.skip);
  $('serReact').style.display = on ? 'none' : 'flex';
  startCountdown(v.inSec);
  showOnline('scrSeries');
  $('scrSeries').scrollTop = 0;
  if (v.askStay) showAfkPrompt(v.inSec, () => (on?.stay ? on.stay() : net.afkHere()));
  else hideAfkPrompt();
}

/** The quick result after each game: who finished where and the points it paid. Drawn over the victory parade. */
export function showPartyResult(v: PartyResultView, on: PartyHandlers | null = null) {
  local = on;
  stopCountdown();
  hideAfkPrompt();
  const def = gameById(v.gameId);
  $('resGameNum').textContent = `GAME ${v.gameNum} OF ${v.ofN}`;
  $('resGameNum').classList.toggle('hidden', v.ofN <= 1);
  $('resTitle').innerHTML = `<span>${def.icon}</span> <b>${esc(gameName(def.id, def.name)).toUpperCase()}</b>`;
  const list = $('resRows');
  list.innerHTML = v.rows.map((r, i) => {
    const s = v.seats[r.seat];
    const h = heroOf(s.heroKey);
    // 2 v 2: both players of a team share the place.
    const place = v.mode === '2v2' ? (s.team === v.winnerTeam ? 0 : 1) : i;
    const team = v.mode === '2v2' ? ` <i class="pTeamDot" style="background:${TEAM_COLS[(s.team ?? 0) % 2]}"></i>` : '';
    return `<div class="resRow${place === 0 ? ' first' : ''}${s.you ? ' you' : ''}" style="--i:${i};--pc:${h.col}">` +
      `<b class="rk rk${place + 1}">${place + 1}</b>${faceIcon(h)}` +
      `<div class="rn" style="color:${h.col}">${seatNameHtml(s)}${team}${forHtml(s)}<small class="pLabel">${esc(r.label)}</small></div>` +
      `<div class="rs" dir="ltr">+${r.pts}</div></div>`;
  }).join('');
  attachFaces(list);
  const line = $('resNextLine');
  let left = Math.max(1, Math.round(v.inSec));
  const say = () => { line.textContent = v.last ? `Final results in ${left}…` : `Next game in ${left}…`; };
  say();
  countdownTimer = setInterval(() => { left = Math.max(0, left - 1); if (left > 0) say(); else stopCountdown(); }, 1000);
  $('resNext').classList.toggle('hidden', !on?.next);
  // Not showOnline(): the finished game's victory parade keeps running behind this see-through screen.
  hideScreens();
  $('scrResult').classList.remove('hidden');
}

/** The final podium: top 3 on the steps (gold / silver / bronze), 4th below, then PLAY AGAIN and HOME. */
export function showPartyPodium(v: PartyPodiumView, on: PartyHandlers | null = null) {
  local = on;
  stopCountdown();
  hideAfkPrompt();
  const teams = v.mode === '2v2';
  const mine = v.seats.findIndex((s) => s.you);
  const myPlace = mine < 0 ? -1 : teams ? (v.seats[mine].team === v.winnerTeam ? 0 : 1) : v.order.indexOf(mine);
  const youWon = myPlace === 0;
  const titleEl = $('onlineOverTitle');
  if (teams) {
    titleEl.textContent = (youWon ? '🏆 ' : '') + (TEAM_NAMES[v.winnerTeam] ?? 'TEAM') + ' WIN THE PARTY!';
    titleEl.style.color = TEAM_COLS[v.winnerTeam] ?? '';
  } else {
    titleEl.textContent = ['🏆 YOU WIN THE PARTY!', '🥈 2ND PLACE!', '🥉 3RD PLACE!', '4TH PLACE'][myPlace] ?? 'PARTY OVER';
    titleEl.style.color = '';
  }
  titleEl.className = youWon ? 'win' : myPlace === 3 ? 'lose' : 'mid';
  $('onlineOverSub').textContent = (v.games > 1 ? `${v.games} games played` : 'Game over') + (v.xp ? ` · +${v.xp} XP` : '');

  const pod = $('partyPodium');
  const list = $('onlineResList');
  list.innerHTML = '';
  list.className = 'pBelow';
  const ptsOf = (seat: number) => (teams ? v.points[v.seats[seat].team ?? 0] : v.points[seat]) ?? 0;
  const row = (seat: number, place: number) => {
    const s = v.seats[seat];
    const h = heroOf(s.heroKey);
    const team = teams ? ` <i class="pTeamDot" style="background:${TEAM_COLS[(s.team ?? 0) % 2]}"></i>` : '';
    return `<div class="resRow${place === 0 ? ' first' : ''}${s.you ? ' you' : ''}" style="--pc:${h.col}"><b class="rk rk${place + 1}">${place + 1}</b>${faceIcon(h)}` +
      `<div class="rn" style="color:${h.col}">${seatNameHtml(s)}${team}${forHtml(s)}</div><div class="rs">${ptsOf(seat)} pts</div></div>`;
  };
  if (teams) {
    // Two teams: a podium of three makes no sense — the winners, then the others.
    pod.classList.add('hidden');
    pod.innerHTML = '';
    list.innerHTML = v.order.map((seat) => row(seat, v.seats[seat].team === v.winnerTeam ? 0 : 1)).join('');
  } else {
    pod.classList.remove('hidden');
    list.innerHTML = v.order.slice(3).map((seat, i) => row(seat, 3 + i)).join('');
  }
  attachFaces(list);

  const rb = $('onlineRematch') as HTMLButtonElement;
  rb.disabled = false;
  rb.textContent = '🔁 PLAY AGAIN';
  const inRoom = !!v.room;
  $('onlineToParty').classList.toggle('hidden', !inRoom);
  $('onlineFindNew').textContent = inRoom ? '🚪 LEAVE PARTY' : '🏠 HOME';
  $('endReact').style.display = on ? 'none' : 'flex';
  $('rematchStatus').textContent = on ? '' : inRoom
    ? `Everyone must tap PLAY AGAIN — or the party returns to its room in ${v.lobbyInSec ?? 30}s.`
    : 'A new party with the same players starts when everyone taps PLAY AGAIN.';
  showOnline('scrOnlineOver');
  $('scrOnlineOver').scrollTop = 0;
  // After showOnline(): it stops the hero-select renderer, the podium restarts it with live posed heroes.
  if (!teams) {
    mountPodium(pod, v.order.slice(0, 3).map((seat) => {
      const s = v.seats[seat];
      return { hero: heroOf(s.heroKey), name: plainName(s) + (s.bot ? ' 🤖' : ''), you: s.you, sub: `${ptsOf(seat)} pts` };
    }), v.order.length);
  }
  const first = v.seats[v.order[0]];
  const col = first ? heroOf(first.heroKey).col : '#FFD23F';
  confetti($('partyConfetti'), [col, '#FFD23F', '#FFFFFF', col], youWon ? 60 : 30);
}

// --- the online party: the server's messages drive the same screens ------------------

function renderIntermission(m: SeriesNextMsg) {
  const fromQueue = !!finding && visible('scrQueue');
  cancelPlay();
  haltMatch(); // halt the just-finished game's 3D during the countdown
  hideReconnect();
  markLive(true);
  setTv(m.tv);
  if (m.room) { roomCode = m.room; flow = 'friends'; }
  else if (!roomCode) flow = 'play'; // a party without a room came from PLAY (also after a page reload)
  if (typeof m.youSlot === 'number') mySlot = m.youSlot; // back after a drop / reload
  else if (m.gameNum === 1) {
    // A fresh party: find our seat by name + hero (match:start confirms it).
    const me = m.players.findIndex((p) => !p.bot && p.name === net.me?.name && p.heroKey === hero.key);
    const any = m.players.findIndex((p) => !p.bot && p.name === net.me?.name);
    mySlot = me >= 0 ? me : any >= 0 ? any : mySlot;
  }
  seriesPlayers = m.players;
  const deadline = Date.now() + m.inSec * 1000;
  const view = (): PartyCardView => ({
    gameNum: m.gameNum, ofN: m.ofN, gameId: m.nextGameId, mode: m.mode, seats: seatsOf(m.players),
    points: m.points ?? m.score, firsts: m.score, lastOrder: (m.lastRanking ?? []).map((r) => (m.mode === '2v2' ? r.team : r.slot)),
    inSec: Math.max(1, Math.round((deadline - Date.now()) / 1000)), askStay: !!m.afk?.includes(mySlot),
  });
  if (fromQueue && m.gameNum === 1) {
    // Show who sits in the four seats for a moment, then the first card.
    paintSeats(seatsOf(m.players));
    $('queueStatus').textContent = 'Party ready!';
    $('findHero').classList.add('hidden');
    SFX.gem();
    const t = setTimeout(() => { if (visible('scrQueue')) showPartyCard(view()); }, 900);
    findTimers.push(t);
    return;
  }
  showPartyCard(view());
}

function renderGameResult(m: PartyResultMsg) {
  hideReconnect();
  markLive(true);
  if (typeof m.youSlot === 'number') { mySlot = m.youSlot; haltMatch(); } // back after a drop: nothing is running behind
  seriesPlayers = m.players;
  showNetChip(false);
  showPartyResult({
    gameNum: m.gameNum, ofN: m.ofN, gameId: m.gameId, mode: m.mode, seats: seatsOf(m.players),
    rows: m.ranking.map((r) => ({ seat: r.slot, pts: r.pts, label: r.label })), winnerTeam: m.winnerTeam, inSec: m.inSec, last: m.last,
  });
}

function renderSeriesEnd(m: SeriesEndMsg) {
  haltMatch();
  hideReconnect();
  markLive(true);
  if (typeof m.youSlot === 'number') mySlot = m.youSlot; // back after a drop / reload
  seriesPlayers = m.players;
  const teams = m.mode === '2v2';
  const order = m.standings.map((r) => r.slot);
  const youWon = teams ? m.players[mySlot]?.team === m.winnerTeam : order[0] === mySlot;
  const myHero = m.players[mySlot]?.heroKey ?? hero.key;
  (youWon ? characterVoice.victory(myHero) : characterVoice.losing(myHero)).catch(() => {});
  // An older server sends wins only: they stand in for the points.
  const points = m.points ?? (teams ? m.score : m.players.map((_, i) => m.standings.find((r) => r.slot === i)?.wins ?? 0));
  showPartyPodium({
    mode: m.mode, seats: seatsOf(m.players), order, points, games: m.games ?? 5, winnerTeam: m.winnerTeam,
    xp: m.standings.find((r) => r.slot === mySlot)?.xp, room: m.room, lobbyInSec: m.lobbyInSec,
  });
}

function updateRematch(m: RematchUpdateMsg) {
  if (local) return;
  const voted = m.votedSlots.length, need = Math.max(1, m.humanSlots.length);
  const rb = document.getElementById('onlineRematch') as HTMLButtonElement | null;
  if (rb) rb.textContent = `🔁 PLAY AGAIN (${voted}/${need})`;
  const status = document.getElementById('rematchStatus');
  if (status && voted > 0) status.textContent = `Play again: ${voted}/${need} ready.`;
}

function popReaction(m: ReactionShowMsg) {
  const pops = document.getElementById('reactPops');
  if (!pops) return;
  const who = seriesPlayers[m.slot]?.name?.split(' ')[0] ?? '';
  const el = document.createElement('div');
  el.textContent = `${m.emoji} ${who}`.trim();
  el.style.cssText = `position:absolute;left:${10 + Math.random() * 62}%;bottom:24%;opacity:1;font-family:Bungee,system-ui,sans-serif;font-size:22px;color:#fff;text-shadow:0 2px 6px rgba(0,0,0,.7);transition:transform 1.8s ease-out,opacity 1.8s ease-out;`;
  pops.appendChild(el);
  requestAnimationFrame(() => { el.style.transform = 'translateY(-130px)'; el.style.opacity = '0'; });
  setTimeout(() => el.remove(), 1900);
}

function startCountdown(sec: number) {
  stopCountdown();
  let n = Math.max(1, Math.round(sec));
  const set = (t: string) => {
    const e = document.getElementById('serCount');
    if (!e) return;
    e.textContent = t;
    // 3-2-1: the big popping digits + beeps of the offline countdown. GO! itself
    // is shown over the arena when the game starts.
    const last3 = n > 0 && n <= 3;
    e.classList.toggle('count3', last3);
    if (last3) { e.style.animation = 'none'; void e.offsetWidth; e.style.animation = ''; SFX.countdown(); }
  };
  set(String(n));
  countdownTimer = setInterval(() => {
    n -= 1;
    set(n > 0 ? String(n) : 'GO!');
    if (n <= 0) stopCountdown();
  }, 1000);
}

function stopCountdown() {
  if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
}

/** Hide the party screens (an offline party is about to start its game). */
export function clearPartyScreens() {
  stopCountdown();
  hideAfkPrompt();
  hideOnlineScreens();
}

/** Title-screen LEADERBOARD: fetch the top players from the game server. */
export async function showLeaderboard() {
  hideScreens();
  $('scrBoard').classList.remove('hidden');
  const list = $('boardList');
  // Without a server there is no board to show: say so plainly, and offer what does work.
  const off = (configured: boolean) => {
    list.innerHTML = `<div class="noSrvIc" aria-hidden="true">📡</div><p class="tag"><b>${configured ? 'The leaderboard is not answering right now' : 'Online play is not switched on yet'}</b></p>` +
      `<p class="tag">${configured ? 'Please try again in a minute.' : 'The leaderboard arrives together with online play.'}</p>` +
      `<p class="tag">You can still play: tap PLAY for a party of 5 games against bots.</p>`;
    $('boardTag').classList.add('hidden');
    $('boardPlay').classList.remove('hidden');
  };
  $('boardTag').classList.remove('hidden');
  $('boardPlay').classList.add('hidden');
  const server = resolveServerUrl();
  if (!server) { off(false); return; }
  list.innerHTML = '<p class="tag">Loading…</p>';
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch(`${server.replace(/\/$/, '')}/leaderboard`, { signal: ctl.signal });
    clearTimeout(to);
    const rows: { name: string; wins: number; games: number; bestStreak: number; streak: number }[] = (await res.json()).rows;
    if (!rows.length) { list.innerHTML = '<p class="tag">No parties finished yet — be the first to win one!</p>'; return; }
    list.innerHTML = '';
    rows.forEach((r, i) => {
      const d = document.createElement('div');
      d.className = 'resRow' + (i === 0 ? ' first' : '');
      const medal = ['🥇', '🥈', '🥉'][i] ?? `${i + 1}.`;
      const name = document.createElement('div');
      name.className = 'rn';
      name.textContent = `${medal} ${r.name}`;
      const stat = document.createElement('div');
      stat.className = 'rs';
      stat.textContent = `${r.wins} wins · 🔥${r.bestStreak} best`;
      d.append(name, stat);
      list.appendChild(d);
    });
  } catch {
    off(true);
  }
}
