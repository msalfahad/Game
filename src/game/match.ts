import * as THREE from 'three';
import { Engine } from '../core/engine';
import { Input } from '../core/input';
import { SFX } from '../core/audio';
import { characterVoice } from '../core/voice-barks';
import { Chaos } from './chaos';
import { koTaunt } from './taunt';
import { recordDailyResult } from '../data/daily';
import { Player } from './player';
import { buildWorld } from './world';
import { fxBurst, fxTick } from './burstfx';
import { Hazards } from './hazards';
import { HEROES, type Hero } from '../data/characters';
import { gameById, familyById } from '../data/maps';
import { makeGame } from './games/index';
import { CLIMB_W, CLIMB_L } from './games/climb';
import { victoryWalk, isTeamGame } from './victorywalk';
import { DIFFICULTY, type Fx, type GameModule, type MatchContext } from './context';
import * as HUD from '../ui/hud';
import { FAMILY_GRADE } from '../core/postfx';
import { howTo, controlLine, isTouchDevice, abilityOf } from '../data/howto';
import { markPlayers } from './cbmarks';
import { haptic } from '../core/prefs';
import { Coach, coachWanted } from '../ui/coach';

const ASBASE = 30;

// Match intro. Every offline game opens with a frozen 3-2-1 so a new player can
// read the control line and find their hero before anything moves.
const COUNT_STEP = 0.8; // seconds each digit stays up
const COUNT_FROM = 3;
const GO_SHOW = 0.75; // how long "GO!" stays on screen (the game is already live)
const INTRO_AFTER_GO = 4; // control ribbon + YOU marker linger this long after GO
/** Olympic Sprint runs its own on-your-marks countdown; don't stack a second one. */
const OWN_COUNTDOWN: Record<string, number> = { sprint: 3.2 };
/** Buttons that are HELD, so a thumb resting on them through the countdown must
 *  still count at GO (kart / boat SPEED). Every other button is ignored until GO. */
const HOLD_BUTTONS = '#kSpeed';
const THROW_SPEC = { label: 'THROW', icon: '🎯' };

interface StartOpts {
  hero: Hero;
  diff: keyof typeof DIFFICULTY;
  gameId: string;
  onFinish: (ranked: Player[], subtitle: string, youWon: boolean) => void;
  /** PARTY: called with the finishing order the moment the game ends, BEFORE the victory parade (onFinish comes after it). */
  onRanked?: (ranked: Player[]) => void;
  /** PARTY: the same three rivals for all five games (default: three random ones). */
  rivals?: Hero[];
  /** PARTY: watch for a player who has walked away (see IdleWatch). Never set for a single practice game. */
  idle?: IdleOpts;
}

/**
 * PARTY idle watch. The clock runs only while the game is live (after GO, no
 * coach on screen) and the local hero is still in the game; ANY touch, key,
 * button or stick movement resets it. `warn` fires `warnSec` before the limit
 * (the "are you still there?" prompt), `ok` when the player reacts, `away` at
 * the limit.
 */
export interface IdleOpts {
  limitSec: number;
  warnSec: number;
  on: (what: 'warn' | 'ok' | 'away', secLeft: number) => void;
}
/** What the party runner needs to know about the game that just ended. */
export interface IdleReport {
  /** Seconds the game was live (from GO to the end). */
  liveSec: number;
  /** The player touched the controls at least once. */
  gaveInput: boolean;
}

// Orchestrates a single match: resolves the catalog entry, builds the themed
// world + hazards + roster + mechanic module, runs the loop, and hands the
// ranking to the results screen.
export class Match {
  private engine: Engine;
  input: Input;
  private running = false;
  private game: GameModule | null = null;
  private ctx: MatchContext | null = null;
  private onFinish: StartOpts['onFinish'] | null = null;
  private onRanked: StartOpts['onRanked'] | null = null;

  // Voice-bark edge detection for the local player (players[0]): barks fire on
  // state transitions this frame (ability used, dash started, rival KO'd).
  private chaos: Chaos | null = null;
  private vPrevLives: number[] = [];
  private vPrevCd = 0;
  private vPrevDash = 0;
  private vPrevDead: boolean[] = [];
  private vPrevHp = 0;
  private vPrevStun = 0;
  /** First-run coach: while it is up the 3-2-1 waits. */
  private coach: Coach | null = null;

  // --- party idle watch (offline AFK) ---
  private idle: IdleOpts | null = null;
  private idleT = 0;
  private idleActive = 0;
  private idleAny = false;
  private idleWarned = false;
  private idleLast = 0;
  private idleFresh = false; // an input event arrived since the last frame
  private noteInput = () => { this.idleFresh = true; };
  private static IDLE_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'touchmove', 'wheel'] as const;

  // --- intro state ---
  /** Seconds of frozen countdown left (0 = the game is live). */
  private countT = 0;
  /** Seconds the control ribbon + YOU marker stay up (counts through GO). */
  private introT = 0;
  private goT = 0;
  /** True while the game's own init() runs: its banner is kept for the countdown. */
  private inInit = false;
  /** A "GO!…" banner a game fired from init(), replayed at the real GO. */
  private goBanner: { text: string; col?: string } | null = null;
  /** The banner held on screen through the countdown (game name or role reveal). */
  private introBanner: { text: string; col?: string } | null = null;

  constructor(engine: Engine, input: Input) {
    this.engine = engine;
    this.input = input;
    // Read-only probe for automated checks (is the countdown really frozen?).
    (globalThis as any).__baProbe = () => this.ctx && this.running ? {
      countT: this.countT,
      introT: this.introT,
      coach: !!this.coach,
      players: this.ctx.players.map((p) => ({ x: p.x, z: p.z, y: p.y, pos: p.pos, cd: p.cd, score: p.score, lives: p.lives, hp: p.hp, dead: p.dead })),
    } : null;
  }

  setShakeScale(s: number) {
    this.engine.camera.setShakeScale(s);
  }
  setQuality(t: 'low' | 'medium' | 'high' | 'ultra') {
    this.engine.setQuality(t);
  }

  private fx: Fx = {
    banner: (t, c) => this.banner(t, c),
    shake: (a) => this.engine.camera.shake(a),
    burst: (x, z, col, n = 16) => this.spawnBurst(x, z, col, n),
    hitstop: (s) => this.engine.hitstop(s),
  };

  // Banners fired from a game's init() (role reveals like "YOU ARE THE GUARD!")
  // stay up for the whole countdown instead of 0.9 s. A start call ("GO! 🏁")
  // would lie during 3-2-1, so it is held back and shown at the real GO.
  private banner(text: string, col?: string) {
    if (this.inInit && text) {
      if (/^GO\b/i.test(text)) { this.goBanner = { text, col }; return; }
      this.introBanner = { text, col };
      HUD.banner(text, col, 0);
      return;
    }
    HUD.banner(text, col);
  }

  private spawnBurst(x: number, z: number, col: string, n: number) {
    fxBurst(this.engine.scene, x, z, col, n);
  }

  private tickParts(dt: number) {
    fxTick(dt);
  }

  start(opts: StartOpts) {
    this.stop();
    this.onFinish = opts.onFinish;
    this.onRanked = opts.onRanked ?? null;
    const game = gameById(opts.gameId);
    const family = familyById(game.familyId);
    this.game = makeGame(game);
    const isGoal = game.mechanic === 'goal';
    // Ice push plays on a small round rink; the climb is a long narrow slope.
    const isClimb = game.mechanic === 'climb';
    const isIce = game.mechanic === 'icepush';
    const isSprint = game.mechanic === 'sprint';
    // Foot Brawl builds its own pitch and drives its own camera (frameArena),
    // so it just uses the base arena size.
    const halfSize = isGoal ? ASBASE * 0.48 : isIce ? ASBASE * 0.7 : isClimb ? CLIMB_L : isSprint ? ASBASE * 2 : ASBASE;

    this.engine.clearScene();
    const world = buildWorld(this.engine.scene, family, game, halfSize, isClimb ? { w: CLIMB_W, l: CLIMB_L } : undefined);
    const hazards = new Hazards(this.engine.scene, game, family, halfSize, this.fx);

    // Roster: local hero + three distinct rivals (FFA) — random, or the party's own three.
    let rivals = HEROES.filter((h) => h.key !== opts.hero.key);
    for (let i = rivals.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rivals[i], rivals[j]] = [rivals[j], rivals[i]];
    }
    const fixed = (opts.rivals ?? []).filter((h) => h.key !== opts.hero.key);
    if (fixed.length >= 3) rivals = fixed;
    const roster: Hero[] = [opts.hero, rivals[0], rivals[1], rivals[2]];
    const sides = ['bottom', 'top', 'left', 'right'] as const;
    const players = roster.map((h, i) => {
      const p = new Player(h, i === 0, i, i as 0 | 1);
      p.side = sides[i];
      return p;
    });

    const ctx: MatchContext = {
      scene: this.engine.scene,
      camera: this.engine.camera,
      world,
      hazards,
      game,
      family,
      players,
      decoys: [],
      input: this.input,
      diff: DIFFICULTY[opts.diff],
      fx: this.fx,
      halfSize,
      setObjective: HUD.setObjective,
      setScore: HUD.setScore,
      setClock: HUD.setClock,
      // A game that was quit can still have a delayed finish pending; it must
      // never end the match that replaced it.
      finish: (ranked, subtitle) => { if (ctx.live) this.finish(ranked, subtitle); },
      live: true,
    };
    this.ctx = ctx;

    // Ice push + hockey pull back so the FULL arena fits, extra on portrait
    // phones where the rink corners were getting cut off. The chase game uses a
    // steep near-overhead view so the whole yard reads at a glance.
    // The zoom is a function of orientation so rotating the phone mid-match re-frames correctly.
    if (game.mechanic === 'chase' || game.mechanic === 'maze' || game.mechanic === 'dodgeball') this.engine.camera.frameTopDown(halfSize);
    else if (isClimb) this.engine.camera.frame(17, 1, { halfW: CLIMB_W * 1.06, anchor: 0.6, track: true });
    else this.engine.camera.frame(halfSize, isGoal ? 1.2 : isIce ? 1.12 : game.mechanic === 'hotpotato' ? 1.05 : game.mechanic === 'kart' ? 1.05 : 1.0, { shape: game.shape });

    // Floor Is Lava is wall-to-wall glowing lava: tame the family bloom/exposure.
    this.engine.post.setGrade(game.mechanic === 'lavafloor'
      ? { ...FAMILY_GRADE[family.id], bloom: 0.2, exposure: 0.92 }
      : FAMILY_GRADE[family.id] ?? {});
    // Game-name call first, so a role banner from init() replaces it (it used to
    // be the other way round: "YOU ARE THE GUARD!" was overwritten at once).
    const ownCount = OWN_COUNTDOWN[game.mechanic] ?? 0;
    this.countT = ownCount ? 0 : COUNT_FROM * COUNT_STEP;
    this.goT = 0;
    this.goBanner = null;
    this.introBanner = null;
    HUD.showHud(true);
    if (!ownCount) {
      this.introBanner = { text: game.name + '!', col: '#' + new THREE.Color(family.theme.trim).getHexString() };
      HUD.banner(this.introBanner.text, this.introBanner.col, 0);
    }
    this.inInit = !ownCount;
    this.game.init(this.ctx);
    this.inInit = false;
    // Bots may not fire an instant ability on the frozen frames: a hair of
    // cooldown (it does not tick while dt is 0) expires on the first live frame.
    if (!ownCount) for (const p of players) if (!p.you && p.cd <= 0) p.cd = 1e-3;
    // Snapshot post-init state so the first loop frame doesn't read a stale
    // cooldown as a fresh ability/dash and fire a spurious bark.
    this.chaos = Chaos.supports(game.mechanic) ? new Chaos() : null;
    this.vPrevCd = players[0].cd;
    this.vPrevDash = players[0].dashCd;
    this.vPrevDead = players.map((p) => p.dead);
    this.vPrevLives = players.map((p) => p.lives);
    this.vPrevHp = players[0].hp;
    this.vPrevStun = 0;
    markPlayers(players);
    // The round action button + JUMP for this game. A game with a role-specific
    // button (Night Heist) has already set its own from init().
    const roleSet = game.mechanic === 'maze';
    HUD.setControls(game.id);
    if (roleSet) HUD.setAbility(document.getElementById('mzLight')?.getClientRects().length ? 'own' : 'none');
    // Short rule line under the clock; the role games print their own.
    HUD.setObjective(howTo(game.id).rule ?? this.game.objective);
    this.input.setEnabled(true);
    this.input.setMode(this.game.stickMode);
    this.running = true;
    SFX.unlock();
    SFX.playMusic(family.id);
    characterVoice.spawn(opts.hero.key).catch(() => {});

    // Intro: control ribbon + YOU marker for every game, frozen 3-2-1 for all
    // but the games that count themselves in.
    this.introT = ownCount ? ownCount + INTRO_AFTER_GO / 2 : this.countT + INTRO_AFTER_GO;
    HUD.showHowLine(isTouchDevice() ? '👆' : '⌨️', controlLine(game.id));
    if (this.countT > 0) {
      document.body.classList.add('counting');
      addEventListener('pointerdown', this.blockButtons, true);
      // The very first match on this device: a 3-step coach on the real
      // controls holds the countdown (skippable, then never shown again).
      if (coachWanted()) {
        this.coach = new Coach(this.input, this.game.stickMode, abilityOf(game.id), () => {
          this.coach = null;
          HUD.showCount(String(COUNT_FROM));
          SFX.countdown();
        });
      } else {
        HUD.showCount(String(COUNT_FROM));
        SFX.countdown();
      }
    } else {
      SFX.start();
    }

    this.startIdleWatch(opts.idle ?? null);
    this.engine.start((dt, elapsed) => this.loop(dt, elapsed));
  }

  // --- party idle watch ---------------------------------------------------------
  private startIdleWatch(opts: IdleOpts | null) {
    this.stopIdleWatch();
    this.idle = opts;
    this.idleT = 0;
    this.idleActive = 0;
    this.idleAny = false;
    this.idleWarned = false;
    this.idleFresh = false;
    this.idleLast = performance.now();
    if (!opts) return;
    for (const ev of Match.IDLE_EVENTS) addEventListener(ev, this.noteInput, { capture: true, passive: true });
  }
  private stopIdleWatch() {
    for (const ev of Match.IDLE_EVENTS) removeEventListener(ev, this.noteInput, { capture: true });
    this.idle = null;
  }
  /** Seconds of live play and whether the player touched anything, for the game that is running / just ended. */
  idleReport(): IdleReport {
    return { liveSec: this.idleActive, gaveInput: this.idleAny };
  }
  /** One live frame of the idle watch (real time, not the slow-motion game clock). */
  private tickIdle(you: Player) {
    const w = this.idle;
    if (!w) return;
    const now = performance.now();
    const dt = Math.min(Math.max(now - this.idleLast, 0) / 1000, 0.25); // a frozen tab is not idle time
    this.idleLast = now;
    // A held stick, a gamepad or a hockey drag also count (they raise no new events).
    const active = this.idleFresh || this.input.ax !== 0 || this.input.ay !== 0 || this.input.hockeyDX !== 0;
    this.idleFresh = false;
    if (active) {
      this.idleAny = true;
      this.idleT = 0;
      if (this.idleWarned) { this.idleWarned = false; w.on('ok', 0); }
    }
    this.idleActive += dt;
    // Knocked out and watching, or frozen by the coach: not expected to play.
    if (you.dead || this.coach) {
      if (this.idleWarned) { this.idleWarned = false; w.on('ok', 0); }
      return;
    }
    if (active) return;
    this.idleT += dt;
    if (!this.idleWarned && this.idleT >= w.limitSec - w.warnSec) {
      this.idleWarned = true;
      w.on('warn', Math.max(1, Math.round(w.limitSec - this.idleT)));
    }
    if (this.idleT >= w.limitSec) {
      const cb = w.on;
      this.stopIdleWatch();
      cb('away', 0);
    }
  }

  /** Capture-phase guard: game buttons do nothing until GO (✕ / 🔊 still work). */
  private blockButtons = (e: Event) => {
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('#quit, #mute, #coach, ' + HOLD_BUTTONS)) return;
    e.stopPropagation();
  };

  /**
   * One frozen countdown frame. The game still ticks — with dt = 0 and the
   * stick read as centred — so its camera, HUD and idle animations settle, but
   * no position, timer or cooldown can advance. Taps are thrown away.
   */
  private tickCountdown(dt: number, elapsed: number) {
    if (!this.game || !this.ctx) return;
    const before = Math.ceil(this.countT / COUNT_STEP - 1e-6);
    if (this.coach) this.coach.tick(dt);
    else this.countT -= dt;
    const n = Math.ceil(this.countT / COUNT_STEP - 1e-6);
    this.input.takeAbility();
    this.input.takeJump();
    this.input.hockeyDX = 0;
    const ax = this.input.ax, ay = this.input.ay;
    this.input.ax = 0;
    this.input.ay = 0;
    this.game.tick(0, elapsed);
    this.input.ax = ax;
    this.input.ay = ay;
    this.ctx.world.tick(dt);
    if (this.countT <= 0) this.go();
    else if (n !== before && n > 0) { HUD.showCount(String(n)); SFX.countdown(); }
  }

  private go() {
    this.countT = 0;
    this.goT = GO_SHOW;
    removeEventListener('pointerdown', this.blockButtons, true);
    document.body.classList.remove('counting');
    this.input.takeAbility();
    this.input.takeJump();
    this.input.hockeyDX = 0;
    HUD.showCount('GO!', true);
    // The big GO! is the start call. A game's own "GO! 🎢 MASH SPEED UP!" keeps
    // only its instruction part; otherwise the held name / role banner fades.
    const rest = (this.goBanner?.text ?? '').replace(/^GO!?\s*/i, '').trim();
    if (/[a-z]/i.test(rest)) HUD.banner(rest, this.goBanner?.col);
    else if (this.introBanner) HUD.banner(this.introBanner.text, this.introBanner.col, 650);
    this.goBanner = null;
    this.introBanner = null;
    SFX.gem();
    // The frozen frames kept every bot's cooldown pinned; release it now.
    if (this.ctx) for (const p of this.ctx.players) if (!p.you && p.cd <= 1e-3) p.cd = 0;
  }

  /** Control ribbon fade-out and the "YOU ▼" marker that follows the local hero. */
  private tickIntro(dt: number) {
    if (this.goT > 0) {
      this.goT -= dt;
      if (this.goT <= 0) HUD.hideCount();
    }
    if (this.introT <= 0 || !this.ctx) return;
    if (this.coach) return; // the coach has the stage; ribbon + marker wait with the countdown
    this.introT -= dt;
    if (this.introT <= 0) {
      HUD.hideHowLine(true);
      HUD.hideYouMark();
      return;
    }
    HUD.trackYou(this.engine.camera.cam, this.ctx.players[0]);
  }

  private loop(dt: number, elapsed: number) {
    if (!this.running || !this.game || !this.ctx) return;
    this.input.pollGamepad();
    this.tickIntro(dt);
    if (this.countT > 0) { this.idleLast = performance.now(); this.idleFresh = false; return this.tickCountdown(dt, elapsed); }
    this.tickIdle(this.ctx.players[0]);
    if (!this.running) return; // the idle watch ended the party

    if (this.input.takeAbility()) this.game.ability();
    if (this.input.takeJump() && this.game.jump) this.game.jump();

    const you = this.ctx.players[0];
    // Snowball / bomb / crate games: the button throws what you hold, else it is your hero power.
    if (this.ctx.game.mechanic === 'throwfight') HUD.setAbilityLabel(you.held ? THROW_SPEC : HUD.POWER_SPEC);
    HUD.setAbilityHint(you.dead ? '' : you.armed ? 'armed' : you.cd <= 0 ? 'ready' : '', you.held ? 0 : you.cd);

    this.chaos?.tick(dt, this.ctx.players, this.engine);
    this.game.tick(dt, elapsed);
    this.ctx.world.tick(dt);
    this.voiceBarks(you);
    this.tickParts(dt);
  }

  // Per-frame juice + voice barks off local-player state transitions this
  // frame: ability use, dashes, and knockouts get hitstop/shake/burst plus the
  // matching bark. dodge/ability/trash barks are throttled inside
  // characterVoice so rapid events don't stack.
  private voiceBarks(you: Player) {
    if (!this.ctx) return;
    const key = you.hero.key;
    // Ability used: cooldown transitioned from ready to charging.
    if (this.vPrevCd <= 0 && you.cd > 0) {
      characterVoice.ability(key).catch(() => {});
      this.engine.hitstop(0.04);
      this.engine.camera.shake(0.3);
    }
    this.vPrevCd = you.cd;
    // Dodge: a dash just started (dash cooldown began).
    if (this.vPrevDash <= 0 && you.dashCd > 0) characterVoice.dodge(key).catch(() => {});
    this.vPrevDash = you.dashCd;
    // Vibration (SETTINGS): a tap when you are hit or stunned, a longer buzz for a knockout.
    const stun = Math.max(you.freezeT, you.flinchT);
    if (you.hp < this.vPrevHp - 0.5 || (stun > 0 && this.vPrevStun <= 0)) haptic(35);
    this.vPrevHp = you.hp;
    this.vPrevStun = stun;
    // Knockouts this frame: freeze-frame + shake + spark burst. Bigger when
    // it's you; a rival KO while you're alive also fires your trash bark.
    const players = this.ctx.players;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      // A knockout is an elimination OR losing one of several lives (ring falls).
      const lostLife = p.lives < (this.vPrevLives[i] ?? p.lives);
      if ((p.dead && !this.vPrevDead[i]) || lostLife) {
        const isYou = i === 0;
        this.engine.hitstop(isYou ? 0.12 : 0.07);
        this.engine.camera.shake(isYou ? 0.9 : 0.55);
        this.spawnBurst(p.x, p.z, isYou ? '#ff5a5a' : '#ffffff', isYou ? 22 : 14);
        koTaunt(p, players);
        if (isYou) haptic([70, 40, 110]);
        this.engine.slowmo(isYou ? 0.4 : 0.45, isYou ? 0.7 : 0.5);
      }
    }
    this.vPrevDead = players.map((q) => q.dead);
    this.vPrevLives = players.map((q) => q.lives);
  }

  private finish(ranked: Player[], subtitle: string) {
    if (!this.running) return;
    this.running = false;
    this.engine.stop();
    this.input.setEnabled(false);
    this.endIntro();
    this.stopIdleWatch(); // the report (idleReport) keeps its numbers for the party runner
    HUD.showHud(false);
    SFX.playMusic('menu');
    const you = ranked.find((p) => p.you)!;
    const youWon = ranked[0] === you;
    const daily = this.ctx ? recordDailyResult(this.ctx.game.id, youWon) : null;
    if (daily?.completed) subtitle += ` · 📅 DAILY COMPLETE! 🔥 ${daily.streak}-day streak`;
    if (youWon) {
      characterVoice.victory(you.hero.key).catch(() => {});
      SFX.win();
    } else {
      characterVoice.losing(you.hero.key).catch(() => {});
      SFX.lose();
    }
    // Finishing-order parade before the results screen.
    const isClimb = this.ctx?.game.mechanic === 'climb';
    const isKart = this.ctx?.game.mechanic === 'kart';
    const labels = ranked.map((p) => String((p as any)._res ?? ''));
    this.onRanked?.(ranked);
    victoryWalk(
      this.engine, ranked, labels,
      {
        z: Math.min(this.ctx?.halfSize ?? 30, 30) * 0.24, follow: isClimb, kart: isKart, laneZ: (this.ctx?.halfSize ?? 30) * 0.62,
        dancers: isTeamGame(this.ctx?.game.mechanic) ? ranked.slice(0, 2) : undefined, // 2 v 2: both winners dance
      },
      () => this.onFinish?.(ranked, subtitle, youWon),
    );
  }

  private endIntro() {
    if (this.countT > 0) HUD.hideBanner(); // quit mid-countdown: drop the held banner
    this.countT = 0;
    this.introT = 0;
    this.goT = 0;
    this.goBanner = null;
    this.coach?.close();
    this.coach = null;
    removeEventListener('pointerdown', this.blockButtons, true);
    HUD.hideIntro();
  }

  stop() {
    this.running = false;
    // The match is gone: delayed callbacks of its game must not fire into the
    // menu or the next match, and its global listeners must go.
    if (this.ctx) this.ctx.live = false;
    try { this.game?.dispose?.(); } catch (e) { console.warn('[match] game dispose failed', e); }
    this.engine.stop();
    this.input.setEnabled(false);
    this.endIntro();
    this.stopIdleWatch();
    HUD.showHud(false);
    this.game?.dispose?.();
    // Sweep any per-game button overlay so a match quit mid-play (or a new
    // match) never leaves a previous game's buttons on screen (e.g. the kart's
    // SPEED / ITEM buttons bleeding into another game).
    for (const id of ['boatUI', 'coUI', 'dodgeUI', 'dbUI', 'fbUI', 'hpUI', 'kartUI', 'mzUI', 'mcUI', 'raftUI', 'spUI']) {
      document.getElementById(id)?.remove();
    }
    if (this.ctx) {
      for (const d of this.ctx.decoys) this.engine.scene.remove(d.sprite);
      this.ctx.decoys = [];
    }
  }
}
