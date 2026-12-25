import * as THREE from 'three';
import { setText, setHTML } from '../../ui/domcache';
import type { Player } from '../player';
import type { GameModule, MatchContext } from '../context';
import { setupRoster, tickRoster, rankBy } from '../freeroam';
import { matchTime } from '../../core/tuning';
import { SFX } from '../../core/audio';
import { setScore, setObjective } from '../../ui/hud';
import { tr } from '../../data/i18n';
import { fxConfetti, fxImpact, fxPulse, fxSparkle, fxStreaks, fxTrail } from '../fx/kit';
import { FootCore, T, BALL_R, HERO_R, WIN_GOALS, MATCH_SECS, teamOf } from './footcore';
import { buildFootArena, type FootArena } from '../art/footbrawl';

// FOOT BRAWL (Wildwood tier 4): 2v2 table football under floodlights. BLUE
// (left) vs RED (right); an ATTACKER + a DEFENDER per team slide up/down their
// rails and knock the ball into the rival goal. SMASH = a cannon shot when the
// ball is in reach, WIDEN = the rival goal opens wide for a moment. First team
// to 3 goals in a one-minute match.
//
// This file is the picture, the sound and the buttons. The rules (ball, rails,
// bots, SMASH / WIDEN, DIZZY) live in footcore.ts, the stadium in
// art/footbrawl.ts.

/** The heroes are drawn at this fraction of their usual size so the ball and the lanes stay visible. */
const HERO_SCALE = 0.6;
const GOLD = new THREE.Color(0xffd23f), WHITE = new THREE.Color(0xffffff);
const TEAM_COL = [new THREE.Color(0x4dc3ff), new THREE.Color(0xff5a6a)];
const TEAM_CSS = ['#4DC3FF', '#ff4da6'];

export class FoosballGame implements GameModule {
  readonly stickMode = 'float' as const;
  title = 'Foot Brawl';
  objective = '⚽ Slide up/down · SMASH on the ball · WIDEN the enemy goal — first to 3!';

  private ctx!: MatchContext;
  private finished = false;
  private timeLeft = MATCH_SECS;
  /** The rules: see footcore.ts. */
  private core!: FootCore;
  private arena!: FootArena;
  private coin = 0;                  // who takes a level match (tossed at the start)
  private open = [0, 0];             // how far each goal is drawn open, 0..1
  private hitFx = 0;                 // ball squash after a touch
  private cueT = 0;                  // beat of the player's SMASH ring
  private trailT = 0;
  private clock = 0;
  private inNet = { t: 0, x: 0, z: 0, vx: 0 }; // the ball lying in the net after a goal

  private smashBtn: HTMLButtonElement | null = null;
  private widenBtn: HTMLButtonElement | null = null;
  private chips: HTMLElement[] = [];
  private shown = { smash: '', widen: '', score: [-1, -1] };

  init(ctx: MatchContext) {
    this.ctx = ctx;
    this.title = ctx.game.name;
    this.finished = false;
    this.timeLeft = matchTime(MATCH_SECS);
    this.core = new FootCore(ctx.halfSize, ctx.diff);
    this.coin = Math.random() < 0.5 ? 0 : 1;
    this.open = [0, 0]; this.hitFx = 0; this.cueT = 0; this.trailT = 0; this.clock = 0; this.inNet.t = 0;
    const core = this.core;

    // Evening stadium light on top of the world's sun (which casts the shadows):
    // a soft sky fill and a warm bounce off the grass. Kept moderate: the
    // floodlights are painted, not extra lamps.
    ctx.scene.fog = null;
    ctx.scene.add(new THREE.AmbientLight(0xdfe6ff, 0.5));
    ctx.scene.add(new THREE.HemisphereLight(0xfff0d8, 0x2f6a3a, 0.45));
    // The world's plain green field stays as the far ground, under the stadium's own.
    const field = ctx.world.floorMesh as THREE.Mesh | null;
    if (field) { field.position.y = -0.4; (field.material as THREE.MeshStandardMaterial).color?.setHex(0x14261f); }

    this.arena = buildFootArena(ctx.scene, {
      X: core.X, Z: core.Z, goalHalf: core.goalHalf, railX: core.railX,
      widenMul: T.widenMul, heroR: HERO_R, ballR: BALL_R, reach: T.smashReach,
    });

    setupRoster(ctx, '', 0.5);
    ctx.players.forEach((p) => {
      const blue = p.index < 2;
      p.x = core.railX[p.index]; p.z = core.pz[p.index];
      p.vx = 0; p.vz = 0; p.dead = false;
      p.group.scale.setScalar(HERO_SCALE);
      // Angle toward the camera so we see the heroes' fronts (turned a touch
      // toward the goal they attack).
      p.standFacing = blue ? 0.5 : -0.5;
      // The team base IS the marker: hide the big rings.
      if (p.ring) p.ring.visible = false;
      if (p.glow) p.glow.visible = false;
      setScore(p, blue ? '🔵' : '🔴');
    });

    // Angled 3/4 "stadium" view so the heroes read as standing figures.
    ctx.camera.frameAngled(core.X + 4, core.Z + 5);

    this.buildUI();
    this.sync(0);
    setObjective(this.objective);
    ctx.fx.banner('⚽ FOOT BRAWL — FIRST TO 3!', '#7CF07C');
  }

  // --- input ------------------------------------------------------------------
  ability() { this.core.doSmash(0); }
  jump() { this.core.doSmash(0); }

  // --- tick -------------------------------------------------------------------
  tick(dt: number, elapsed: number) {
    if (this.finished) return;
    const ctx = this.ctx, core = this.core;
    this.timeLeft -= dt; ctx.setClock(this.timeLeft);
    this.clock += dt;
    core.step(dt, ctx.input.ay);
    this.playEvents();
    this.sync(dt);
    this.updateUI();
    tickRoster(ctx, dt, elapsed);

    const s = core.score;
    if (s[0] >= WIN_GOALS) return this.doFinish(0, 'BLUE team wins the brawl!');
    if (s[1] >= WIN_GOALS) return this.doFinish(1, 'RED team wins the brawl!');
    if (this.timeLeft <= 0) {
      if (s[0] !== s[1]) return this.doFinish(s[0] > s[1] ? 0 : 1, s[0] > s[1] ? 'Time! BLUE wins.' : 'Time! RED wins.');
      // Level at the whistle: a coin tossed at kick-off decides (it used to be BLUE, the player's team, every time).
      return this.doFinish(this.coin, this.coin === 0 ? 'Time! A draw — BLUE wins the coin toss.' : 'Time! A draw — RED wins the coin toss.');
    }
  }

  /** Put the picture where the rules say everything is. */
  private sync(dt: number) {
    const ctx = this.ctx, core = this.core, arena = this.arena;
    this.hitFx = Math.max(0, this.hitFx - dt);
    for (const side of [0, 1]) {
      const target = core.widenT[side] > 0 ? 1 : 0;
      this.open[side] += (target - this.open[side]) * Math.min(1, 9 * dt);
      if (Math.abs(target - this.open[side]) < 0.004) this.open[side] = target;
      arena.setOpen(side, this.open[side]);
    }
    for (const p of ctx.players) {
      const i = p.index, base = arena.bases[i];
      p.x = core.railX[i]; p.z = core.pz[i]; p.vz = core.pvz[i]; p.vx = 0;
      const dizzy = core.stunT[i] > 0;
      // DIZZY: the hero spins and the base under it blinks.
      if (dizzy) p.group.rotation.y = (1 - core.stunT[i] / T.stun) * Math.PI * 4;
      else { p.group.rotation.y = 0; p.standFacing = i < 2 ? 0.5 : -0.5; }
      base.position.set(p.x, 0.08, p.z);
      base.visible = !dizzy || Math.sin(this.clock * 38) > -0.2;
    }
    // The player's SMASH ring: faint when a SMASH is ready, bright and beating when the ball is inside it.
    const cue = arena.cue, cm = cue.material as THREE.MeshBasicMaterial;
    const ready = core.resetT <= 0 && core.stunT[0] <= 0 && core.smashCd[0] <= 0, now = ready && core.inReach(0);
    this.cueT += dt * (now ? 14 : 3);
    cue.position.x = core.railX[0]; cue.position.z = core.pz[0];
    const want = now ? 0.75 + 0.25 * Math.sin(this.cueT) : ready ? 0.2 : 0;
    cm.opacity += (want - cm.opacity) * Math.min(1, 14 * dt);
    cue.visible = cm.opacity > 0.01;

    const ball = arena.ball, net = this.inNet;
    if (net.t > 0) {
      // Just scored: the ball rolls to the back of the net before it is put on the spot again.
      net.t -= dt; net.x += net.vx * dt; net.vx *= Math.max(0, 1 - 7 * dt);
      ball.position.set(net.x, BALL_R + 0.12, net.z);
    } else {
      ball.position.set(core.bx, BALL_R + 0.12, core.bz);
      ball.rotation.z -= core.bvx * dt / BALL_R; ball.rotation.x += core.bvz * dt / BALL_R;
    }
    ball.scale.setScalar(1 + this.hitFx * 0.55);
    // A cannon shot leaves a short trail.
    if (core.hot >= 0 && dt > 0 && (this.trailT -= dt) <= 0) {
      this.trailT = 0.02;
      fxTrail(core.bx, BALL_R + 0.2, core.bz, TEAM_COL[core.hot], 2.2);
      fxTrail(core.bx, BALL_R + 0.2, core.bz, WHITE, 1.2);
    }
    arena.tick(dt, this.clock);
  }

  /** Sound, sparks and banners for what the rules just did. */
  private playEvents() {
    const ctx = this.ctx, core = this.core, arena = this.arena;
    for (const e of core.events) {
      switch (e.k) {
        case 'smash': {
          const dir = core.dirOf(e.i), c = TEAM_COL[teamOf(e.i)];
          this.hitFx = 0.3; SFX.hit(); ctx.fx.shake(1.3); ctx.fx.hitstop(0.045);
          fxImpact(e.x, BALL_R + 0.2, e.z, GOLD, 0.9, dir, 0);
          fxStreaks(e.x, BALL_R + 0.4, e.z, dir, 0, c, 7);
          fxPulse(core.railX[e.i], core.pz[e.i], c, true);
          if (e.i === 0) ctx.fx.banner('⚡ SMASH!', '#FFD23F');
          break;
        }
        case 'miss': if (e.i === 0) SFX.tick(); break;
        case 'stun': {
          const o = ctx.players[e.i];
          o.setStatusIcon('🐦💫🐦', T.stun);
          fxImpact(o.x, 3.2, o.z, GOLD, 0.7);
          if (e.i === 0) ctx.fx.banner('😵 DIZZY!', '#FFD23F');
          break;
        }
        case 'touch':
          this.hitFx = 0.16; SFX.bump();
          if (e.hot) { ctx.fx.shake(0.9); fxImpact(e.x, BALL_R + 0.2, e.z, WHITE, 0.6); }
          else ctx.fx.burst(e.x, e.z, ctx.players[e.i].hero.col, 5);
          break;
        case 'wall': if (e.end) { SFX.bump(); ctx.fx.burst(e.x, e.z, '#ffffff', 4); } else SFX.tick(); break;
        case 'widen': {
          const gx = e.side === 0 ? -core.X : core.X, c = TEAM_COL[e.side];
          SFX.power();
          for (const s of [-1, 1]) fxSparkle(gx, 2.2, s * core.goalHalf * T.widenMul, c, 6, 1.6);
          fxPulse(gx, 0, c, true);
          if (e.i === 0) ctx.fx.banner('🥅 WIDE OPEN!', '#7CF07C');
          break;
        }
        case 'goal': {
          const side = e.team === 0 ? 1 : 0, sx = side === 0 ? -1 : 1, c = TEAM_COL[e.team];
          SFX.win(); ctx.fx.shake(2.2); ctx.fx.hitstop(0.07);
          arena.netHit(side, e.z); arena.cheer(1.6);
          this.inNet.t = 0.6; this.inNet.x = e.x; this.inNet.z = e.z; this.inNet.vx = sx * 16;
          ctx.fx.burst(e.x, e.z, TEAM_CSS[e.team], 22);
          for (const s of [-1, 0, 1]) fxConfetti(sx * (core.X - 3), 3, e.z + s * 4.5, c, 12);
          for (const s of [-1, 1]) fxConfetti(s * core.X * 0.55, 4, -core.Z - 4, c, 10);
          ctx.fx.banner(e.team === 0 ? '🔵 BLUE GOAL!' : '🔴 RED GOAL!', TEAM_CSS[e.team]);
          ctx.players.forEach((p) => { p.group.rotation.y = 0; p.setStatusIcon(null); });
          this.pop(e.team);
          break;
        }
        case 'kickoff': ctx.fx.banner('GO! ⚽', '#FFD23F'); SFX.gem(); break;
      }
    }
    core.events.length = 0;
  }

  // --- HUD --------------------------------------------------------------------
  private buildUI() {
    document.getElementById('fbUI')?.remove();
    const ui = document.createElement('div');
    ui.id = 'fbUI';
    ui.style.cssText = 'position:fixed;inset:0;z-index:8;pointer-events:none;font-family:Bungee,system-ui,sans-serif;';
    // A score that reads at a glance: the team, a big number, three lamps (one per goal needed).
    const chip = (side: string, col: string, label: string) =>
      `<div id="fb${side}" class="hudBand ${side === 'Blue' ? 'dockL' : 'dockR'} fbChip" style="background:${col};">
        <span class="fbName">${label}</span><b class="fbNum">0</b><span class="fbPips"><i></i><i></i><i></i></span></div>`;
    ui.innerHTML = `
      <style>
        .fbChip{color:#fff;padding:4px 6px 4px 10px;border-radius:13px;font-size:13px;box-shadow:0 3px 0 rgba(0,0,0,.4);display:flex;gap:7px;align-items:center;border:2px solid rgba(255,255,255,.85)}
        #fbRed{flex-direction:row-reverse;padding:4px 10px 4px 6px}
        .fbNum{min-width:30px;height:30px;line-height:30px;border-radius:9px;background:#fff;color:#12142e;font-size:22px;text-align:center;display:block}
        .fbNum.pop{animation:fbPop .7s cubic-bezier(.2,1.6,.4,1)}
        .fbPips{display:flex;flex-direction:column-reverse;gap:2px}
        .fbPips i{display:block;width:7px;height:7px;border-radius:50%;background:rgba(0,0,0,.35);box-shadow:inset 0 0 0 1px rgba(255,255,255,.55)}
        .fbPips i.on{background:#ffd23f;box-shadow:0 0 5px #ffd23f}
        @keyframes fbPop{0%{transform:scale(1)}25%{transform:scale(1.9) rotate(-8deg)}100%{transform:scale(1)}}
        #fbUI .fbBtn{font-family:Bungee,system-ui,sans-serif;border:none;cursor:pointer;box-shadow:0 6px 0 rgba(0,0,0,.35);text-align:center;line-height:1.05;border-radius:50%;pointer-events:auto;transition:filter .12s,opacity .12s}
        #fbSmash{width:118px;height:118px;font-size:19px;color:#12142e;background:#FFD23F}
        #fbWiden{width:100px;height:100px;font-size:15px;color:#08320f;background:#3bd45a}
        #fbUI .fbBtn.cd{opacity:.5;filter:saturate(.5)}
        #fbSmash.far{filter:brightness(.82) saturate(.8)}
        #fbSmash.go{animation:fbGo .42s ease-in-out infinite;box-shadow:0 0 0 4px #fff,0 0 26px 10px rgba(255,210,63,.95),0 6px 0 rgba(0,0,0,.35)}
        #fbWiden.on{background:#b8ffbf;box-shadow:0 0 0 4px #fff,0 0 22px 8px rgba(120,255,140,.8),0 6px 0 rgba(0,0,0,.35)}
        @keyframes fbGo{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}
      </style>
      ${chip('Blue', '#2f6bd8', tr('BLUE'))}
      ${chip('Red', '#d8452f', tr('RED'))}
      <button id="fbWiden" data-nostick class="ctl ctlR fbBtn" data-key="alt1" style="--r:158px;--b:30px;">🥅<br>${tr('WIDEN')}</button>
      <button id="fbSmash" data-nostick class="ctl ctlR fbBtn" style="--r:18px;--b:22px;">⚡<br>${tr('SMASH')}</button>`;
    document.body.appendChild(ui);
    this.smashBtn = ui.querySelector('#fbSmash');
    this.widenBtn = ui.querySelector('#fbWiden');
    this.smashBtn!.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.core.doSmash(0); });
    this.widenBtn!.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.core.doWiden(0); });
    this.chips = [ui.querySelector('#fbBlue')!, ui.querySelector('#fbRed')!];
    this.shown = { smash: '', widen: '', score: [-1, -1] };
  }

  /** The score chip jumps when its team scores. */
  private pop(team: number) {
    const n = this.chips[team]?.querySelector<HTMLElement>('.fbNum');
    if (!n) return;
    n.classList.remove('pop'); void n.offsetWidth; n.classList.add('pop');
  }

  private updateUI() {
    const core = this.core, sh = this.shown;
    // Runs every frame: the DOM is only touched when something changes.
    for (const t of [0, 1]) {
      const n = core.score[t];
      if (sh.score[t] === n) continue;
      sh.score[t] = n;
      const el = this.chips[t];
      setText(el.querySelector('.fbNum'), String(n));
      el.querySelectorAll('.fbPips i').forEach((p, k) => p.classList.toggle('on', k < n));
    }
    if (this.smashBtn) {
      const cd = core.smashCd[0];
      // cd = counting down · far = ready, the ball is not in reach · go = SMASH NOW
      const state = core.stunT[0] > 0 || core.resetT > 0 || cd > 0 ? 'cd' : core.inReach(0) ? 'go' : 'far';
      if (state !== sh.smash) { sh.smash = state; this.smashBtn.className = `ctl ctlR fbBtn ${state}`; }
      setHTML(this.smashBtn, cd > 0 ? `⚡<br>${Math.ceil(cd)}s` : `⚡<br>${tr('SMASH')}`);
    }
    if (this.widenBtn) {
      const cd = core.widenCd[0], on = core.widenT[1] > 0;
      const state = on ? 'on' : cd > 0 ? 'cd' : '';
      if (state !== sh.widen) { sh.widen = state; this.widenBtn.className = `ctl ctlR fbBtn ${state}`; }
      setHTML(this.widenBtn, cd > 0 && !on ? `🥅<br>${Math.ceil(cd)}s` : `🥅<br>${tr('WIDEN')}`);
    }
  }

  private doFinish(winTeam: number, sub: string) {
    if (this.finished) return;
    this.finished = true; this.core.finished = true;
    document.getElementById('fbUI')?.remove();
    this.arena.ball.visible = false; this.arena.cue.visible = false;
    const ctx = this.ctx, s = this.core.score;
    const team = (p: Player) => teamOf(p.index);
    ctx.players.forEach((p) => {
      const mine = s[team(p)];
      (p as any)._res = team(p) === winTeam ? `🏆 ${s[winTeam]}–${s[1 - winTeam]}` : mine === 1 ? '1 goal' : `${mine} goals`;
    });
    ctx.fx.banner(winTeam === 0 ? '🔵 BLUE WINS!' : '🔴 RED WINS!', TEAM_CSS[winTeam]);
    ctx.finish(rankBy(ctx, (p) => team(p) === winTeam ? 1e6 : 0), sub);
  }
}
