import { characterVoice } from '../core/voice-barks';
import { linesFor } from '../data/taunts';
import { heroByKey } from '../data/characters';
import * as HUD from '../ui/hud';
import type { Player } from '../game/player';
import type { MatchPlayerInfo } from './protocol';

// Who is who in an online match. Banners and taunts name the PERSON ("DAD
// FELL!") for real players and the hero ("ZIP FELL!") for bots — on a TV in a
// room full of people "Zip" means nothing, "Dad" does.

/** Short upper-case label per slot for banners and speech bubbles. */
export function bannerNames(players: MatchPlayerInfo[]): string[] {
  const out: string[] = [];
  for (const p of players) {
    const hero = heroByKey(p.heroKey).name;
    const own = (p.name ?? '').replace(/\s*\(bot\)$/i, '').trim().split(/\s+/)[0] ?? '';
    out[p.slot] = (p.bot || !own ? hero : own).slice(0, 10).toUpperCase();
  }
  return out;
}

/**
 * TV mode: nobody is "you", so when someone is knocked down a surviving rival
 * gloats out loud — a real player if there is one — under that player's name.
 */
export function tvTaunt(victim: Player, players: Player[], names: string[], humans: Set<number>) {
  const alive = players.filter((q) => q !== victim && !q.dead);
  const pool = alive.filter((q) => humans.has(q.index));
  const from = pool.length ? pool : alive;
  const r = from[Math.floor(Math.random() * from.length)];
  if (!r) return;
  if (humans.has(r.index)) characterVoice.trash(r.hero.key).catch(() => {});
  HUD.taunt(names[r.index] ?? r.hero.name, linesFor(r.hero.key).trash, r.hero.col);
}
