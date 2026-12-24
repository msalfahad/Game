import type { SurfaceKind } from './surfaces';

// The full game catalog: 7 spec families x 4 games (SPEC section 5) + the
// Classic Arena bonus family (the prototype's original modes). Each family
// shares a theme (floor style, sky, trim light, ambient particles, surface)
// and a hazard ramp across its four tiers (Learn -> Adapt -> Master -> Survive).

export type FloorStyle =
  | 'ice' | 'lava' | 'desert' | 'forest' | 'sky' | 'mech' | 'pirate' | 'neon' | 'greybox';

// Generalized hazard kinds; each family flavors them (falling = icicles /
// meteors / debris / cannonballs, rollers = boulders / logs / barrels, ...).
export type HazardKind = 'wind' | 'falling' | 'rollers' | 'geysers' | 'lasers';

export type Mechanic =
  | 'goal' // puck/ball into rival walls (hockey & soccer variants)
  | 'icepush' // slippery brawl: smash rivals through breakable ice walls
  | 'climb' // vertical race up the mountain, dodging falling rocks
  | 'breaktiles' // floor breaks away, don't fall
  | 'pushout' // shrinking platform, shove rivals off
  | 'throwfight' // grab & hurl projectiles, drain HP
  | 'race' // checkpoint laps around the arena
  | 'dodge' // survive sweeping hazards, last standing
  | 'collect' // grab the most pickups
  | 'paint' // claim floor tiles
  | 'mash' // smash pop-up targets
  | 'musicalchairs' // circle the chairs; grab one when the song stops
  | 'chase' // 3 escapers flee 1 faster guard (top-down); hide behind crates
  | 'hotpotato' // pass the exploding watermelon; last one un-splatted wins
  | 'kart' // race karts round a ring track, grab item pickups, most laps wins
  | 'maze' // night maze: 3 robbers with torches vs 1 fast cop who sees in the dark
  | 'lavafloor' // stand on tiles over real lava; they fall 1s after you step on
  | 'boat' // third-person speed-boat race down a winding forest river, grab weapons
  | 'raft' // co-op: one raft, 4 paddlers, flee the river crocodiles to the finish
  | 'dodgeball' // 2v2 dodgeball across a centre line — hit rivals out, catch to fight back
  | 'coaster' // 2v2 roller-coaster pump race — both riders pump the lever to the finish
  | 'foosball' // 2v2 table-football — rail-locked players slide up/down, first to 3 goals
  | 'sprint'; // 4-player FFA 100m Olympic dash — mash RUN, punch neighbours, dash the finish

export type AmbientKind = 'snow' | 'embers' | 'sand' | 'leaves' | 'stars' | 'bubbles' | 'none';

export interface ThemeColors {
  skyTop: string;
  skyBot: string;
  fog: string;
  ground: string;
  trim: number;
  light: number;
  ambient: AmbientKind;
}

export interface FamilyDef {
  id: string;
  name: string;
  icon: string;
  style: FloorStyle;
  surface: SurfaceKind;
  theme: ThemeColors;
  blurb: string;
}

export interface GameDef {
  id: string;
  familyId: string;
  name: string;
  icon: string;
  tier: 1 | 2 | 3 | 4;
  tierName: string;
  mechanic: Mechanic;
  shape: 'square' | 'circle';
  hazards: HazardKind[];
  blurb: string;
  // Mechanic flavor knobs (projectile type, edge hazard, decay pattern, ...).
  mods?: Record<string, string | number | boolean>;
}

const TIER = ['', 'Learn', 'Adapt', 'Master', 'Survive'] as const;

export const FAMILIES: FamilyDef[] = [
  {
    id: 'frost', name: 'Frostbite Arena', icon: '❄️', style: 'ice', surface: 'ice',
    theme: { skyTop: '#5B86C4', skyBot: '#2E4E8A', fog: '#4E74B0', ground: '#3A5E96', trim: 0x9ae8ff, light: 0xeaf4ff, ambient: 'snow' },
    blurb: 'Aurora skies, sliding ice, blizzards & icicles.',
  },
  {
    id: 'inferno', name: 'Inferno Arena', icon: '🌋', style: 'lava', surface: 'metal',
    theme: { skyTop: '#7A2A1A', skyBot: '#1A0808', fog: '#4A160C', ground: '#1A0A08', trim: 0xff5e2e, light: 0xffb080, ambient: 'embers' },
    blurb: 'Lava rivers, geysers and meteor strikes.',
  },
  {
    id: 'dune', name: 'Dune Clash', icon: '🏜️', style: 'desert', surface: 'sand',
    theme: { skyTop: '#F0B060', skyBot: '#B85A2E', fog: '#D08A4A', ground: '#9A6A34', trim: 0xffd23f, light: 0xffe8c0, ambient: 'sand' },
    blurb: 'Drifting sand, sandstorms and sinkholes.',
  },
  {
    id: 'wildwood', name: 'Wildwood Arena', icon: '🌲', style: 'forest', surface: 'metal',
    theme: { skyTop: '#8AC4E8', skyBot: '#3E6438', fog: '#5A8A5A', ground: '#2E5A34', trim: 0xb6ff2e, light: 0xf0ffd0, ambient: 'leaves' },
    blurb: 'Rune groves, rolling logs and poison ponds.',
  },
  {
    id: 'sky', name: 'Sky Island Arena', icon: '☁️', style: 'sky', surface: 'metal',
    theme: { skyTop: '#9ED4FF', skyBot: '#4A78C0', fog: '#7FA8DE', ground: '#4A78C0', trim: 0xcff0ff, light: 0xffffff, ambient: 'stars' },
    blurb: 'Floating islands, wind gusts and falling debris.',
  },
  {
    id: 'mech', name: 'Mech Factory', icon: '⚙️', style: 'mech', surface: 'metal',
    theme: { skyTop: '#3A4256', skyBot: '#12161E', fog: '#2A3038', ground: '#1E2228', trim: 0x2ef2ff, light: 0xc0d0e0, ambient: 'none' },
    blurb: 'Conveyors, gears, lasers and crushers.',
  },
  {
    id: 'pirate', name: 'Pirate Cove', icon: '🏴‍☠️', style: 'pirate', surface: 'metal',
    theme: { skyTop: '#6FB6E8', skyBot: '#1E5E8E', fog: '#3A78A8', ground: '#123A5E', trim: 0xffd23f, light: 0xe8f4ff, ambient: 'bubbles' },
    blurb: 'Ship decks, cannon fire and rolling barrels.',
  },
  {
    id: 'classic', name: 'Classic Arena', icon: '🎪', style: 'neon', surface: 'metal',
    theme: { skyTop: '#2A2E58', skyBot: '#0D1026', fog: '#1A1F3D', ground: '#151A38', trim: 0x2ef2ff, light: 0xbfc8ff, ambient: 'stars' },
    blurb: 'The original neon-night party modes.',
  },
];

function g(
  id: string, familyId: string, name: string, icon: string, tier: 1 | 2 | 3 | 4,
  mechanic: Mechanic, shape: 'square' | 'circle', hazards: HazardKind[], blurb: string,
  mods?: GameDef['mods'],
): GameDef {
  return { id, familyId, name, icon, tier, tierName: TIER[tier], mechanic, shape, hazards, blurb, mods };
}

export const GAMES: GameDef[] = [
  // 1. Frostbite Arena
  g('frost-1', 'frost', 'Ice Hockey Brawl', '🏒', 1, 'goal', 'square', [], 'Guard your wall and block the puck. 0 points = out.'),
  g('frost-2', 'frost', 'Slip & Slide', '🧊', 2, 'icepush', 'circle', [], 'Slippery ice! Bump the others through the ice wall. 3 lives.'),
  g('frost-3', 'frost', 'Snowball Smash', '☃️', 3, 'throwfight', 'square', ['wind', 'falling'], 'Grab snowballs and hit the others. Big ones count double.', { proj: 'snowball' }),
  g('frost-4', 'frost', 'Avalanche Run', '🏔️', 4, 'climb', 'square', [], 'Climb the mountain. Rocks knock you back. First to the top wins.'),

  // 2. Inferno Arena
  g('inferno-1', 'inferno', 'Lava Hockey', '🔥', 1, 'goal', 'square', [], 'Hockey on hot rock. Guard your wall. 0 points = out.'),
  g('inferno-2', 'inferno', 'Floor Is Lava', '🌋', 2, 'lavafloor', 'square', [], 'Tiles fall after you step on them. Jump! Last one standing wins.'),
  g('inferno-3', 'inferno', 'Blast Zone', '💣', 3, 'throwfight', 'square', ['geysers', 'falling'], 'Grab bombs and throw them. Last one standing wins.', { proj: 'bomb' }),
  g('inferno-4', 'inferno', 'Volcano Rush', '🌋', 4, 'climb', 'square', [], 'Climb the volcano. Dodge lava rocks and fireballs. First to the top wins.', { volcano: 1 }),

  // 3. Dune Clash
  g('dune-1', 'dune', 'Race Kart', '🏎️', 1, 'kart', 'circle', [], 'Race karts around the ring. Grab items. Most laps wins.'),
  g('dune-2', 'dune', 'Musical Chairs', '🎵', 2, 'musicalchairs', 'circle', [], 'Walk around the chairs. When the music stops, grab a seat. No seat = out.'),
  g('dune-3', 'dune', 'The Great Escape', '🏃', 3, 'chase', 'square', [], '3 runners, 1 guard. Runners hide and run. The guard must touch them all.'),
  g('dune-4', 'dune', 'Night Heist', '🔦', 4, 'maze', 'square', [], 'Lights out! 3 robbers shine torches on the cop. The cop hides in the dark.'),

  // 4. Wildwood Arena
  g('wild-1', 'wildwood', 'River Rush', '🚤', 1, 'boat', 'square', [], 'Race your boat down the river. Grab weapons. First through the castle gate wins.'),
  g('wild-2', 'wildwood', 'Rolling Logs', '🪵', 2, 'dodge', 'square', [], 'Big logs roll across and push you. Jump them. Do not fall off.', { hz: 'logs' }),
  g('wild-3', 'wildwood', 'Watermelon Bomb', '🍉', 3, 'hotpotato', 'square', [], 'Pass the watermelon before it goes BOOM. Last one left wins.'),
  g('wild-4', 'wildwood', 'Foot Brawl', '⚽', 4, 'foosball', 'square', [], '2 v 2 table football. Slide, SMASH the ball, first team to 3 goals wins.'),

  // 5. Sky Island Arena
  g('sky-1', 'sky', 'Croc River Raft', '🚣', 1, 'raft', 'square', [], 'One raft, four paddlers. Paddle LEFT and RIGHT together to reach the flag in time.'),
  g('sky-2', 'sky', 'Dodge Brawl', '🏐', 2, 'dodgeball', 'square', [], '2 v 2 dodgeball. Hit the other team, CATCH their throws. 3 lives each.'),
  g('sky-3', 'sky', 'Wind Gauntlet', '💨', 3, 'dodge', 'square', ['falling'], 'A strong wind pushes you to the edge. Do not get blown off.', { hz: 'wind' }),
  g('sky-4', 'sky', 'Roller Rush Duo', '🎢', 4, 'coaster', 'square', [], '2 v 2 cart race. Tap SPEED UP to pump your cart. First to 100 m wins.'),

  // 6. Mech Factory
  g('mech-1', 'mech', 'Gear Bash', '🔩', 1, 'pushout', 'circle', [], 'Push the others off the floor. Watch out for the spinning bars.', { edge: 'gears' }),
  g('mech-2', 'mech', 'Laser Dodge', '🔴', 2, 'dodge', 'square', [], 'Laser beams spin around the room. Jump over them. 3 lives.', { hz: 'lasers' }),
  g('mech-3', 'mech', 'Robot Rumble', '🤖', 3, 'mash', 'square', ['lasers'], 'Smash the little robots for points. Gold robots score more.', { robots: true }),
  g('mech-4', 'mech', 'Conveyor Chaos', '🏭', 4, 'dodge', 'square', ['lasers'], 'A moving belt drags you into the crushers. Run the other way!', { hz: 'conveyor' }),

  // 7. Pirate Cove
  g('pirate-1', 'pirate', 'Cannon Blast', '💥', 1, 'throwfight', 'square', [], 'Grab cannonballs and throw them. Last one standing wins.', { proj: 'cannon' }),
  g('pirate-2', 'pirate', 'Sinking Ship', '🚢', 2, 'breaktiles', 'square', ['falling'], 'The deck is breaking! Find safe planks. Do not fall in the sea.', { decay: 'side' }),
  g('pirate-3', 'pirate', 'Treasure Scramble', '🪙', 3, 'collect', 'square', ['falling'], 'Gold coins fall from the sky. Grab the most.', { coin: true }),
  g('pirate-4', 'pirate', 'Olympic Sprint', '🏃', 4, 'sprint', 'square', [], '200 m race. Tap RUN fast, change lane, PUNCH and DASH. First over the line wins.'),

  // Classic Arena (the original prototype modes, kept as a bonus family)
  g('classic-1', 'classic', 'Ring Rumble', '💥', 1, 'pushout', 'circle', [], 'Bump the others off a ring that keeps getting smaller. 3 lives.'),
  g('classic-2', 'classic', 'Gem Grab', '💎', 1, 'collect', 'square', [], 'Gems fall from the sky. Grab the most before time is up.'),
  g('classic-3', 'classic', 'Paint Panic', '🎨', 1, 'paint', 'square', [], 'Walk on tiles to paint them your colour. Most tiles wins.'),
  g('classic-4', 'classic', 'Crate Brawl', '📦', 2, 'throwfight', 'square', [], 'Grab crates and throw them. Last one standing wins.', { proj: 'crate' }),
  g('classic-5', 'classic', 'Mallet Mash', '🔨', 1, 'mash', 'square', [], 'Smash the targets that pop up. Gold ones score more.'),
];

export function gameById(id: string): GameDef {
  return GAMES.find((x) => x.id === id) ?? GAMES[0];
}
export function familyById(id: string): FamilyDef {
  return FAMILIES.find((f) => f.id === id) ?? FAMILIES[0];
}
export function familyGames(familyId: string): GameDef[] {
  return GAMES.filter((x) => x.familyId === familyId);
}
