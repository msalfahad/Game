// Hit / KO spark burst shared by the offline match and the online controllers.
//
// The burst now lives in the effects kit (src/game/fx/kit.ts) together with
// every other in-match effect, so the whole lot is one pooled Points object
// and one draw call. This file keeps the two names the rest of the game
// imports.

export { fxBurst } from './fx/kit';

/**
 * Kept for the callers that tick effects from their own loop. The kit ticks
 * itself once per rendered frame (on real time, so effects keep moving through
 * hit-stop), which makes this a no-op.
 */
export function fxTick(_dt: number) {}
