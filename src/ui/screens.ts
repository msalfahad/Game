import { HEROES, type Hero } from '../data/characters';
import { SFX } from '../core/audio';
import { portraitImg, attachPortraitFallback, faceIcon, attachFaces } from './portrait';
import { initCharSelect3d, startCharSelect3d, stopCharSelect3d, setCharSelectSelected, startPodium3d, previewDance } from './charselect3d';
import { logoHtml, titleBackdropHtml, titleCastHtml, mountTitleParallax, confetti } from './menuart';
import { FAMILIES, familyGames, gameById, type GameDef } from '../data/maps';
import { dailyChallenge } from '../data/daily';
import { dancesFor, equippedDance, equipDance, owns, earnText, recordResult, type Cosmetic } from '../data/cosmetics';
import { isTeamGame } from '../game/victorywalk';
import { howTo, howToCardHtml } from '../data/howto';
import type { Player } from '../game/player';
import { TUNING, saveTuning, resetTuning } from '../core/tuning';
import { store, DEBUG } from '../core/storage';
import { prefs, setPref, onPrefsChange, canVibrate, haptic, type Prefs } from '../core/prefs';
import { resetCoach } from './coach';
import { lastHero, rememberHero } from '../data/party';
import { CB_SHAPES } from './hud';
import { tr } from '../data/i18n';

/** The address to open on the big screen: this page + ?tv=1 (+ the server the page was opened with, if any). */
function tvScreenUrl(): string {
  const u = new URL(location.pathname, location.origin);
  u.searchParams.set('tv', '1');
  const server = new URLSearchParams(location.search).get('server');
  if (server) u.searchParams.set('server', server);
  return u.toString();
}

// Screen flow (SPEC section 8): title -> hero select -> FAMILY picker ->
// game picker (4 per family) -> versus -> results, plus a live tuning drawer
// for balancing the game before release.

export type Diff = 'easy' | 'normal' | 'hard' | 'expert';

export interface Selection {
  hero: Hero;
  diff: Diff;
  gameId: string;
}

interface Hooks {
  onStart: (sel: Selection) => void;
  onShakeChange: (v: number) => void;
  onQualityChange: (t: 'low' | 'medium' | 'high' | 'ultra') => void;
  /** The big PLAY button: a party of 5 games (online if a server answers, else against bots). */
  onPlay: () => void;
  /** CONNECT TO TV: turn this screen into the big screen (the caller decides whether to explain first). */
  onTv: (explain: boolean) => void;
}

const root = document.getElementById('screens')!;
/** The chosen hero. Remembered between visits: PLAY uses it without asking again. */
let sel: Hero = lastHero();
let diff: Diff = 'normal';
let chosenGameId = 'frost-1';
/** True while the player came in via the DAILY card: NEXT skips the world list. */
let dailyPending = false;

/** The hero PLAY starts with (the last one chosen anywhere). */
export function partyHero(): Hero {
  return sel;
}
/** Choose the hero from outside the hero-select screen ("change hero" of PLAY, the friends screen). */
export function setPartyHero(h: Hero) {
  sel = h;
  rememberHero(h);
  document.querySelectorAll<HTMLElement>('#charGrid .cc').forEach((e) => {
    e.classList.remove('pick');
    e.classList.toggle('sel', e.dataset.hero === h.key);
  });
  setCharSelectSelected(h.key);
  if (document.getElementById('selInfo')) updInfo();
}

/**
 * Hide EVERY menu screen — the local ones built here and any screen another
 * module adds under #screens (online lobby, leaderboard, …). `show()` used to
 * hide only its own six, so BACK from Play Online / Leaderboard left that
 * screen on top of the title and the player was stuck.
 */
function hideAll() {
  // The button that was just clicked keeps keyboard focus until the browser's
  // next frame, even though its screen is hidden: drop it now, so Space / Enter
  // cannot "press" a button the player can no longer see.
  const f = document.activeElement;
  if (f instanceof HTMLElement && f !== document.body && root.contains(f) && !/^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)) f.blur();
  root.querySelectorAll('.screen').forEach((s) => s.classList.add('hidden'));
}
export function show(id: string) {
  hideAll();
  document.getElementById(id)?.classList.remove('hidden');
  document.getElementById('danceSheet')?.classList.add('hidden');
  // Only run the live hero animations while the select screen is on view.
  if (id === 'scrChar') startCharSelect3d();
  else stopCharSelect3d();
  if (id === 'scrTitle') { dailyPending = false; renderDaily(); }
  if (id === 'scrSettings') refreshSettings();
}

/** Title-screen daily challenge card: today's game, done-state and day-streak. */
function renderDaily() {
  const el = document.getElementById('dailyBtn');
  if (!el) return;
  const d = dailyChallenge();
  el.innerHTML = d.done
    ? `<span>✅ DAILY DONE · ${d.game.icon} ${d.game.name.toUpperCase()}</span><small>🔥 ${d.streak}-day streak — come back tomorrow!</small>`
    : `<span>📅 DAILY: WIN ${d.game.icon} ${d.game.name.toUpperCase()}</span><small>${d.streak > 0 ? `🔥 ${d.streak}-day streak on the line!` : 'Win it to start a streak'}</small>`;
  el.classList.toggle('done', d.done);
}
/** Hide every menu screen so the 3D canvas + HUD are visible during a match. */
export function hideScreens() {
  hideAll();
  stopCharSelect3d();
}

export function buildScreens(hooks: Hooks) {
  root.innerHTML = `
  <div id="scrTitle" class="screen hidden">
    ${titleBackdropHtml()}
    ${titleCastHtml()}
    <h1 class="logo" aria-label="Bash Arena">${logoHtml()}</h1>
    <p class="tag">${countGames()} party games in ${FAMILIES.length} worlds. Play with friends or bots — every game shows you how to play before it starts.</p>
    <button class="big play" id="playBtn">▶ PLAY</button>
    <button class="big" data-go="scrChar">🎮 PICK A GAME</button>
    <button class="alt big" id="onlineBtn">👥 PLAY WITH FRIENDS</button>
    <button class="daily" id="dailyBtn"></button>
    <button class="alt big" id="boardBtn">🏆 LEADERBOARD</button>
    <button class="alt big" id="tvBtn">📺 CONNECT TO TV</button>
    <button class="alt big" id="tuneBtn">⚙️ TUNING</button>
    <div id="titleChips">
      <button class="alt" id="settingsBtn" data-go="scrSettings">⚙️ SETTINGS</button>
      <button class="alt" id="langBtn" data-noi18n></button>
    </div>
  </div>

  <div id="scrTvHow" class="screen hidden">
    <h2>📺 CONNECT TO TV</h2>
    <p class="tag">Everyone watches the big screen and plays from their own phone.</p>
    <div class="ctvSteps">
      <div class="ctvStep"><b>1</b><div><span>On the TV, laptop or iPad, open this address in the browser:</span><u id="tvHowUrl" data-noi18n></u></div></div>
      <div class="ctvStep"><b>2</b><div><span>A square code appears on the big screen. Every player points their phone camera at it.</span></div></div>
      <div class="ctvStep"><b>3</b><div><span>The first player in presses START on their phone.</span></div></div>
    </div>
    <button class="big" id="tvHowShare">🔗 SEND THE TV LINK</button>
    <button class="alt big" id="tvHowHere">📺 THIS SCREEN IS THE TV</button>
    <p class="tinyTag">For an iPad or laptop that everyone can see. A screen only shows the game — players still use their phones.</p>
    <button class="alt" data-go="scrTitle">◀ BACK</button>
  </div>

  <div id="scrSettings" class="screen hidden">
    <h2>⚙️ SETTINGS</h2>
    <div id="setDemo" data-noi18n>
      <div class="dHeads">${['#4DC3FF', '#FF9C3F', '#7ED321', '#FF4D8D'].map((c, i) => `<div class="dHead" style="border-color:${c}"><i class="cbTag">${CB_SHAPES[i]}</i></div>`).join('')}</div>
      <div class="dStick"></div>
      <div class="dBtn"><span class="abFace"><span class="abIc">⚡</span><span class="abLb" id="setDemoLb"></span></span></div>
    </div>
    <div class="setList">
      <div class="setRow"><span class="setLb">LANGUAGE</span>
        <div class="seg" data-pref="lang" data-noi18n><button data-v="en">English</button><button data-v="ar">العربية</button></div></div>
      <div class="setRow"><span class="setLb">BUTTON SIZE</span>
        <div class="seg" data-pref="big"><button data-v="0">NORMAL</button><button data-v="1">LARGE</button></div></div>
      <div class="setRow"><span class="setLb">BUTTONS SIDE<small>Left-handed? Put the buttons on the left.</small></span>
        <div class="seg" data-pref="lefty"><button data-v="1">LEFT</button><button data-v="0">RIGHT</button></div></div>
      <div class="setRow"><span class="setLb">PLAYER SHAPES<small>Colour-blind help: a shape for every player.</small></span>
        <div class="seg" data-pref="cb"><button data-v="0">OFF</button><button data-v="1">ON</button></div></div>
      <div class="setRow" id="vibRow"><span class="setLb">VIBRATION<small id="vibNote">A short buzz when you are hit.</small></span>
        <div class="seg" data-pref="vibrate"><button data-v="0">OFF</button><button data-v="1">ON</button></div></div>
      <div class="setRow"><span class="setLb">MUSIC</span><button id="musicToggle" class="alt">🎵 ON</button></div>
      <div class="setRow"><span class="setLb">ALL SOUND</span><button id="soundToggle" class="alt">🔊 ON</button></div>
      <div class="setRow"><span class="setLb">CAMERA SHAKE</span><input id="shakeSlider" type="range" min="0" max="100" value="0"></div>
      <div class="setRow"><span class="setLb">QUALITY</span>
        <select id="qualitySel">
          <option value="low">Low</option><option value="medium">Medium</option>
          <option value="high" selected>High</option><option value="ultra">Ultra</option>
        </select>
      </div>
      <div class="setRow"><span class="setLb">FIRST-GAME TIPS<small>Show the 3 control tips again.</small></span><button id="coachReset" class="alt">SHOW AGAIN</button></div>
    </div>
    <button class="alt" data-go="scrTitle">◀ BACK</button>
  </div>

  <div id="scrChar" class="screen hidden">
    <h2 class="scrHead">CHOOSE YOUR HERO</h2>
    <div class="charGrid" id="charGrid"></div>
    <div id="selInfo"></div>
    <div class="diffRow">
      <div class="diff" data-d="easy">EASY</div>
      <div class="diff sel" data-d="normal">NORMAL</div>
      <div class="diff" data-d="hard">HARD</div>
      <div class="diff" data-d="expert">EXPERT</div>
    </div>
    <button class="big" id="charNext">NEXT ▶</button>
    <button class="alt" data-go="scrTitle">◀ BACK</button>
    <div id="danceSheet" class="hidden">
      <h3>💃 WINNER DANCE</h3>
      <div class="dsStage"><i id="dsHero"></i></div>
      <div class="dsSide">
        <div id="dsList"></div>
        <button class="big" id="dsDone">DONE</button>
      </div>
    </div>
  </div>

  <div id="scrFamilies" class="screen hidden">
    <h2 class="scrHead">PICK A WORLD</h2>
    <div class="famGrid" id="famGrid"></div>
    <button class="alt" data-go="scrChar">◀ BACK</button>
  </div>

  <div id="scrGames" class="screen hidden">
    <h2 id="famTitle" class="scrHead">GAMES</h2>
    <p class="tag" id="famBlurb"></p>
    <div class="gameRow" id="gameRow"></div>
    <button class="alt" data-go="scrFamilies">◀ WORLDS</button>
  </div>

  <div id="scrVs" class="screen hidden">
    <h2 id="vsTitle">HOW TO PLAY</h2>
    <div id="vsHow"></div>
    <p class="hidden" id="vsMap"></p>
    <div class="vsRow" id="vsRow"></div>
    <button class="big" id="startBtn">START ▶</button>
    <button class="alt" id="vsBack">◀ BACK</button>
  </div>

  <div id="scrOver" class="screen hidden">
    <div class="confetti" id="overConfetti" aria-hidden="true"></div>
    <h2 id="overTitle">RESULTS</h2>
    <p class="tag" id="overSub"></p>
    <div id="overPodium"></div>
    <div id="resList"></div>
    <p class="htTip hidden" id="overTip"></p>
    <button class="big" id="rematchBtn">REMATCH</button>
    <button class="alt" id="overGames">OTHER GAMES</button>
  </div>

  <button id="unlockToast"><b>🎉 NEW DANCE UNLOCKED!</b><span></span><small>Tap 💃 on the hero screen to use it.</small></button>

  <div id="tuneDrawer" class="hidden">
    <h3>⚙️ LIVE TUNING</h3>
    <p class="tinyTag">Balance the game — applies to the next match. Saved on this device.</p>
    <div class="tuneRow"><span>MATCH LENGTH</span><input data-k="timeScale" type="range" min="50" max="150" step="5"><em></em></div>
    <div class="tuneRow"><span>HAZARDS</span><input data-k="hazardScale" type="range" min="0" max="200" step="10"><em></em></div>
    <div class="tuneRow"><span>POWER-UPS</span><input data-k="powerupScale" type="range" min="0" max="200" step="10"><em></em></div>
    <div class="tuneRow"><span>MOVE SPEED</span><input data-k="speedScale" type="range" min="80" max="130" step="5"><em></em></div>
    <div class="tuneRow"><span>BOT SKILL</span><input data-k="botScale" type="range" min="50" max="130" step="5"><em></em></div>
    <div style="display:flex;gap:8px;justify-content:center">
      <button class="alt" id="tuneReset">RESET</button>
      <button id="tuneClose">DONE</button>
    </div>
  </div>`;

  // Title screen: the neon-arena key art, the hero line-up and the logo are
  // separate layers (see menuart.ts) that drift and shift with the pointer.
  mountTitleParallax(document.getElementById('scrTitle')!);

  // Title settings.
  const shake = document.getElementById('shakeSlider') as HTMLInputElement;
  shake.addEventListener('input', () => hooks.onShakeChange(Number(shake.value) / 100));
  const quality = document.getElementById('qualitySel') as HTMLSelectElement;
  quality.addEventListener('change', () => hooks.onQualityChange(quality.value as 'low' | 'medium' | 'high' | 'ultra'));

  // Audio toggles: music-only + master (all sound: SFX, music, voice). Persist
  // the choice, and keep the in-game speaker button (#mute) in sync.
  const musicBtn = document.getElementById('musicToggle')!;
  const soundBtn = document.getElementById('soundToggle')!;
  SFX.musicMuted = store.get('muteMusic') === '1';
  SFX.muted = store.get('muteAll') === '1';
  const refreshAudioUI = () => {
    musicBtn.textContent = SFX.musicMuted ? '🔇 OFF' : '🎵 ON';
    soundBtn.textContent = SFX.muted ? '🔇 OFF' : '🔊 ON';
    const mb = document.getElementById('mute');
    if (mb) mb.textContent = SFX.muted ? '🔇' : '🔊';
  };
  (globalThis as any).__refreshAudioUI = refreshAudioUI;
  musicBtn.addEventListener('click', () => {
    SFX.musicMuted = !SFX.musicMuted;
    store.set('muteMusic', SFX.musicMuted ? '1' : '0');
    refreshAudioUI();
  });
  soundBtn.addEventListener('click', () => {
    SFX.muted = !SFX.muted;
    store.set('muteAll', SFX.muted ? '1' : '0');
    refreshAudioUI();
  });
  refreshAudioUI();

  buildSettings();
  buildTuning();

  // Character grid.
  const grid = document.getElementById('charGrid')!;
  const tile3d: { key: string; imgEl: HTMLElement }[] = [];
  HEROES.forEach((h, i) => {
    const d = document.createElement('div');
    d.className = 'cc' + (h.key === sel.key ? ' sel' : '');
    d.dataset.hero = h.key;
    d.style.setProperty('--hc', h.col);
    d.style.setProperty('--i', String(i));
    d.innerHTML = `${portraitImg(h)}<div class="n" style="color:${h.col}">${h.name.toUpperCase()}</div>`;
    d.onclick = () => {
      sel = h;
      rememberHero(h);
      grid.querySelectorAll('.cc').forEach((e) => e.classList.remove('sel', 'pick'));
      d.classList.add('sel', 'pick'); // `pick` replays the pop on the tile just tapped
      setCharSelectSelected(h.key); // the picked hero waves/shows off
      updInfo();
    };
    grid.appendChild(d);
    tile3d.push({ key: h.key, imgEl: d.querySelector('img') as HTMLElement });
  });
  attachPortraitFallback(grid);
  updInfo();
  document.getElementById('dsDone')!.onclick = () => {
    document.getElementById('danceSheet')!.classList.add('hidden');
    previewDance(null);
  };
  const toast = document.getElementById('unlockToast')!;
  toast.onclick = () => toast.classList.remove('on');
  // Live animated 3D heroes overlaid on the tiles (falls back to the static
  // portraits if a model or WebGL is unavailable).
  initCharSelect3d(tile3d);
  setCharSelectSelected(sel.key);

  document.querySelectorAll('.diff').forEach((d) =>
    d.addEventListener('click', () => setDiff((d as HTMLElement).dataset.d as Diff)),
  );

  // Family cards.
  const fam = document.getElementById('famGrid')!;
  FAMILIES.forEach((f, i) => {
    const d = document.createElement('div');
    d.className = 'famCard';
    d.style.setProperty('--i', String(i));
    d.style.setProperty('--fc', '#' + f.theme.trim.toString(16).padStart(6, '0'));
    d.innerHTML = `<div class="fi">${f.icon}</div><div class="fn">${f.name.toUpperCase()}</div><div class="fd">${familyGames(f.id).length} games</div>`;
    // The world's key art at full brightness; only the bottom is darkened, where
    // the name plate sits (it used to be dimmed 55-80 % all over).
    d.style.backgroundImage = `linear-gradient(180deg, rgba(10,12,24,0) 30%, rgba(10,12,24,.55) 62%, rgba(10,12,24,.93) 100%), url('maps/${f.id}.webp')`;
    d.style.backgroundSize = 'cover';
    d.style.backgroundPosition = 'center';
    d.onclick = () => openFamily(f.id);
    fam.appendChild(d);
  });

  // Nav buttons.
  root.querySelectorAll('[data-go]').forEach((b) =>
    b.addEventListener('click', () => show((b as HTMLElement).dataset.go!)),
  );
  document.getElementById('vsBack')!.addEventListener('click', () => openFamily(gameById(chosenGameId).familyId));
  // PLAY: the party. One tap — the hero is the last one chosen.
  document.getElementById('playBtn')!.addEventListener('click', () => hooks.onPlay());
  // CONNECT TO TV. On a phone the button first explains: the big screen is ANOTHER device.
  const tvUrl = tvScreenUrl();
  document.getElementById('tvHowUrl')!.textContent = tvUrl.replace(/^https?:\/\//, '');
  document.getElementById('tvBtn')!.addEventListener('click', () => hooks.onTv(true));
  document.getElementById('tvHowHere')!.addEventListener('click', () => hooks.onTv(false));
  const shareBtn = document.getElementById('tvHowShare')!;
  shareBtn.addEventListener('click', async () => {
    const said = (text: string) => { shareBtn.textContent = tr(text); setTimeout(() => { shareBtn.textContent = tr('🔗 SEND THE TV LINK'); }, 2200); };
    try {
      if (navigator.share) { await navigator.share({ title: 'Bash Arena', url: tvUrl }); return; }
      await navigator.clipboard.writeText(tvUrl);
      said('✅ LINK COPIED');
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') said('Type the address above on the TV');
    }
  });
  document.getElementById('overGames')!.addEventListener('click', () => openFamily(gameById(chosenGameId).familyId));

  document.getElementById('charNext')!.addEventListener('click', () => {
    if (dailyPending) { dailyPending = false; toVersus(); }
    else show('scrFamilies');
  });
  document.getElementById('dailyBtn')!.addEventListener('click', () => {
    chosenGameId = dailyChallenge().game.id;
    dailyPending = true;
    show('scrChar'); // pick a hero first, then straight to today's game
  });

  document.getElementById('startBtn')!.addEventListener('click', () => {
    store.set('played', '1');
    hooks.onStart({ hero: sel, diff, gameId: chosenGameId });
  });
  document.getElementById('rematchBtn')!.addEventListener('click', () =>
    hooks.onStart({ hero: sel, diff, gameId: chosenGameId }),
  );
}

function setDiff(d: Diff) {
  diff = d;
  document.querySelectorAll('.diff').forEach((e) => e.classList.toggle('sel', (e as HTMLElement).dataset.d === d));
}

// --- SETTINGS screen --------------------------------------------------------------
// Segmented switches bound to prefs (src/core/prefs.ts). Every change applies at
// once — the little preview strip on top shows button size / side / shapes, and
// the language flips the whole menu live.
function refreshSettings() {
  document.querySelectorAll<HTMLElement>('.seg[data-pref]').forEach((seg) => {
    const k = seg.dataset.pref as keyof Prefs;
    const cur = typeof prefs[k] === 'boolean' ? (prefs[k] ? '1' : '0') : String(prefs[k]);
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
  });
  const lang = document.getElementById('langBtn');
  if (lang) lang.textContent = prefs.lang === 'ar' ? '🌐 English' : '🌐 العربية';
  const lb = document.getElementById('setDemoLb');
  if (lb) lb.textContent = prefs.lang === 'ar' ? 'القوة' : 'POWER';
  const ok = canVibrate();
  document.getElementById('vibRow')?.classList.toggle('off', !ok);
  const note = document.getElementById('vibNote');
  if (note && !ok) note.textContent = 'This phone or browser cannot vibrate.';
}
function buildSettings() {
  document.querySelectorAll<HTMLElement>('.seg[data-pref]').forEach((seg) => {
    const k = seg.dataset.pref as keyof Prefs;
    seg.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        if (k === 'lang') setPref('lang', b.dataset.v === 'ar' ? 'ar' : 'en');
        else setPref(k, b.dataset.v === '1');
        if (k === 'vibrate' && prefs.vibrate) haptic(45);
        refreshSettings();
      }),
    );
  });
  document.getElementById('langBtn')!.addEventListener('click', () => setPref('lang', prefs.lang === 'ar' ? 'en' : 'ar'));
  const again = document.getElementById('coachReset')!;
  again.addEventListener('click', () => { resetCoach(); again.textContent = '✔ OK'; });
  // A language switch re-renders the text this file builds itself.
  onPrefsChange(() => {
    refreshSettings();
    renderDaily();
    updInfo();
    if (!document.getElementById('scrVs')!.classList.contains('hidden')) {
      const gm = gameById(chosenGameId);
      document.getElementById('vsHow')!.innerHTML = howToCardHtml(gm.id, gm.icon, gm.name);
    }
  });
  refreshSettings();
}

function countGames(): number {
  return FAMILIES.reduce((n, f) => n + familyGames(f.id).length, 0);
}

function buildTuning() {
  const drawer = document.getElementById('tuneDrawer')!;
  // Balance sliders are a developer tool: players only see them with ?debug=1.
  if (!DEBUG) document.getElementById('tuneBtn')!.style.display = 'none';
  document.getElementById('tuneBtn')!.addEventListener('click', () => drawer.classList.toggle('hidden'));
  document.getElementById('tuneClose')!.addEventListener('click', () => drawer.classList.add('hidden'));
  const rows = Array.from(drawer.querySelectorAll('.tuneRow')) as HTMLElement[];
  const sync = () => {
    for (const row of rows) {
      const input = row.querySelector('input') as HTMLInputElement;
      const k = input.dataset.k as keyof typeof TUNING;
      input.value = String(Math.round((TUNING[k] as number) * 100));
      (row.querySelector('em') as HTMLElement).textContent = input.value + '%';
    }
  };
  for (const row of rows) {
    const input = row.querySelector('input') as HTMLInputElement;
    const k = input.dataset.k as keyof typeof TUNING;
    input.addEventListener('input', () => {
      (TUNING[k] as number) = Number(input.value) / 100;
      (row.querySelector('em') as HTMLElement).textContent = input.value + '%';
      saveTuning();
    });
  }
  document.getElementById('tuneReset')!.addEventListener('click', () => {
    resetTuning();
    sync();
  });
  sync();
}

function updInfo() {
  const el = document.getElementById('selInfo');
  if (!el) return;
  // Stats (0..10) shown as coloured BARS in the hero's colour rather than
  // numbers, so strengths/weaknesses read at a glance.
  const bar = (label: string, v: number) =>
    `<span class="sl">${label}</span>` +
    `<span class="sbar"><span class="sfill" style="width:${Math.max(0, Math.min(10, v)) * 10}%;background:${sel.col}"></span></span>`;
  el.style.setProperty('--hc', sel.col);
  // The DANCE button stands beside the name and the bars, so it costs the screen no height.
  el.innerHTML =
    `<div class="selName" style="color:${sel.col}">${sel.name.toUpperCase()} <span class="selRole">${sel.role}</span></div>` +
    `<div class="stats">${bar('SPEED', sel.spd)}${bar('PUSH', sel.str)}${bar('AIM', sel.acc)}${bar('TOUGH', sel.def)}</div>` +
    `<div class="selUlt">⚡ POWER: ${sel.ultName}</div>` +
    `<button id="danceBtn"><i>💃</i><span>DANCE</span></button>`;
  document.getElementById('danceBtn')!.onclick = openDances;
  // Replay the card's flip-in for the newly picked hero.
  el.classList.remove('swap');
  void el.offsetWidth;
  el.classList.add('swap');
}

function openFamily(familyId: string) {
  const f = FAMILIES.find((x) => x.id === familyId)!;
  document.getElementById('famTitle')!.textContent = `${f.icon} ${f.name.toUpperCase()}`;
  document.getElementById('famBlurb')!.textContent = f.blurb;
  const row = document.getElementById('gameRow')!;
  row.innerHTML = '';
  // Absolute URL: a relative one inside a custom property would resolve against the stylesheet.
  row.style.setProperty('--art', `url('${new URL(`maps/${f.id}.webp`, document.baseURI).href}')`);
  row.style.setProperty('--fc', '#' + f.theme.trim.toString(16).padStart(6, '0'));
  familyGames(familyId).forEach((gm, i) => {
    const d = document.createElement('div');
    d.className = 'gameBtn';
    d.style.setProperty('--i', String(i));
    d.innerHTML = `<div class="ico">${gm.icon}</div><div><div class="nm">${gm.name.toUpperCase()} <span class="tier">${howTo(gm.id).type}</span></div><div class="ds">${gm.blurb}</div></div>`;
    d.addEventListener('click', () => {
      chosenGameId = gm.id;
      toVersus();
    });
    row.appendChild(d);
  });
  show('scrGames');
}

function toVersus() {
  const rivals = HEROES.filter((h) => h.key !== sel.key);
  for (let i = rivals.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rivals[i], rivals[j]] = [rivals[j], rivals[i]];
  }
  const roster: { hero: Hero; you: boolean }[] = [
    { hero: sel, you: true },
    { hero: rivals[0], you: false },
    { hero: rivals[1], you: false },
    { hero: rivals[2], you: false },
  ];
  const row = document.getElementById('vsRow')!;
  row.innerHTML = '';
  roster.forEach((p) => {
    const d = document.createElement('div');
    d.className = 'vsCard' + (p.you ? ' you' : '');
    d.innerHTML = `${portraitImg(p.hero)}<div class="n" style="color:${p.hero.col}">${p.hero.name.toUpperCase()}${p.you ? ' <span style="color:#FFD23F">(YOU)</span>' : ''}</div>`;
    row.appendChild(d);
  });
  attachPortraitFallback(row);
  // The HOW TO PLAY card is simply part of this screen: nothing extra to tap,
  // START is right below it for players who already know the game.
  const gm: GameDef = gameById(chosenGameId);
  document.getElementById('vsHow')!.innerHTML = howToCardHtml(gm.id, gm.icon, gm.name);
  // Not shown any more (the card replaced it); kept so test drivers that read
  // the chosen game from #vsMap keep working.
  document.getElementById('vsMap')!.textContent = `${gm.name} · ${gm.blurb}`;
  show('scrVs');
  document.getElementById('scrVs')!.scrollTop = 0;
}

// --- the DANCE picker of the hero screen -----------------------------------------
/** Open the picker for the chosen hero: the hero dances the highlighted dance; owned ones can be chosen. */
function openDances() {
  const list = document.getElementById('dsList')!;
  const paint = (shown: string) => {
    const worn = equippedDance(sel.key);
    list.innerHTML = '';
    for (const c of dancesFor(sel.key)) {
      const b = document.createElement('button');
      const mine = owns(c);
      b.className = 'dsRow' + (c.id === worn ? ' on' : '') + (mine ? '' : ' locked') + (c.id === shown ? ' show' : '');
      b.innerHTML = `<b>${c.name}</b><small>${c.id === worn ? '✔ CHOSEN' : mine ? 'TAP TO CHOOSE' : '🔒 ' + earnText(c)}</small>`;
      b.onclick = () => {
        if (mine) equipDance(sel.key, c.id);
        paint(c.id);
      };
      list.appendChild(b);
    }
    previewDance(document.getElementById('dsHero'), sel.key, shown);
  };
  document.getElementById('danceSheet')!.classList.remove('hidden');
  paint(equippedDance(sel.key));
}

/** "NEW DANCE UNLOCKED": a banner over the results for a few seconds (a tap closes it). */
let unlockTimer = 0;
export function showUnlocks(got: Cosmetic[]) {
  const el = document.getElementById('unlockToast');
  if (!el || !got.length) return;
  el.querySelector('span')!.textContent = got.map((c) => tr(c.name)).join(' · ');
  el.classList.add('on');
  SFX.gem();
  clearTimeout(unlockTimer);
  unlockTimer = window.setTimeout(() => el.classList.remove('on'), 6500);
}

/**
 * The podium art (steps, rays, live posed 3D heroes) for any top-3: the results
 * of one game and the final podium of a party use the same picture. `total` =
 * how many took part (the last of them slumps instead of clapping); the first
 * `winners` (2 in a team game) dance their `dance`. Call it AFTER the screen is shown.
 */
export function mountPodium(podium: HTMLElement, top: { hero: Hero; name: string; you: boolean; sub?: string; dance?: string }[], total: number, winners = 1) {
  const steps = [1, 0, 2].filter((i) => i < top.length);
  podium.innerHTML = steps.map((i) => {
    const p = top[i];
    return `<div class="podCol pod${i + 1}${p.you ? ' you' : ''}" style="--pc:${p.hero.col}">` +
      (i === 0 ? '<div class="podRays"></div>' : '') +
      `<div class="podHero">${portraitImg(p.hero)}</div>` +
      `<div class="podStep"><b>${i + 1}</b><span style="color:${p.hero.col}"></span>${p.sub ? '<em class="podPts"></em>' : ''}</div></div>`;
  }).join('');
  steps.forEach((i) => {
    const col = podium.querySelector(`.pod${i + 1}`)!;
    const name = col.querySelector('.podStep span') as HTMLElement;
    name.textContent = top[i].name.toUpperCase();
    name.dir = 'auto';
    const sub = col.querySelector('.podPts');
    if (sub) sub.textContent = top[i].sub ?? '';
  });
  attachPortraitFallback(podium);
  // Live posed 3D heroes take over from the still portraits once their models are ready.
  startPodium3d(steps.map((i) => ({
    key: top[i].hero.key,
    el: podium.querySelector(`.pod${i + 1} .podHero img`) as HTMLElement,
    pose: i < winners ? 'cheer' as const : i === total - 1 ? 'defeat' as const : 'clap' as const,
    pad: i === 0 ? 1.28 : 1.14,
    dance: i < winners ? top[i].dance : undefined,
  })));
}

export function showResults(ranked: Player[], subtitle: string, youWon: boolean) {
  const you = ranked.find((p) => p.you)!;
  const place = ranked.indexOf(you);
  const title = document.getElementById('overTitle')!;
  title.textContent = youWon
    ? '🏆 YOU WIN!'
    : place === ranked.length - 1
      ? '💀 YOU LOSE!'
      : place === 1 ? '🥈 2ND PLACE!' : '🥉 3RD PLACE!';
  title.className = youWon ? 'win' : place === ranked.length - 1 ? 'lose' : 'mid';
  document.getElementById('overSub')!.textContent = subtitle;
  // Lost? Show this game's beginner tip so the rematch goes better.
  const tip = document.getElementById('overTip')!;
  tip.classList.toggle('hidden', youWon);
  tip.innerHTML = '<span class="htIc">💡</span><div></div>';
  tip.lastElementChild!.textContent = howTo(chosenGameId).tip;

  const list = document.getElementById('resList')!;
  list.innerHTML = '';
  ranked.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = 'resRow' + (i === 0 ? ' first' : '') + (p.you ? ' you' : '');
    d.style.setProperty('--i', String(i));
    d.style.setProperty('--pc', p.hero.col);
    const res = (p as any)._res ?? '';
    d.innerHTML = `<b class="rk rk${i + 1}">${i + 1}</b>${faceIcon(p.hero)}<div class="rn" style="color:${p.hero.col}">${p.hero.name.toUpperCase()}${p.you ? ' <i class="youTag">YOU</i>' : ''}</div><div class="rs">${res}</div>`;
    list.appendChild(d);
  });
  attachFaces(list);
  show('scrOver');
  document.getElementById('scrOver')!.scrollTop = 0;
  // Podium: the winner in the middle on the tall step, 2nd left, 3rd right — live posed 3D heroes
  // (still portraits until their models are ready). The winner dances the dance of the parade;
  // in a 2 v 2 game the two winners stand on steps 1 and 2 and both dance.
  // After show(): it stops the hero-select renderer, the podium restarts it.
  mountPodium(document.getElementById('overPodium')!, ranked.slice(0, 3).map((p) => ({ hero: p.hero, name: p.hero.name, you: p.you, dance: p.dance })),
    ranked.length, isTeamGame(gameById(chosenGameId).mechanic) ? 2 : 1);
  // A win counts toward the locker; whatever it (or today's streak) unlocked is announced here.
  showUnlocks(recordResult({ win: youWon }));
  // Confetti in the winner's colour (plus gold and white), a bigger shower when it is you.
  confetti(document.getElementById('overConfetti')!, [ranked[0].hero.col, '#FFD23F', '#FFFFFF', ranked[0].hero.col], youWon ? 60 : 30);
}
