// HOW TO PLAY text for every game, keyed by game id (see maps.ts / the server
// catalog). Shown on the versus screen, the online intermission, and as the
// control ribbon during the 3-2-1-GO countdown.
//
// Writing rules: very simple English, short sentences, no jargon. Buttons are
// named by the WORD printed on them (POWER, JUMP, THROW …) — the same word the
// round button in the corner shows (see ABILITY below). Match LENGTHS are never quoted
// in seconds here: they are tunable (TUNING.timeScale and balance passes), and
// the clock on screen already shows them. Only rule numbers that define the
// game (3 lives, 10 points, first to 3 goals, 200 m ...) are written out.

import { isAr, t } from './i18n';
import { HOWTO_AR, NAME_AR } from './i18n-ar-howto';

export type HowToType = 'SCORE' | 'SURVIVE' | 'RACE' | '2 v 2' | 'TEAM-UP' | 'ROLES';

export interface HowTo {
  /** Kind of game, shown as a chip next to the name. */
  type: HowToType;
  /** How to control it on a touch screen. */
  move: string;
  /** How to control it with a keyboard. */
  keys: string;
  /** What you are trying to do. */
  goal: string;
  /** How the winner is decided. */
  win: string;
  /** One beginner tip. */
  tip: string;
  /**
   * Short in-match rule line (HUD, under the clock). Left out for the role
   * games, where the game itself prints a line that depends on your role.
   */
  rule?: string;
}

// Shared keyboard lines, by control style.
const K_RUN = 'Arrows or WASD = run · Space = POWER';
const K_RUN_JUMP = 'Arrows or WASD = run · Space = POWER · Shift = JUMP';
const K_MOVE = 'Arrows or WASD = run';
const K_HOCKEY = '← → or A D = slide · Space = POWER SHOT';
const K_CLIMB = 'Arrows or WASD = climb and step sideways';
const K_THROW = 'Arrows or WASD = run · Space = THROW';
const K_BOAT = '← → = steer · hold ↑ or Shift = SPEED · Space = ITEM';

// Shared lines for games that follow the same rules.
const W_LIVES = 'You have 3 lives. Fall off = lose 1. Last player standing wins.';
const W_HEALTH = '0 health = out. Last player standing wins.';
const W_TOP = 'First to the top wins. If time runs out, the highest climber wins.';
const M_POWER = 'Drag anywhere to run. Tap POWER for your hero power.';
const M_CLIMB = 'Drag up to climb. Drag left and right to step out of the way.';

export const HOWTO: Record<string, HowTo> = {
  // --- Frostbite Arena -------------------------------------------------------
  'frost-1': {
    type: 'SCORE',
    move: 'Slide your finger left and right. You guard the wall at the bottom.',
    keys: K_HOCKEY,
    goal: 'Block the puck. Do not let it get past your wall.',
    win: 'Everyone starts with 10 points. A puck that gets past you costs 1. Most points wins. 0 = out.',
    tip: 'Tap POWER SHOT before the puck comes. Your next hit is super fast.',
    rule: 'Block the puck · 0 points = out',
  },
  'frost-2': {
    type: 'SURVIVE',
    move: 'Drag anywhere to run. The ice is slippery! Tap POWER for your hero power.',
    keys: K_RUN,
    goal: 'Bump the other players through the ice wall and off the rink.',
    win: W_LIVES,
    tip: 'Each piece of wall saves you once, then it breaks. The yellow ⚡ box freezes everyone else.',
    rule: 'Bump them off the ice · 3 lives',
  },
  'frost-3': {
    type: 'SCORE',
    move: 'Drag to run. Run over a snowball to pick it up. Tap THROW to throw it.',
    keys: K_THROW,
    goal: 'Hit the other players with snowballs.',
    win: 'Small snowball = 1 point. Big snowball = 2. Most points when time is up wins.',
    tip: 'Your throw aims by itself at the nearest player. Get close, then tap THROW.',
    rule: 'Hit players · most points wins',
  },
  'frost-4': {
    type: 'RACE',
    move: M_CLIMB,
    keys: K_CLIMB,
    goal: 'Climb to the white line at the top of the mountain.',
    win: W_TOP,
    tip: 'A rolling rock knocks you back down. Step sideways! The ❄ box freezes the others.',
    rule: 'First to the top wins!',
  },

  // --- Inferno Arena ---------------------------------------------------------
  'inferno-1': {
    type: 'SCORE',
    move: 'Slide your finger left and right. You guard the wall at the bottom.',
    keys: K_HOCKEY,
    goal: 'Block the fire puck. Do not let it get past your wall.',
    win: 'Everyone starts with 10 points. A puck that gets past you costs 1. Most points wins. 0 = out.',
    tip: 'More pucks join in later. Watch them all!',
    rule: 'Block the puck · 0 points = out',
  },
  'inferno-2': {
    type: 'SURVIVE',
    move: 'Drag to run. Tap JUMP to jump. Tap JUMP again in the air for a long leap.',
    keys: 'Arrows or WASD = run · Space or Shift = JUMP · press again in the air to leap',
    goal: 'Stay on the stone tiles. A tile falls 1 second after anyone steps on it.',
    win: 'Fall in the lava and you are out. Last player standing wins.',
    tip: 'Never stand still! Use the long leap to cross holes.',
    rule: 'Tiles fall! Last one standing wins',
  },
  'inferno-3': {
    type: 'SURVIVE',
    move: 'Drag to run. Run over a bomb to pick it up. Tap THROW to throw it.',
    keys: K_THROW,
    goal: 'Hit the other players with bombs. Everyone has 100 health.',
    win: W_HEALTH,
    tip: 'A bomb hurts every rival near the blast. Step off the glowing circles — fire shoots up!',
    rule: 'Grab · throw · last one standing',
  },
  'inferno-4': {
    type: 'RACE',
    move: M_CLIMB,
    keys: K_CLIMB,
    goal: 'Climb to the top of the volcano.',
    win: W_TOP,
    tip: 'The guardian at the top throws fireballs. Keep moving side to side.',
    rule: 'First to the top wins!',
  },

  // --- Dune Clash ------------------------------------------------------------
  'dune-1': {
    type: 'RACE',
    move: 'Your kart drives by itself. Drag left and right to steer. Hold SPEED to go fast.',
    keys: K_BOAT,
    goal: 'Drive around the ring as many times as you can.',
    win: 'Most laps when time is up wins.',
    tip: 'Drive through the floating pictures to get an item. Tap ITEM to use it.',
    rule: 'Hold SPEED · most laps wins',
  },
  'dune-2': {
    type: 'SURVIVE',
    move: 'You walk by yourself. Tap RUN to go faster.',
    keys: 'Space = RUN and SIT · Shift = HIT',
    goal: 'When the music stops, tap SIT fast to grab a chair.',
    win: 'There is always one chair too few. No chair = out. Last player sitting wins.',
    tip: 'Stay near an empty chair. When HIT shows, tap it to knock down a player next to you.',
    rule: 'Music stops → tap SIT!',
  },
  'dune-3': {
    type: 'ROLES',
    move: 'Drag anywhere to run. There are no buttons in this game.',
    keys: K_MOVE,
    goal: 'One player is the GUARD. The other three are RUNNERS. The game tells you which one you are.',
    win: 'Runners: do not get touched until time is up. Guard: touch all three runners.',
    tip: 'Runners: hide behind walls and grab boxes. 👟 makes you faster than the guard.',
  },
  'dune-4': {
    type: 'ROLES',
    move: 'Drag to run. Robbers: tap TORCH to turn your light on and off.',
    keys: 'Arrows or WASD = run · Space = TORCH',
    goal: 'One player is the COP. Three are ROBBERS. Robbers shine their torches on the cop.',
    win: 'Robbers win when the COP BLINDED bar is full. The cop wins if time runs out first. The robber who lit the cop the longest takes 1st place among the robbers.',
    tip: 'Robbers: shine together to fill the bar faster. Cop: touch a robber from behind to stun them.',
  },

  // --- Wildwood Arena --------------------------------------------------------
  'wild-1': {
    type: 'RACE',
    move: 'Drag left and right to steer. Hold SPEED to go fast. Tap ITEM to use a weapon.',
    keys: K_BOAT,
    goal: 'Race your boat down the river to the castle.',
    win: 'First boat through the castle gate wins.',
    tip: 'Glowing pads give you a boost. Rocks and the river bank slow you down.',
    rule: 'First boat to the castle wins',
  },
  'wild-2': {
    type: 'SURVIVE',
    move: 'Drag to run. Tap JUMP to hop over a log. Tap POWER for your hero power.',
    keys: K_RUN_JUMP,
    goal: 'Big logs roll across and push you. Do not get pushed off the edge.',
    win: W_LIVES,
    tip: 'Stay in the middle. Jump just before a log reaches you.',
    rule: 'Jump the logs · don\'t fall off',
  },
  'wild-3': {
    type: 'SURVIVE',
    move: 'Nobody runs. Tap a player — or tap PASS — to throw the watermelon.',
    keys: 'Space = PASS · or click a player',
    goal: 'Do not hold the watermelon when it explodes.',
    win: 'The player holding it at BOOM is out. Last player left wins.',
    tip: 'Watch the big number. When it turns red, pass it right away!',
    rule: 'Pass it before it goes BOOM!',
  },
  'wild-4': {
    type: '2 v 2',
    move: 'Drag up and down to slide. Tap SMASH when the ball is near you.',
    keys: '↑ ↓ or W S = slide · Space = SMASH · E = WIDEN',
    goal: 'You are BLUE, on the left. Shoot the ball into the RED goal on the right.',
    win: 'First team to 3 goals wins. If time runs out, the team with more goals wins.',
    tip: 'Tap WIDEN to make the red goal bigger for a moment. Then SMASH!',
    rule: 'BLUE team · first to 3 goals',
  },

  // --- Sky Island Arena ------------------------------------------------------
  'sky-1': {
    type: 'TEAM-UP',
    move: 'Tap LEFT and RIGHT to paddle. Both = go straight. Only LEFT = turn right. Only RIGHT = turn left.',
    keys: 'Hold ← and → (or A and D) = the LEFT and RIGHT paddles',
    goal: 'All four players ride one raft. Paddle it down the river to the flag.',
    win: 'Everyone wins if the raft reaches the flag before time runs out.',
    tip: 'Keep paddling! If the PADDLE POWER bar runs empty, the raft flips over.',
    rule: 'Paddle LEFT + RIGHT to the flag',
  },
  'sky-2': {
    type: '2 v 2',
    move: 'Drag to run. Run over a ball to pick it up. Tap THROW. Tap DODGE to dash away.',
    keys: 'Arrows or WASD = run · Space = THROW (hold = power) · E = CATCH · Shift = DODGE',
    goal: 'You are on the LEFT team. Hit the players on the right. Nobody can cross the middle line.',
    win: 'Everyone has 3 lives. Knock out both rivals to win. If time runs out, more lives wins.',
    tip: 'Tap CATCH only when it lights up: a tap too early fumbles and locks it for a moment. Hold THROW for a power throw.',
    rule: 'LEFT team · hit them out',
  },
  'sky-3': {
    type: 'SURVIVE',
    move: M_POWER,
    keys: K_RUN,
    goal: 'A strong wind pushes everyone. Do not get blown off the island.',
    win: W_LIVES,
    tip: 'Push against the wind and stay near the middle. The wind slowly turns.',
    rule: 'Fight the wind · don\'t fall off',
  },
  'sky-4': {
    type: '2 v 2',
    move: 'Tap SPEED UP again and again to pump your cart forward.',
    keys: 'Space = SPEED UP · E = USE · Q = SWITCH!',
    goal: 'You and a teammate share one cart. Race the other cart to the end of the track.',
    win: 'First cart to 100 metres wins. If time runs out, the cart in front wins.',
    tip: 'A steady beat is best — about 2 taps a second. Tap SWITCH! when it pops up.',
    rule: 'Tap SPEED UP · first to 100 m',
  },

  // --- Mech Factory ----------------------------------------------------------
  'mech-1': {
    type: 'SURVIVE',
    move: 'Drag to run. Tap JUMP to hop over a spinning bar. Tap POWER for your hero power.',
    keys: K_RUN_JUMP,
    goal: 'Push the others off the round floor. Two big spinning bars sweep you to the edge.',
    win: W_LIVES,
    tip: 'The floor keeps getting smaller. Stay near the middle.',
    rule: 'Bump them off · 3 lives',
  },
  'mech-2': {
    type: 'SURVIVE',
    move: 'Drag to run. Tap JUMP to hop over a laser. Tap POWER for your hero power.',
    keys: K_RUN_JUMP,
    goal: 'Red laser beams spin around the room. Do not touch them.',
    win: 'You have 3 lives. A laser touch = lose 1. Last player standing wins.',
    tip: 'The beams spin in opposite ways and speed up. Jump when a beam is close.',
    rule: 'Jump the lasers · 3 lives',
  },
  'mech-3': {
    type: 'SCORE',
    move: 'Drag to run. Run into a robot to smash it. Tap SMASH for a shockwave. JUMP over the lasers.',
    keys: 'Arrows or WASD = run · Space = SMASH · Shift = JUMP',
    goal: 'Smash as many robots as you can.',
    win: 'Robot = 2 points. Gold robot = 5. Most points when time is up wins.',
    tip: 'Go for gold robots first. Save SMASH for when many robots are close.',
    rule: 'Smash robots · gold = 5',
  },
  'mech-4': {
    type: 'SURVIVE',
    move: 'Drag to run against the belt. Tap JUMP to hop over a laser. Tap POWER for your hero power.',
    keys: K_RUN_JUMP,
    goal: 'The floor is a moving belt. It drags you into the red crusher walls. Run the other way!',
    win: 'You have 3 lives. Crushed = lose 1. Last player standing wins.',
    tip: 'The belt changes direction again and again. Stay in the middle.',
    rule: 'Run from the crushers · 3 lives',
  },

  // --- Pirate Cove -----------------------------------------------------------
  'pirate-1': {
    type: 'SURVIVE',
    move: 'Drag to run. Run over a cannonball to pick it up. Tap THROW to throw it.',
    keys: K_THROW,
    goal: 'Hit the other players. Everyone has 100 health.',
    win: W_HEALTH,
    tip: 'Your throw aims by itself at the nearest player, so get close first.',
    rule: 'Grab · throw · last one standing',
  },
  'pirate-2': {
    type: 'SURVIVE',
    move: 'Drag to run. Tap JUMP to hop over a hole. Tap POWER for your hero power.',
    keys: K_RUN_JUMP,
    goal: 'The deck is breaking! A plank shakes, then falls, after someone steps on it.',
    win: 'You have 3 lives. Fall in the sea = lose 1. Last player standing wins.',
    tip: 'Keep moving to planks nobody has stepped on.',
    rule: 'Floor is breaking · 3 lives',
  },
  'pirate-3': {
    type: 'SCORE',
    move: M_POWER,
    keys: K_RUN,
    goal: 'Gold coins fall from the sky. Run over them to grab them.',
    win: 'Most coins when time is up wins.',
    tip: 'Grab the purple magnet — coins fly to you.',
    rule: 'Grab the most coins',
  },
  'pirate-4': {
    type: 'RACE',
    move: 'Tap RUN again and again to run. Drag left and right to change lane.',
    keys: 'Space = RUN · ← → = change lane · E = PUNCH · Q = DASH',
    goal: 'Run 200 metres to the finish line.',
    win: 'First over the line wins the gold medal.',
    tip: 'Tap RUN in a steady beat. PUNCH knocks down a runner next to you. Save DASH for the end.',
    rule: 'Tap RUN · first to the line',
  },

  // --- Classic Arena ---------------------------------------------------------
  'classic-1': {
    type: 'SURVIVE',
    move: M_POWER,
    keys: K_RUN,
    goal: 'Bump the other players off the glowing ring.',
    win: W_LIVES,
    tip: 'There is no wall — do not run off the edge! The ring keeps getting smaller.',
    rule: 'Bump them off · 3 lives',
  },
  'classic-2': {
    type: 'SCORE',
    move: M_POWER,
    keys: K_RUN,
    goal: 'Gems fall from the sky. Run over them to grab them.',
    win: 'Most gems when time is up wins.',
    tip: 'Go where the others are not. The purple magnet pulls gems to you.',
    rule: 'Grab the most gems',
  },
  'classic-3': {
    type: 'SCORE',
    move: 'Drag to run. Tap BOMB to drop a PAINT BOMB around you.',
    keys: 'Arrows or WASD = run · Space = BOMB',
    goal: 'Every tile you walk on turns your colour. Other players can paint over it.',
    win: 'Most tiles in your colour when time is up wins.',
    tip: 'Walk over other colours to steal tiles. The paint bomb needs time to recharge.',
    rule: 'Paint the most tiles',
  },
  'classic-4': {
    type: 'SURVIVE',
    move: 'Drag to run. Run over a crate to pick it up. Tap THROW to throw it.',
    keys: K_THROW,
    goal: 'Hit the other players. Everyone has 100 health.',
    win: W_HEALTH,
    tip: 'With empty hands the button is your hero POWER instead. Grab a crate first!',
    rule: 'Grab · throw · last one standing',
  },
  'classic-5': {
    type: 'SCORE',
    move: 'Drag to run. Run into a target to smash it. Tap SMASH for a shockwave.',
    keys: 'Arrows or WASD = run · Space = SMASH',
    goal: 'Targets pop up from the floor. Smash as many as you can.',
    win: 'Target = 2 points. Gold target = 5. Most points when time is up wins.',
    tip: 'Go for the gold ones first. Save SMASH for when many targets are close.',
    rule: 'Smash targets · gold = 5',
  },
};

const FALLBACK: HowTo = {
  type: 'SCORE',
  move: 'Drag anywhere to move. Tap the round button to use your power.',
  keys: K_RUN,
  goal: 'Beat the other players.',
  win: 'Best score when time is up wins.',
  tip: 'Watch the line under the clock — it tells you what to do.',
};

// --- The round action button ---------------------------------------------------
// What the shared button in the bottom corner does in each game:
//   [word, icon]  a labelled button (the word is what the howto lines call it)
//   'none'        the game has no button at all: it is shown greyed out
//   'own'         the game draws its own buttons there (SPEED, RUN, PASS …)
export type AbilitySpec = { label: string; icon: string } | 'none' | 'own';
const A = (label: string, icon: string) => ({ label, icon });
const POWER = A('POWER', '⚡'), SHOT = A('POWER SHOT', '🏒'), THROW = A('THROW', '🎯'), JUMP = A('JUMP', '⤴'), SMASH = A('SMASH', '💥'), BOMB = A('BOMB', '🎨');
const ABILITY: Record<string, AbilitySpec> = {
  'frost-1': SHOT, 'frost-2': POWER, 'frost-3': THROW, 'frost-4': 'none',
  'inferno-1': SHOT, 'inferno-2': JUMP, 'inferno-3': THROW, 'inferno-4': 'none',
  'dune-1': 'own', 'dune-2': 'own', 'dune-3': 'none', 'dune-4': 'own',
  'wild-1': 'own', 'wild-2': POWER, 'wild-3': 'own', 'wild-4': 'own',
  'sky-1': 'own', 'sky-2': 'own', 'sky-3': POWER, 'sky-4': 'own',
  'mech-1': POWER, 'mech-2': POWER, 'mech-3': SMASH, 'mech-4': POWER,
  'pirate-1': THROW, 'pirate-2': POWER, 'pirate-3': POWER, 'pirate-4': 'own',
  'classic-1': POWER, 'classic-2': POWER, 'classic-3': BOMB, 'classic-4': THROW, 'classic-5': SMASH,
};
/** Games where jumping avoids something (logs, lasers, spinning bars, holes): they get a JUMP button. */
const JUMP_GAMES = new Set(['wild-2', 'mech-1', 'mech-2', 'mech-3', 'mech-4', 'pirate-2']);
/** With empty hands the THROW button is the hero power. */
export const POWER_SPEC = POWER;

export function abilityOf(gameId: string): AbilitySpec {
  return ABILITY[gameId] ?? POWER;
}
export function hasJump(gameId: string): boolean {
  return JUMP_GAMES.has(gameId);
}

/** The how-to text of a game in the current language. */
export function howTo(gameId: string): HowTo {
  const en = HOWTO[gameId] ?? FALLBACK;
  if (!isAr()) return en;
  const ar = HOWTO_AR[gameId] ?? HOWTO_AR.fallback;
  return { ...en, ...ar };
}

/** A game's name in the current language. */
export function gameName(gameId: string, english: string): string {
  return isAr() ? NAME_AR[gameId] ?? english : english;
}

/** True when the player is (most likely) on a touch screen. */
export function isTouchDevice(): boolean {
  return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}

/** The one control line to show mid-match (countdown ribbon). */
export function controlLine(gameId: string): string {
  const h = howTo(gameId);
  return isTouchDevice() ? h.move : h.keys;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The HOW TO PLAY card (versus screen + online intermission). `icon`/`name`
 * come from the game catalog so this file never drifts from it. Touch players
 * see the touch line first; keyboard players see the keys line first — both
 * are always printed. In Arabic the English name stays as a small second line,
 * so friends playing in different languages still recognise the game.
 */
export function howToCardHtml(gameId: string, icon: string, name: string): string {
  const h = howTo(gameId);
  const row = (cls: string, ic: string, label: string, text: string) =>
    `<div class="htRow ${cls}"><span class="htIc">${ic}</span><div><b>${t(label)}</b>${esc(text)}</div></div>`;
  const touch = row('htTouch', '👆', 'TOUCH', h.move);
  const keys = row('htKeys', '⌨️', 'KEYS', h.keys);
  const local = gameName(gameId, name);
  const title = local === name
    ? esc(name.toUpperCase())
    : `${esc(local)}<small dir="ltr">${esc(name)}</small>`;
  return (
    `<div class="htCard" data-noi18n>` +
    `<div class="htHead"><span class="htGameIc">${icon}</span><span class="htName">${title}</span><span class="htType">${t(h.type)}</span></div>` +
    (isTouchDevice() ? touch + keys : keys + touch) +
    row('htGoal', '🎯', 'GOAL', h.goal) +
    row('htWin', '🏆', 'WIN', h.win) +
    `<div class="htTip"><span class="htIc">💡</span><div>${esc(h.tip)}</div></div>` +
    `</div>`
  );
}
