import type { Hero } from '../data/characters';
import { gameById } from '../data/maps';
import { store } from '../core/storage';
import type { Match } from './match';
import type { Player } from './player';
import {
  CARD_SEC, RESULT_SEC, AFK_WARN_SEC, AFK_MIN_ACTIVE_SEC, PARTY_GAMES,
  afkLimitFor, partyPoints, pickOfflineGames, rankParty,
} from '../data/party';
import {
  showPartyCard, showPartyResult, showPartyPodium, showAfkPrompt, hideAfkPrompt, showAway, clearPartyScreens,
  type PartySeat,
} from '../ui/online';

// The OFFLINE party: the same 5-game party the server runs (server/src/rooms.ts),
// played on this device against three bots. Same order of screens, same points,
// same podium, same idle rule — only the driver differs:
//
//   card (HOW TO PLAY, "GAME 2 OF 5", standings, countdown)
//     → the game (the normal offline Match, unchanged)
//     → quick result (+10 / +6 / +3 / +1)
//     → … five times … → podium → PLAY AGAIN / HOME
//
// Idle rule: 20 s without any input while the hero is in a live game ends the
// party with the "you were away" screen (bots playing each other for nobody is
// pointless); a whole game without a single input asks "are you still there?"
// on the next card, and no answer by the end of its countdown ends it too.

export interface PartyHost {
  /** A game is about to take the screen (menus hidden, BACK / ✕ must work). */
  gameStarts: () => void;
  /** The game is over or was stopped: menus are back. */
  gameEnds: () => void;
  /** PLAY AGAIN on the podium. */
  again: () => void;
  /** HOME, or the party was left. */
  home: () => void;
}

export class OfflineParty {
  private hero!: Hero;
  private rivals: Hero[] = [];
  private seats: PartySeat[] = [];
  private games: string[] = [];
  private idx = 0;
  private points = [0, 0, 0, 0];
  private firsts = [0, 0, 0, 0];
  private lastOrder: number[] = [];
  private diff: 'easy' | 'normal' = 'normal';
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The last game went by without one input: the next card asks. */
  private askStay = false;
  private stayed = false;
  private inGame = false;
  /** True from start() until the podium's buttons, HOME or stop(). */
  running = false;

  constructor(private match: Match, private host: PartyHost) {}

  start(hero: Hero, rivals: Hero[]) {
    this.stop();
    const first = store.get('played') !== '1';
    this.hero = hero;
    this.rivals = rivals.slice(0, 3);
    this.seats = [hero, ...this.rivals].map((h, i) => ({ name: h.name, heroKey: h.key, bot: i > 0, you: i === 0 }));
    // A brand-new player opens with an easy game and meets gentle bots.
    this.games = pickOfflineGames(first);
    this.diff = first ? 'easy' : 'normal';
    this.idx = 0;
    this.points = [0, 0, 0, 0];
    this.firsts = [0, 0, 0, 0];
    this.lastOrder = [];
    this.askStay = false;
    this.running = true;
    this.card();
  }

  /** Stop everything (the player left, or another flow takes over). */
  stop() {
    this.clearTimer();
    hideAfkPrompt();
    if (this.inGame) { this.inGame = false; this.match.stop(); this.host.gameEnds(); }
    this.running = false;
  }

  /** True while one of the party's games is on screen. */
  get playing() {
    return this.inGame;
  }

  private clearTimer() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }
  private after(sec: number, fn: () => void) {
    this.clearTimer();
    this.timer = setTimeout(() => { this.timer = null; fn(); }, sec * 1000);
  }

  // --- 1. the HOW TO PLAY card ---------------------------------------------------
  private card() {
    if (!this.running) return;
    this.stayed = !this.askStay;
    showPartyCard({
      gameNum: this.idx + 1, ofN: this.games.length, gameId: this.games[this.idx], mode: 'ffa', seats: this.seats,
      points: this.points, firsts: this.firsts, lastOrder: this.lastOrder, inSec: CARD_SEC, askStay: this.askStay,
    }, {
      skip: () => { if (this.stayed) this.play(); },
      leave: () => this.leave(),
      stay: () => { this.stayed = true; },
    });
    this.after(CARD_SEC, () => {
      // Asked "are you still there?" and nobody tapped: stop here.
      if (!this.stayed) { this.away(); return; }
      this.play();
    });
  }

  // --- 2. the game -----------------------------------------------------------------
  private play() {
    if (!this.running || this.inGame) return;
    this.clearTimer();
    const gameId = this.games[this.idx];
    clearPartyScreens();
    store.set('played', '1');
    this.inGame = true;
    this.askStay = false;
    this.host.gameStarts();
    this.match.start({
      hero: this.hero,
      diff: this.diff,
      gameId,
      rivals: this.rivals,
      idle: {
        limitSec: afkLimitFor(gameById(gameId).mechanic),
        warnSec: AFK_WARN_SEC,
        on: (what, sec) => {
          if (what === 'warn') showAfkPrompt(sec, () => { /* the tap itself is input: the watch answers 'ok' */ });
          else if (what === 'ok') hideAfkPrompt();
          else this.away();
        },
      },
      onRanked: (ranked) => this.result(ranked), // the result goes up over the victory parade…
      onFinish: () => this.advance(), // …and the parade's end moves the party on
    });
  }

  // --- 3. the quick result (over the finished game's victory parade) -------------------
  private result(ranked: Player[]) {
    if (!this.running) return;
    hideAfkPrompt();
    const order = ranked.map((p) => p.index);
    const rows = ranked.map((p, place) => {
      const pts = partyPoints(place);
      this.points[p.index] += pts;
      if (place === 0) this.firsts[p.index]++;
      return { seat: p.index, pts, label: String((p as unknown as { _res?: string })._res ?? '') };
    });
    this.lastOrder = order;
    // A whole game without touching anything: ask on the next card.
    const idle = this.match.idleReport();
    this.askStay = !idle.gaveInput && idle.liveSec >= AFK_MIN_ACTIVE_SEC;
    showPartyResult({
      gameNum: this.idx + 1, ofN: this.games.length, gameId: this.games[this.idx], mode: 'ffa', seats: this.seats,
      rows, winnerTeam: -1, inSec: RESULT_SEC, last: this.idx >= this.games.length - 1,
    }, { next: () => this.advance() }); // NEXT skips the rest of the parade
  }

  /** After the result: the next card, or the podium after the last game. */
  private advance() {
    if (!this.running || !this.inGame) return;
    this.inGame = false;
    this.match.stop(); // ends the parade if NEXT was tapped; frees the arena
    this.host.gameEnds();
    if (this.idx >= this.games.length - 1) this.podium();
    else { this.idx++; this.card(); }
  }

  // --- 4. the podium -----------------------------------------------------------------
  private podium() {
    if (!this.running) return;
    this.running = false;
    // Idle through the whole last game: no podium for nobody — the "away" screen instead.
    if (this.askStay) { showAway(); return; }
    showPartyPodium({
      mode: 'ffa', seats: this.seats, order: rankParty(this.points, this.firsts, this.lastOrder), points: this.points,
      games: this.games.length || PARTY_GAMES, winnerTeam: -1,
    }, { again: () => this.host.again(), home: () => this.host.home() });
  }

  private leave() {
    this.stop();
    this.host.home();
  }

  /** Nobody is at the controls: the party ends with a friendly screen. */
  private away() {
    this.stop();
    showAway();
  }

  /** Test / debug handle (only reachable through ?debug=1). */
  debugState() {
    return { games: this.games.slice(), idx: this.idx, points: this.points.slice(), firsts: this.firsts.slice(), lastOrder: this.lastOrder.slice(), running: this.running, inGame: this.inGame };
  }
}
