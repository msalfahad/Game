/**
 * Character voice barks — recorded audio for character reactions and callouts.
 * Plays alongside synthesized SFX. Falls back to SFX tones if audio unavailable.
 *
 * The clips are small mono MP3s (public/audio/voices/<hero>-<line>.mp3, built
 * from the studio WAVs by scripts/dev/encode-voices.sh). They are fetched on
 * demand, decoded once and played through the game's own WebAudio bus, so
 *  - they start in the same frame as the event (no <audio> element latency),
 *  - they work on iOS, where an <audio> element may only play inside a tap,
 *  - they follow the master mute, and go quiet when the tab is hidden,
 *  - the service worker can cache them (no range requests), so they work offline.
 */

import { SFX } from './audio';

const LINES = ['spawn', 'victory', 'losing', 'dodge', 'ability', 'trash'] as const;
type Line = (typeof LINES)[number];

function base(): string {
  // Respect Vite's base path (the game is served from a sub-path on Pages).
  return (import.meta as any).env?.BASE_URL ?? './';
}
const urlOf = (key: string, line: Line) => `${base()}audio/voices/${key}-${line}.mp3`;

/** Decoded clips by URL. A failed download is forgotten so it is tried again later. */
const clips = new Map<string, Promise<AudioBuffer | null>>();

function loadClip(url: string): Promise<AudioBuffer | null> {
  let p = clips.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((data) => SFX.decode(data))
      .catch(() => { clips.delete(url); return null; });
    clips.set(url, p);
  }
  return p;
}

/** Download + decode a hero's six lines ahead of time (a few kB each). */
export function preloadVoices(characterKey: string) {
  for (const line of LINES) void loadClip(urlOf(characterKey, line));
}

/** A bark that arrives this late (slow network) would comment on something long gone. */
const MAX_LATE_MS = 1200;

/**
 * Play a character voice bark. Falls back to the SFX tone if the clip is
 * missing or cannot be decoded.
 */
export async function playVoiceBark(
  url: string,
  fallbackSfx: () => void,
  volume: number = 0.8,
): Promise<void> {
  if (SFX.muted) return; // master mute silences voice too
  const asked = performance.now();
  const clip = await loadClip(url);
  if (SFX.muted) return;
  if (!clip) return fallbackSfx();
  if (performance.now() - asked > MAX_LATE_MS) return;
  if (!SFX.playBuffer(clip, volume)) fallbackSfx();
}

// A voice bark should never talk over itself. Barks for the same character are
// throttled so rapid-fire events (dashes, chained KOs) don't stack into a
// garbled mess.
let lastBarkAt = 0;
const MIN_BARK_GAP_MS = 900;

function throttled(): boolean {
  const now = performance.now();
  if (now - lastBarkAt < MIN_BARK_GAP_MS) return true;
  lastBarkAt = now;
  return false;
}

/**
 * Character-specific voice bark triggers. Six lines per hero, matching the
 * files delivered to `public/audio/voices/<key>-<line>.mp3`
 * (spawn, victory, losing, dodge, ability, trash). Missing files fall back to
 * the synth SFX tone, so partial delivery is always safe.
 */
export const characterVoice = {
  /** Spawn/ready — energetic opening shout. */
  async spawn(characterKey: string) {
    preloadVoices(characterKey); // the other five lines are ready before they are needed
    await playVoiceBark(urlOf(characterKey, 'spawn'), () => SFX.start(), 0.75);
  },

  /** Victory — celebratory gloat. */
  async victory(characterKey: string) {
    await playVoiceBark(urlOf(characterKey, 'victory'), () => SFX.win(), 0.85);
  },

  /** Losing — knocked out / lost the match. */
  async losing(characterKey: string) {
    await playVoiceBark(urlOf(characterKey, 'losing'), () => SFX.lose(), 0.8);
  },

  /** Dodge — dashed away / near miss. Throttled. */
  async dodge(characterKey: string) {
    if (throttled()) return;
    await playVoiceBark(urlOf(characterKey, 'dodge'), () => SFX.tick(), 0.7);
  },

  /** Ability — ultimate / signature move activation. Throttled. */
  async ability(characterKey: string) {
    if (throttled()) return;
    await playVoiceBark(urlOf(characterKey, 'ability'), () => SFX.zap(), 0.85);
  },

  /** Trash talk — landed a KO on a rival. Throttled. */
  async trash(characterKey: string) {
    if (throttled()) return;
    await playVoiceBark(urlOf(characterKey, 'trash'), () => SFX.power(), 0.8);
  },
};
