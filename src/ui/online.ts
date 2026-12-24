import { HEROES, heroImg, type Hero } from '../data/characters';
import { portraitImg, attachPortraitFallback } from './portrait';
import { characterVoice } from '../core/voice-barks';
import { GAMES, FAMILIES, gameById } from '../data/maps';
import { howToCardHtml } from '../data/howto';
import { net, resolveServerUrl, rememberServerUrl, savedName, markLive, isMarkedLive } from '../net/client';
import { showNetChip } from '../net/netchip';
import type {
  MatchStartMsg, ReactionShowMsg, RematchUpdateMsg, SeriesEndMsg, SeriesNextMsg,
} from '../net/protocol';
import { show, hideScreens } from './screens';
import { store } from '../core/storage';
import { SFX } from '../core/audio';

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

// Online screens: sign-in (once), quick-play queue, and party rooms with
// 4-letter codes. Kept separate from the local-play flow in screens.ts.

interface OnlineHooks {
  onMatchStart: (m: MatchStartMsg) => void;
  stopMatch?: () => void; // halt the 3D controller (series intermission / leave)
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

const ids = ['scrOnlineHome', 'scrQueue', 'scrParty', 'scrSeries', 'scrOnlineOver', 'scrBoard'];
/** True from match:start until the player is back on an online menu screen. */
let liveMatch = false;
const visible = (id: string) => document.getElementById(id)?.classList.contains('hidden') === false;
function showOnline(id: string) {
  liveMatch = false;
  showNetChip(false);
  // Only the series screens mean "this device holds a seat" (see markLive).
  if (id !== 'scrSeries' && id !== 'scrOnlineOver') markLive(false);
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
    const seat = liveMatch || visible('scrSeries') || visible('scrOnlineOver');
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
  net.close();
  stopCountdown();
  haltMatch(); // stop the 3D match + HUD instead of leaving a zombie running
  liveMatch = false;
  setTv(0);
  hideOnlineScreens();
  SFX.playMusic('menu');
  show('scrTitle');
  if (say) notice('📡 Connection lost — the online game was stopped. Tap PLAY ONLINE to reconnect.');
}

// --- quick play must never hang on "Waiting for players…" --------------------------
// The server puts a lone player into a bot-filled series within 5 s. If nothing
// has started 9 s after asking, the request was lost (a drop at the wrong
// moment): ask again, and after three tries say so instead of waiting forever.
let queueWatch: ReturnType<typeof setInterval> | null = null;
let queueSince = 0;
function watchQueue() {
  queueSince = Date.now();
  let tries = 0;
  if (queueWatch) clearInterval(queueWatch);
  queueWatch = setInterval(() => {
    if (!visible('scrQueue')) { clearInterval(queueWatch!); queueWatch = null; return; }
    if (!net.connected) { queueSince = Date.now(); return; } // re-connecting: onReady queues again
    if (Date.now() - queueSince < 9000) return;
    if (++tries > 2) {
      clearInterval(queueWatch!); queueWatch = null;
      net.leaveQueue();
      showOnline('scrOnlineHome');
      setErr('No game started — the server did not answer. Please try again.');
      return;
    }
    queueSince = Date.now();
    net.joinQueue();
  }, 1000);
}
export function hideOnlineScreens() {
  for (const s of ids) document.getElementById(s)?.classList.add('hidden');
}
/** Is the player currently inside the online flow (lobby screens or a live match)? */
function onlineFlowActive(): boolean {
  if (liveMatch) return true;
  return ids.some((s) => s !== 'scrBoard' && document.getElementById(s)?.classList.contains('hidden') === false);
}
/**
 * Back out of whatever online state we are in (queue, party room, series) —
 * called when the player returns to the title, e.g. with the phone BACK button.
 */
export function leaveOnline() {
  stopCountdown();
  hideReconnect();
  if (onlineFlowActive()) {
    net.leaveQueue();
    net.leaveRoom();
    net.leaveSeries();
    haltMatch();
  }
  liveMatch = false;
  markLive(false); // left on purpose: the seat is not wanted back
  setTv(0);
  roomCode = '';
  hideOnlineScreens();
}

export function buildOnlineScreens(h: OnlineHooks) {
  hooks = h;
  const root = document.getElementById('screens')!;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
  <div id="scrOnlineHome" class="screen hidden">
    <h2>🌐 PLAY ONLINE</h2>
    <p class="tag" id="onlineWho"></p>
    <div class="charGrid" id="onlineCharGrid"></div>
    <div class="gameRow">
      <div class="gameBtn" id="btnQuickPlay"><div class="ico">⚡</div>
        <div><div class="nm">QUICK PLAY</div><div class="ds">Match with random players · random map · bots fill empty seats.</div></div></div>
      <div class="gameBtn" id="btnCreateParty"><div class="ico">🎉</div>
        <div><div class="nm">CREATE PARTY</div><div class="ds">Get a 4-letter code, friends join you.</div></div></div>
      <div class="gameBtn" id="btnJoinParty"><div class="ico">🔑</div>
        <div><div class="nm">JOIN PARTY</div><div class="ds">Enter a friend's room code.</div></div></div>
    </div>
    <p class="tag" id="onlineErr" style="color:var(--red)"></p>
    <button class="alt" id="onlineBack">◀ BACK</button>
  </div>

  <div id="scrQueue" class="screen hidden">
    <h2>FINDING PLAYERS…</h2>
    <p class="tag" id="queueStatus">Waiting…</p>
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
    <div class="settingRow" id="mapRow"><span>MAP</span><select id="partyGameSel"></select></div>
    <div id="teamCols" class="teamCols hidden">
      <div class="teamCol" id="teamCol0"><div class="teamName" style="color:#4DC3FF">TEAM BLUE</div></div>
      <div class="teamCol" id="teamCol1"><div class="teamName" style="color:#FF4D4D">TEAM RED</div></div>
    </div>
    <div class="vsRow" id="partyList"></div>
    <button class="alt" id="teamSwitch" style="display:none">🔁 SWITCH TEAM</button>
    <button class="big" id="partyStart">START MATCH ▶</button>
    <button class="alt" id="partyLeave">LEAVE</button>
  </div>

  <div id="scrSeries" class="screen hidden">
    <div id="serScore" class="serScore"></div>
    <h2 id="serTitle">GAME 1 / 5</h2>
    <div id="serGame" class="serGame"></div>
    <p class="tag" id="serLast"></p>
    <div id="serCount" class="serCount">5</div>
    <p class="tinyTag">Get ready…</p>
    ${reactBarHtml('serReact')}
  </div>

  <div id="scrOnlineOver" class="screen hidden">
    <h2 id="onlineOverTitle">SERIES OVER</h2>
    <p class="tag" id="onlineOverSub">Best of 5 complete.</p>
    <div id="onlineResList"></div>
    ${reactBarHtml('endReact')}
    <button class="big" id="onlineRematch">🔁 REMATCH</button>
    <p class="tinyTag" id="rematchStatus"></p>
    <button class="alt hidden" id="onlineToParty">🎉 BACK TO PARTY ROOM</button>
    <button class="alt" id="onlineFindNew">🔎 FIND NEW GAME</button>
  </div>`;
  root.appendChild(wrap);

  const board = document.createElement('div');
  board.id = 'scrBoard';
  board.className = 'screen hidden';
  board.innerHTML = `
    <h2>🏆 LEADERBOARD</h2>
    <p class="tag">Top players by online series wins</p>
    <div id="boardList" style="width:min(92vw,420px);display:flex;flex-direction:column;gap:6px"></div>
    <button class="alt" id="boardBack">◀ BACK</button>`;
  root.appendChild(board);
  document.getElementById('boardBack')!.addEventListener('click', () => show('scrTitle'));

  // The between-games countdown must never be a trap: give it its own exit
  // (appended here so the screen's markup above stays untouched).
  const serLeave = document.createElement('button');
  serLeave.className = 'alt';
  serLeave.id = 'serLeave';
  serLeave.textContent = '✕ LEAVE SERIES';
  serLeave.addEventListener('click', () => {
    net.leaveSeries();
    haltMatch();
    stopCountdown();
    showOnline('scrOnlineHome');
    refreshWho();
  });
  document.getElementById('scrSeries')!.appendChild(serLeave);

  // Floating reaction pop-ups layer (over everything).
  if (!document.getElementById('reactPops')) {
    const pops = document.createElement('div');
    pops.id = 'reactPops';
    pops.style.cssText = 'position:fixed;inset:0;z-index:45;pointer-events:none;overflow:hidden;';
    document.body.appendChild(pops);
  }

  // Hero picker for online play.
  const grid = document.getElementById('onlineCharGrid')!;
  HEROES.forEach((hh, i) => {
    const d = document.createElement('div');
    d.className = 'cc' + (i === 0 ? ' sel' : '');
    d.innerHTML = `${portraitImg(hh)}<div class="n" style="color:${hh.col}">${hh.name.toUpperCase()}</div>`;
    d.onclick = () => {
      hero = hh;
      grid.querySelectorAll('.cc').forEach((e) => e.classList.remove('sel'));
      d.classList.add('sel');
      net.setHero(hh.key);
    };
    grid.appendChild(d);
  });
  attachPortraitFallback(grid);

  document.getElementById('onlineBack')!.addEventListener('click', () => show('scrTitle'));
  document.getElementById('btnQuickPlay')!.addEventListener('click', () => {
    net.setHero(hero.key);
    net.joinQueue();
    document.getElementById('queueStatus')!.textContent = 'Waiting for players…';
    showOnline('scrQueue');
    watchQueue();
  });
  document.getElementById('queueCancel')!.addEventListener('click', () => {
    net.leaveQueue();
    showOnline('scrOnlineHome');
  });
  document.getElementById('btnCreateParty')!.addEventListener('click', async () => {
    net.setHero(hero.key);
    const code = await net.createRoom();
    if (code) {
      document.getElementById('partyCode')!.textContent = code;
      showOnline('scrParty');
    }
  });
  document.getElementById('btnJoinParty')!.addEventListener('click', async () => {
    const code = prompt('Enter the 4-letter party code:');
    if (code) await joinPartyCode(code);
  });
  document.getElementById('partyInvite')!.addEventListener('click', () => {
    const code = document.getElementById('partyCode')!.textContent ?? '';
    if (code) shareInvite(code);
  });
  document.getElementById('partyStart')!.addEventListener('click', () => net.startRoom());
  document.getElementById('teamSwitch')!.addEventListener('click', () => net.toggleTeam());
  document.querySelectorAll('#modeRow .diff').forEach((d) =>
    d.addEventListener('click', () => net.setRoomMode((d as HTMLElement).dataset.mode as 'ffa' | '2v2')),
  );
  document.getElementById('partyGameSel')!.addEventListener('change', (e) =>
    net.setRoomGame((e.target as HTMLSelectElement).value),
  );
  document.getElementById('partyLeave')!.addEventListener('click', () => {
    net.leaveRoom();
    showOnline('scrOnlineHome');
  });
  // Series end: REMATCH needs everyone to click; FIND NEW GAME leaves.
  document.getElementById('onlineRematch')!.addEventListener('click', () => {
    net.voteRematch();
    (document.getElementById('onlineRematch') as HTMLButtonElement).disabled = true;
    document.getElementById('rematchStatus')!.textContent = 'Waiting for the others to accept…';
  });
  document.getElementById('onlineFindNew')!.addEventListener('click', () => {
    net.leaveSeries();
    haltMatch();
    stopCountdown();
    showOnline('scrOnlineHome');
    refreshWho();
  });
  // Party-room series: the room is still there. This takes everyone back to it
  // (the server answers with a room:update in its lobby phase).
  document.getElementById('onlineToParty')!.addEventListener('click', () => net.backToLobby());
  // Clickable reactions (delegated) — sent to everyone, shown between games.
  document.getElementById('screens')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.reactBtn') as HTMLElement | null;
    if (btn?.dataset.emoji) net.sendReaction(btn.dataset.emoji);
  });

  // Series flow.
  net.cb.onSeriesNext = (m) => renderIntermission(m);
  net.cb.onSeriesEnd = (m) => renderSeriesEnd(m);
  net.cb.onReaction = (m) => popReaction(m);
  net.cb.onRematch = (m) => updateRematch(m);

  // Lobby events.
  // The server only pushes a queue update when someone joins/leaves, so the
  // bot-fill countdown ticks locally between updates.
  let queueTick: ReturnType<typeof setInterval> | null = null;
  net.cb.onQueue = (m) => {
    const el = document.getElementById('queueStatus');
    if (!el) return;
    if (queueTick) { clearInterval(queueTick); queueTick = null; }
    const render = (sec: number) => {
      const botNote = sec >= 0 ? ` Bots join in ${sec}s…` : '';
      el.textContent = `${m.count}/${m.needed} players in queue.${botNote}`;
    };
    render(m.botFillInSec);
    if (m.botFillInSec > 0) {
      const t0 = Date.now();
      queueTick = setInterval(() => {
        const left = Math.max(0, m.botFillInSec - Math.floor((Date.now() - t0) / 1000));
        render(left);
        if (left === 0 && queueTick) { clearInterval(queueTick); queueTick = null; }
      }, 500);
    }
  };
  net.cb.onRoom = (m) => {
    document.getElementById('partyCode')!.textContent = m.code;
    roomCode = m.code;
    setTv(m.tv);
    const is2v2 = m.mode === '2v2';
    // While the room's series runs, the lobby controls are parked: a late
    // joiner just waits here for the next game.
    const inSeries = m.phase === 'series';
    const meHost = m.players.some((p) => p.you && p.host) && !inSeries;
    document.getElementById('partyWait')!.classList.toggle('hidden', !inSeries);

    // Mode toggle: reflect server state; only the host can click it.
    document.querySelectorAll('#modeRow .diff').forEach((d) => {
      const el = d as HTMLElement;
      el.classList.toggle('sel', el.dataset.mode === m.mode);
      el.style.pointerEvents = meHost ? '' : 'none';
      el.style.opacity = meHost || el.dataset.mode === m.mode ? '1' : '.4';
    });

    // Map picker: host chooses RANDOM or a specific game, grouped by world.
    const sel2 = document.getElementById('partyGameSel') as HTMLSelectElement;
    sel2.disabled = !meHost;
    sel2.innerHTML = '<option value="random">🎲 RANDOM</option>';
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

    const flat = document.getElementById('partyList')!;
    const cols = document.getElementById('teamCols')!;
    flat.innerHTML = '';
    cols.classList.toggle('hidden', !is2v2);
    flat.classList.toggle('hidden', is2v2);
    (document.getElementById('teamSwitch') as HTMLElement).style.display = is2v2 ? '' : 'none';

    if (is2v2) {
      for (const t of [0, 1]) {
        const col = document.getElementById('teamCol' + t)!;
        col.querySelectorAll('.vsCard').forEach((e) => e.remove());
        for (const p of m.players.filter((q) => q.team === t)) col.appendChild(makeCard(p));
      }
    } else {
      for (const p of m.players) flat.appendChild(makeCard(p));
    }

    const start = document.getElementById('partyStart') as HTMLButtonElement;
    start.style.display = meHost ? '' : 'none';
    // The room is a lobby again (the results time ran out, or someone tapped
    // BACK TO PARTY ROOM): everyone lands in the party room, same code.
    if (m.phase === 'lobby' && (visible('scrOnlineOver') || visible('scrSeries'))) {
      haltMatch();
      stopCountdown();
      showOnline('scrParty');
    }
  };
  net.cb.onMatchStart = (m) => {
    mySlot = m.youSlot;
    stopCountdown();
    hideReconnect();
    setTv(m.tv);
    markLive(true);
    // Back in the SAME running game after a short drop: keep the scene on
    // screen, the controller only clears its snapshot buffer and prediction.
    const same = lastStart && lastStart.gameId === m.gameId && lastStart.youSlot === m.youSlot && lastStart.gameNum === m.gameNum;
    if (m.resume && liveMatch && same && net.cb.onResync) { net.cb.onResync(); return; }
    lastStart = m;
    hideOnlineScreens();
    hideScreens();
    liveMatch = true;
    hooks.onMatchStart(m);
    showNetChip(true, tvOn);
  };
  net.cb.onDisconnect = () => {
    // Closed on purpose, or a first connect attempt (which retries by itself).
    if (!net.socket || !net.me) return;
    if (queueTick) { clearInterval(queueTick); queueTick = null; }
    // On the title or playing offline there is nothing to hold on to: drop the
    // connection quietly; the next PLAY ONLINE signs in again.
    if (!onlineFlowActive()) { net.close(); return; }
    // In the online flow: keep everything on screen and wait for the re-connect.
    // The server holds the seat (a bot plays it) and hands it back in onReady.
    showReconnect();
  };
  net.cb.onReady = (w, again) => {
    if (!again) return; // the first sign-in is handled by enterOnline()
    hideReconnect();
    if (w.resumed) return; // the series messages that follow repaint the right screen
    net.setHero(hero.key);
    // Not in a series (or the server no longer has it): put the player back
    // where they were — the queue and a party lobby are simply re-entered.
    if (visible('scrQueue')) { queueSince = Date.now(); net.joinQueue(); return; }
    const wasInSeries = liveMatch || visible('scrSeries') || visible('scrOnlineOver');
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

/** The series this device was in is gone (away too long, or an old server): say so, back to the online home. */
function seriesLost() {
  haltMatch();
  stopCountdown();
  showOnline('scrOnlineHome');
  refreshWho();
  notice('📡 You were away too long — that series ended without you. Start a new one!');
}

/** After a re-connect: walk back into the party room we were in (it keeps its code). */
async function rejoinParty(wasInSeries: boolean) {
  const code = roomCode || (document.getElementById('partyCode')!.textContent ?? '');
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

async function joinPartyCode(code: string) {
  net.setHero(hero.key);
  const ok = await net.joinRoom(code.trim().toUpperCase());
  if (ok) {
    document.getElementById('partyCode')!.textContent = ok;
    showOnline('scrParty');
  } else {
    showOnline('scrOnlineHome');
    setErr('Room not found (or already started / full).');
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
  const title = document.getElementById('scrTitle')!;
  title.insertBefore(d, title.querySelector('button'));
  // Read (and remember) a ?server= from the link BEFORE the query is stripped,
  // otherwise the invited friend is asked to type a server URL.
  resolveServerUrl();
  history.replaceState(null, '', location.pathname); // don't re-offer after reload
}

/** Entry point from the title screen: connect (asking name/server once), then show the online home. */
export async function enterOnline(joinCode?: string) {
  setErr('');
  if (net.connected) {
    showOnline('scrOnlineHome');
    refreshWho();
    if (joinCode) await joinPartyCode(joinCode);
    return;
  }
  let server = resolveServerUrl();
  if (!server) {
    const url = prompt(
      'Server URL for online play\n(e.g. https://your-app.onrender.com — see README to deploy yours):',
    );
    if (!url) return;
    rememberServerUrl(url);
    server = resolveServerUrl();
    if (!server) return;
  }
  const name = savedName() ?? prompt('Pick a player name:') ?? '';
  const loading = document.getElementById('loading')!;
  // Connecting overlay with a live countdown + CANCEL — a sleeping free
  // server takes ~1 min to wake, and a dead one must never trap the player.
  loading.innerHTML =
    `<div style="display:flex;flex-direction:column;align-items:center;gap:16px;padding:0 20px;text-align:center">
      <span id="connMsg">CONNECTING…</span>
      <span id="connSub" style="font-size:12px;opacity:.75">a sleeping free server can take up to a minute to wake</span>
      <button id="connCancel" style="pointer-events:auto">✕ CANCEL</button>
    </div>`;
  loading.style.display = 'flex';
  const t0 = Date.now();
  const tick = setInterval(() => {
    const el = document.getElementById('connSub');
    if (el) el.textContent = `waking the server… ${Math.round((Date.now() - t0) / 1000)}s (up to 75s)`;
  }, 1000);
  document.getElementById('connCancel')!.addEventListener('click', () => net.cancelConnect?.());
  try {
    const w = await net.connect(server, name);
    // This device still held a seat in a running series (it gave up waiting, or
    // the page was re-opened): the series messages that follow take over.
    if (w.resumed && !joinCode) { notice('⚡ Back in your game — your seat was held for you.', 'ok'); return; }
    if (w.resumed) net.leaveSeries();
    showOnline('scrOnlineHome');
    refreshWho();
    if (joinCode) await joinPartyCode(joinCode);
  } catch (e) {
    show('scrTitle');
    if ((e as Error).message !== 'cancelled') {
      store.remove('ba-server');
      notice(
        '🌐 Online is unavailable right now (the game server did not answer). ' +
        'PLAY OFFLINE works — or try online again in a minute.',
      );
    }
  } finally {
    clearInterval(tick);
    loading.style.display = 'none';
    loading.textContent = 'LOADING ARENA…';
  }
}

/**
 * Dismissable notice (replaces blocking alert()s). It floats above whichever
 * screen is showing — it used to be inserted into the title screen, so a
 * notice raised on the party screen ("invite link copied") was never seen.
 */
function notice(text: string, kind: 'warn' | 'ok' = 'warn') {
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
  setTimeout(() => d.remove(), kind === 'ok' ? 5000 : 12000);
}

function refreshWho() {
  const el = document.getElementById('onlineWho');
  if (el && net.me) el.textContent = `Signed in as ${net.me.name} · ${net.me.xp} XP · ${net.me.wins} wins in ${net.me.games} games`;
}

const TEAM_NAMES = ['TEAM BLUE', 'TEAM RED'];
/** Names come from the server: show them as text, never as markup (a `?server=` link can name any server). */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const TEAM_COLS = ['#4DC3FF', '#FF4D4D'];

// --- Best-of-5 series screens -------------------------------------------------

function reactBarHtml(id: string): string {
  const btns = REACTIONS.map((e) =>
    `<button class="reactBtn" data-emoji="${e}" style="pointer-events:auto;background:rgba(20,28,54,.85);border:1px solid rgba(255,255,255,.28);color:#fff;font-family:Bungee,system-ui,sans-serif;font-size:16px;border-radius:12px;padding:8px 13px;cursor:pointer;">${e}</button>`,
  ).join('');
  return `<div id="${id}" class="reactBar" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px;">${btns}</div>`;
}

function seriesScoreHtml(mode: string, score: number[], players: SeriesNextMsg['players']): string {
  if (mode === '2v2') {
    return `<div style="display:flex;gap:14px;justify-content:center;align-items:center;font-family:Bungee,system-ui,sans-serif;font-size:22px;">
      <span style="color:${TEAM_COLS[0]}">BLUE ${+score[0] || 0}</span><span style="opacity:.55">–</span>
      <span style="color:${TEAM_COLS[1]}">${+score[1] || 0} RED</span></div>`;
  }
  return `<div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">` +
    players.map((p, i) => {
      const hh = HEROES.find((x) => x.key === p.heroKey) ?? HEROES[0];
      return `<span style="background:rgba(20,28,54,.7);border-radius:10px;padding:4px 9px;color:${hh.col};font-size:12px;">${esc(String(p.name).split(' ')[0])} ${+score[i] || 0}🏆</span>`;
    }).join('') + `</div>`;
}

function renderIntermission(m: SeriesNextMsg) {
  haltMatch(); // halt the just-finished game's 3D during the countdown
  hideReconnect();
  markLive(true);
  setTv(m.tv);
  if (m.room) roomCode = m.room;
  if (typeof m.youSlot === 'number') mySlot = m.youSlot; // back after a drop / reload
  seriesPlayers = m.players;
  const def = gameById(m.nextGameId);
  document.getElementById('serTitle')!.textContent = `GAME ${m.gameNum} / ${m.ofN}`;
  // Same HOW TO PLAY card as the offline versus screen; the server countdown
  // below is the reading time.
  document.getElementById('serGame')!.innerHTML = howToCardHtml(def.id, def.icon, def.name);
  document.getElementById('serScore')!.innerHTML = seriesScoreHtml(m.mode, m.score, m.players);
  const last = document.getElementById('serLast') as HTMLElement;
  if (m.lastRanking && m.lastRanking.length) {
    last.textContent = m.mode === '2v2'
      ? `${TEAM_NAMES[m.lastWinnerTeam ?? 0]} took the last game.`
      : `${m.lastRanking[0].name} won the last game.`;
    last.style.display = '';
  } else {
    last.style.display = 'none';
  }
  startCountdown(m.inSec);
  showOnline('scrSeries');
}

function renderSeriesEnd(m: SeriesEndMsg) {
  haltMatch();
  stopCountdown();
  hideReconnect();
  markLive(true);
  if (typeof m.youSlot === 'number') mySlot = m.youSlot; // back after a drop / reload
  seriesPlayers = m.players;
  const myTeam = m.players[mySlot]?.team ?? 0;
  const topSlot = [...m.standings].sort((a, b) => b.wins - a.wins)[0]?.slot;
  const youWon = m.mode === '2v2' ? myTeam === m.winnerTeam : topSlot === mySlot;
  const myHero = m.players[mySlot]?.heroKey ?? hero.key;
  (youWon ? characterVoice.victory(myHero) : characterVoice.losing(myHero)).catch(() => {});
  const titleEl = document.getElementById('onlineOverTitle')!;
  titleEl.textContent = m.mode === '2v2'
    ? (youWon ? '🏆 ' : '') + TEAM_NAMES[m.winnerTeam] + ' WIN THE SERIES!'
    : youWon ? '🏆 YOU WIN THE SERIES!' : 'SERIES OVER';
  (titleEl as HTMLElement).style.color = m.mode === '2v2' ? TEAM_COLS[m.winnerTeam] : '';
  document.getElementById('onlineOverSub')!.textContent = m.mode === '2v2'
    ? `Final: BLUE ${m.score[0]} – ${m.score[1]} RED`
    : 'Best of 5 complete.';
  const list = document.getElementById('onlineResList')!;
  list.className = '';
  list.innerHTML = '';
  [...m.standings].sort((a, b) => b.wins - a.wins).forEach((r, i) => {
    const hh = HEROES.find((x) => x.key === r.heroKey) ?? HEROES[0];
    const d = document.createElement('div');
    d.className = 'resRow' + (i === 0 ? ' first' : '');
    const teamChip = m.mode === '2v2' ? `<span style="color:${TEAM_COLS[r.team]};font-size:10px"> ${TEAM_NAMES[r.team]}</span>` : '';
    d.innerHTML = `<img src="${heroImg(hh)}"><div class="rn" style="color:${hh.col}">${i + 1}. ${esc(r.name)}${r.slot === mySlot ? ' (YOU)' : ''}${teamChip}</div><div class="rs">${+r.wins || 0} 🏆</div>`;
    list.appendChild(d);
  });
  (list as HTMLElement).style.cssText = 'display:flex;flex-direction:column;gap:8px';
  const rb = document.getElementById('onlineRematch') as HTMLButtonElement;
  rb.disabled = false; rb.textContent = '🔁 REMATCH';
  // A party room outlives its series: it becomes a lobby again by itself.
  const inRoom = !!m.room;
  document.getElementById('onlineToParty')!.classList.toggle('hidden', !inRoom);
  document.getElementById('onlineFindNew')!.textContent = inRoom ? '🚪 LEAVE PARTY' : '🔎 FIND NEW GAME';
  document.getElementById('rematchStatus')!.textContent = inRoom
    ? `Everyone must accept to rematch — or the party returns to its room in ${m.lobbyInSec ?? 30}s.`
    : 'Everyone must accept to run another 5-game series.';
  showOnline('scrOnlineOver');
}

function updateRematch(m: RematchUpdateMsg) {
  const voted = m.votedSlots.length, need = Math.max(1, m.humanSlots.length);
  const rb = document.getElementById('onlineRematch') as HTMLButtonElement | null;
  if (rb) rb.textContent = `🔁 REMATCH (${voted}/${need})`;
  const status = document.getElementById('rematchStatus');
  if (status) status.textContent = `Rematch: ${voted}/${need} accepted.`;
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
    // is shown over the arena when the server's match message arrives.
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

/** Title-screen LEADERBOARD: fetch the top players from the game server. */
export async function showLeaderboard() {
  hideScreens();
  document.getElementById('scrBoard')!.classList.remove('hidden');
  const list = document.getElementById('boardList')!;
  const note = (t: string) => { list.innerHTML = `<p class="tag">${t}</p>`; };
  const server = resolveServerUrl();
  if (!server) { note('The leaderboard lives on the online server, which is not set up for this site yet.'); return; }
  note('Loading…');
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 8000);
    const res = await fetch(`${server.replace(/\/$/, '')}/leaderboard`, { signal: ctl.signal });
    clearTimeout(to);
    const rows: { name: string; wins: number; games: number; bestStreak: number; streak: number }[] = (await res.json()).rows;
    if (!rows.length) { note('No ranked games yet — be the first to win a series!'); return; }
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
    note('Could not reach the server right now. Try again in a minute.');
  }
}
