// Cached window size for per-frame code.
//
// Reading `innerWidth` / `innerHeight` is not free on a phone: with a viewport
// meta tag the browser must bring style and layout up to date before it can
// answer, so a read in the game loop — right after the HUD changed a number —
// forces a synchronous layout every frame. The profile showed one forced layout
// per frame, about 2 ms of a 4x-throttled frame, charged to whichever line read
// the size first (the bird flocks, the hockey drag, the chase camera).
//
// The size only changes on `resize`, so it is read there and nowhere else. This
// module is imported by the camera, so its listener is registered before the
// engine's and every other resize handler already sees the new numbers.
//
// A collapsed window reports 0 x 0 (split-screen drag, a hidden iframe); sizes
// are clamped to 1 so an aspect ratio can never become NaN or Infinity.

export const view = { w: 1, h: 1, aspect: 1 };

function read() {
  view.w = Math.max(1, innerWidth || 0);
  view.h = Math.max(1, innerHeight || 0);
  view.aspect = view.w / view.h;
}
read();
addEventListener('resize', read);
// Rotation on iOS fires `orientationchange` first and `resize` a moment later.
addEventListener('orientationchange', () => { read(); setTimeout(read, 250); });
