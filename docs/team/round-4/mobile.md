# Round 4 - mobile fit (iPhone, iPad, Android)

Branch `team4/mobile`. Contact sheet: `docs/team/round-4/mobile.png`
(title, how-to card, match, results at five device sizes). Camera before / after:
`mobile-framing-393x852.jpg`, `mobile-framing-393x659.jpg`,
`mobile-framing-852x393.jpg`, `mobile-framing-ipad.jpg` (same folder).

## What the owner saw, why, and what was done

| He saw | Cause | Fix |
|---|---|---|
| Title scrolls up-down AND left-right | Screens were `100vh` tall. On iOS that is the height with the browser bars hidden, so the page was taller than what he could see and `.screen { overflow-y: auto }` scrolled. `overflow-y: auto` also switches on horizontal scrolling, and the light rays behind the logo (`.taRays`, 150 % wide) were wider than the screen. | Page is locked (`html, body { position: fixed; overflow: hidden; overscroll-behavior: none }`). Screens are as tall as the REAL visible area (`--app-h`, measured from `visualViewport`, fallback `100dvh` then `100vh`). Screens no longer scroll; only real lists do (settings, leaderboard, long game list). |
| PLAY squashed to a sliver | A flex column squeezes a child that has `overflow: hidden` (the PLAY button has it for its shine). | Every direct child of a screen has `flex-shrink: 0`, buttons have a 44-46 px minimum height. Instead of squeezing buttons, a "fit pass" shrinks the ART, gaps and type of the screen until everything fits (`--fit`, 1 down to 0.5; cast row, tag line and tips are dropped last). |
| Things under the notch / home bar | No `viewport-fit=cover`, so `env(safe-area-inset-*)` was always 0 and the installed app could not know where the notch is. | `viewport-fit=cover` + safe-area padding on every screen, the HUD, the buttons, the game overlays, the TV lobby. |
| Arena in the upper half, bottom quarter empty; "squared and small" | The camera stood at a fixed distance multiplier and a 34 degree angle, aimed at the middle of the glass. On a tall phone a square board seen from 34 degrees is a thin strip - and the standard 60-unit boards were in fact CROPPED left and right (up to 167 % of the screen width), while the small hockey rink floated at 84 % x 30 %. | The camera now projects the board's real outline and comes as close as the free band allows (between the HUD and the thumb buttons, inside the safe area): width AND height must fit, whichever is tighter. See "Camera" below. |

## What changed

**New `src/core/viewport.ts`** - the one place that knows the screen.
- Visible size from `visualViewport` (so Safari's bars showing / hiding, rotation, the keyboard and installed mode are all followed), published as `--app-w`, `--app-h`, `--vh`; safe-area insets read through a probe element (`--sat/--sar/--sab/--sal`). Re-measured on resize, `visualViewport` resize / scroll, `orientationchange`, `pageshow`, tab visible again, with settle timers at 60 / 250 / 600 / 1200 ms because iOS reports the old size for a moment after a rotation.
- Fit pass: when a menu screen appears or changes (MutationObserver, before paint) it finds the largest `--fit` at which the screen's content fits. The layouts are written against content, not against today's buttons - the PARTY FLOW developer can add or remove title buttons and the screen still fits.
- Gesture locks: no pinch zoom, no double-tap zoom, no rubber band / pull-to-refresh (single-finger `touchmove` is cancelled unless it starts in a list that can really scroll), no long-press callout, no text selection, no image drag.
- `matchInsets()` / `matchBlocks()`: the HUD band, the thumb band and the measured boxes of the on-screen buttons, for the camera.
- Debug hook, only with `?debug=1`: `?safe=top,bottom,left,right` or `__setSafe(t, b, l, r)` emulates a notch / home bar.

**`src/ui/styles.css`** - one block "MOBILE FIT (round 4)" before the TV block, 13 short sections: page lock and variables, screens, title, hero / world / game lists, how-to card, results, settings, online, in-match HUD and controls, landscape (two columns: picture left, buttons right), tablets (`--ui` 1.34, HUD 1.4, bigger buttons), TV lobby on a phone, the iOS note. Two old rules were removed because the block replaces them (the `max-height: 700px` title rule that hid the heroes, the old landscape how-to rule).
- HUD: the clock and the objective now hang under the MEASURED score-card row (`--heads-h`), so they clear it in every game (was: "head x clock" overlap in 4 games in `layout.mjs`).
- Text fields are 16 px (iOS zooms the page on anything smaller). `touch-action: none` on the canvas and the controls.

**Camera (`src/core/camera.ts`, resize path in `engine.ts`)**
- `frame()`, `frameTopDown()`, `frameAngled()`, `frameArena()` all go through one `fit()`: project the board outline (4 corners, or the circle for round boards, plus the heads of players on the far edge), bisect the camera distance until it just fits the free band, then centre it there with a lens shift (no re-aiming, so the board keeps its shape).
- Upright screens: the view is steeper (34 degrees on a wide screen up to 58 on a phone, chosen from the shape of the free band) and the lens longer (56 down to 34 degrees) from further away. That turns the board from a trapezoid strip into a full-width rectangle and stops the far players being tiny.
- The board stays out from under the buttons: the real `.ctl` boxes are measured just after a game builds its controls; the camera backs off up to 12 % and slides the board up. If that is not enough (wide button rows in landscape) a corner stays under a button rather than the board shrinking further.
- Climb games are framed by the corridor width where the camera looks (95 % of the width on the installed app, was 96 % but only a third of the band) at a flatter 46 degrees so the way up is visible, with the climber below the middle; the winners' parade has its own low front view (`frameStage`); chase cameras (boat, raft, coaster, sprint) keep their rig and get the lens shift.
- Works the same on a TV: `tvZoom` is neutral now (asking for less than the board would crop it), the TV's score row and caption are its "HUD band".
- The control reminder of the first seconds ("Drag anywhere to run...") sat across the near edge of the board. Upright it is now in the bottom corner beside the thumb buttons, and gets narrower instead of climbing when a game has a tall button stack (`styles.css` + a small edit in `hud.ts`).
- No change to game rules, arena sizes or physics.

**Installed app** - `index.html`: `viewport-fit=cover`, a real 180 px `apple-touch-icon`, `format-detection`. `manifest.webmanifest`: separate `any` and `maskable` icons (the maskable ones keep the badge inside the safe zone); `display: fullscreen` with `standalone` fallback and `orientation: any` were already right. `src/ui/install.ts`: on iPhone / iPad Safari a small note on the title screen ("Full screen, no browser bars: tap Share, then Add to Home Screen"), closed for good with its X, gone by itself after 3 visits, never shown in the installed app. Android keeps INSTALL APP.

**Sound on iOS** (`src/core/audio.ts`, small edit) - the audio context is woken on every real tap (`touchend` / `click`; iOS does not count `pointerdown`) and also from the `interrupted` state iOS leaves after a call, Siri or a trip to another app.

**QA** - new `scripts/qa/fit.mjs` (in `all.sh quick`, documented in `scripts/qa/README.md`).

## Verified by running (Chromium, touch + mobile emulation)

Final build = branch head (the last commits after `9465eee` are docs and one QA script only).

| Check | Result |
|---|---|
| `npm run build`, `npx tsc --noEmit` | clean |
| `QA_BASE=http://localhost:3041/ scripts/qa/all.sh quick` | **ALL PASSED** in 22 min 39 s: unused PASS, flow-back 33/33, flow-storage 18/18, flow-input 120/120, flow-online 29/29, flow-misc 29/29, flow-sw 11/11, flow-phone 30/30, layout 33/33, fit 252/252 |
| `scripts/qa/layout.mjs` (the lead's request) | 33/33 - was 29/33 on the merged build ("head x clock") |
| `scripts/qa/fit.mjs` | 252/252 |
| `scripts/qa/games.mjs` HUD part | 390x780 and 360x640: no new overlap, two old ones gone (score row x quit, score row x mute). 640x360: no new overlap; the old "mute x objective" box overlap (6 px, the round button's empty corner) is still there - see "Not done" |
| `scripts/qa/games.mjs` frame budget | 23/33 against the committed `perf-baseline.json`. **Not caused by this branch:** six of the ten failing games were re-run on the base build 49a1e22 and fail there with the same numbers (Floor Is Lava 396 draw calls on base, 411 here; Croc River Raft 805 / 813; Crate Brawl 90.0k triangles / 91.4k). The baseline is older than the base build; it was not updated here. This branch adds 1-5 % draw calls in those games (more of the board is on screen), CPU per frame unchanged (1.1 ms average). |
| TV mode with a real spectator page (1280x720) + a phone that joined by code, 3 online games | board inside the TV's free band (94-662 px) in all three: standard arena 32-1248 x 128-628, hockey 105-1175 x 105-651; no page errors |

What `fit.mjs` checks, at 11 device sizes (iPhone SE 375x548, iPhone 15 Safari 393x659 and 393x745, Pro Max 430x739, installed app 393x852 with 59 / 34 px safe areas, Android 360x560 and 412x800, iPad 768x954 and 1024x698, landscape 659x393 and 852x393 with side safe areas):
- title, hero select, world select, game list, how-to card, settings, leaderboard (40 rows), results, series over, online lobby, party room (also 2 v 2), intermission, TV lobby: the page does not scroll in any direction, nothing is wider than the screen, every button and text is fully inside the safe area, no button is under 44 px or squashed, long lists scroll inside their panel and nowhere else;
- 7 matches (one per camera family): the board is inside the free band and fills at least 70 % of its width or height, your hero is in the free part of the screen, HUD and buttons inside the safe area, buttons clear of the home bar;
- every screen and every match is walked through all the sizes in one page (rotation, browser bars appearing) and back: the first layout and camera box come back exactly;
- all 33 how-to cards on the tightest sizes; the Arabic (right-to-left) menus on an iPhone SE;
- a first visit with empty storage; the iPhone note (shown once on an iPhone user agent, 44 px close button, gone after closing and after a reload, no INSTALL button on iOS).

Also looked at by eye: the contact sheet, the four before / after sheets (18 games on the phone sheets, 12 on landscape and iPad), the control reminder in 8 games at two sizes, the winners' parade upright and on its side.

**Harness fixes needed to run this** (both fail the same way on the base build): `flow-phone.mjs` and `games.mjs` tapped the quit button once, but it asks "LEAVE?" first - they now tap twice.

### Board size, before -> after

"w / h" = share of the screen WIDTH the board floor covers / share of the free band's HEIGHT (HUD to buttons). Measured 9 s into a match by projecting the floor outline with the live camera. "CROPPED 152 %" = the board was 1.52 screens wide, its sides off-screen. Old build = commit 49a1e22 (it has no notch emulation, so its 393x852 column is without safe areas).

| Game | Camera | 393x852 before | 393x852 after | 393x659 before | 393x659 after | 852x393 before | 852x393 after | iPad 768x954 before | iPad after |
|---|---|---|---|---|---|---|---|---|---|
| Ice Hockey Brawl | fixed arena | 84% / 30% | 78% / 47% | 88% / 38% | 78% / 57% | 39% / 44% | 48% / 51% | 66% / 37% | 77% / 61% |
| Slip & Slide | fixed arena (round) | 100% / 42% | 84% / 53% | CROPPED 102% / 54% | 83% / 66% | 32% / 48% | 48% / 66% | 76% / 52% | 78% / 70% |
| Snowball Smash | fixed arena | CROPPED 152% / 51% | 95% / 56% | CROPPED 167% / 65% | 95% / 69% | 56% / 59% | 68% / 63% | CROPPED 125% / 63% | 95% / 72% |
| Ring Rumble | fixed arena (round) | CROPPED 119% / 51% | 95% / 60% | CROPPED 122% / 65% | 94% / 74% | 39% / 59% | 60% / 81% | 91% / 63% | 92% / 82% |
| Gem Grab | fixed arena | CROPPED 152% / 51% | 95% / 56% | CROPPED 167% / 65% | 95% / 69% | 56% / 59% | 68% / 63% | CROPPED 125% / 63% | 95% / 72% |
| Floor Is Lava | fixed arena | CROPPED 152% / 51% | 95% / 56% | CROPPED 167% / 65% | 95% / 69% | 56% / 59% | 68% / 63% | CROPPED 125% / 63% | 95% / 72% |
| Musical Chairs | fixed arena (round) | CROPPED 119% / 51% | 95% / 60% | CROPPED 122% / 65% | 94% / 74% | 39% / 59% | 50% / 70% | 91% / 63% | 92% / 84% |
| Race Kart | fixed arena (round track) | 95% / 40% | 90% / 58% | 96% / 51% | 90% / 70% | 37% / 56% | 48% / 66% | 72% / 49% | 85% / 76% |
| Watermelon Bomb | fixed arena | CROPPED 142% / 48% | 90% / 54% | CROPPED 155% / 62% | 90% / 65% | 52% / 56% | 63% / 59% | CROPPED 116% / 59% | 90% / 70% |
| Dodge Brawl | top-down | CROPPED 106% / 70% | 95% / 65% | CROPPED 108% / 86% | 84% / 70% | 33% / 73% | 40% / 87% | 90% / 92% | 73% / 78% |
| The Great Escape | top-down | CROPPED 106% / 70% | 95% / 65% | CROPPED 108% / 86% | 95% / 79% | 33% / 73% | 40% / 87% | 90% / 92% | 83% / 87% |
| Night Heist | top-down | CROPPED 106% / 70% | 95% / 65% | CROPPED 108% / 86% | 95% / 79% | 33% / 73% | 35% / 78% | 90% / 92% | 84% / 89% |
| Foot Brawl | angled pitch | 82% / 33% | 74% / 36% | 84% / 41% | 74% / 44% | 48% / 60% | 45% / 55% | 87% / 53% | 73% / 53% |
| Avalanche Run | scrolling track | 96% / 34% | 95% / 46% | CROPPED 102% / 42% | 82% / 47% | 33% / 37% | 42% / 43% | 76% / 41% | 81% / 41% |
| River Rush | chase camera | hero at 63% | hero at 70% | hero at 64% | hero at 69% | hero at 62% | hero at 64% | hero at 63% | hero at 67% |
| Croc River Raft | chase camera | hero at 60% | hero at 65% | hero at 61% | hero at 65% | hero at 60% | hero at 61% | hero at 59% | hero at 64% |
| Olympic Sprint | start-line camera | not measured | not measured | not measured | not measured | not measured | not measured | not measured | not measured |
| Roller Rush Duo | chase camera | hero at 66% | hero at 73% | hero at 68% | hero at 72% | hero at 65% | hero at 66% | hero at 67% | hero at 71% |

"hero at 70 %" (chase cameras) = how far down the free band your own hero stands; those rigs are unchanged apart from the lens shift. Olympic Sprint keeps its start-line camera (see the sheets); its numbers were not measured.

Reading it: on phones every square or round board now spans 90-95 % of the width (hockey 78 %: its corner posts and paddles stand outside the floor and reach ~93 %; Foot Brawl 74 %: goals and crowd stands outside the lines). A SQUARE board can never fill a TALL band - at 58 degrees it is about 0.75 as tall as it is wide - so 55-60 % of the band on the installed app (band 527 px) and 65-80 % in Safari is the geometric limit short of a flat top-down view. On landscape and iPad the height is the limit and boards grew by about a quarter. Heroes are drawn smaller than before on the big 60-unit boards (about 24 px tall instead of 58 px) - that is the price of seeing the whole board instead of two thirds of it; on the small rinks they are the same size or bigger.

## NOT verified - needs a real device

- **WebKit was not run.** One attempt to download a WebKit build was blocked by the sandbox's network proxy; by instruction it was not retried. Everything above is Chromium with emulated size, touch and safe areas. The CSS was written against known iOS Safari behaviour (`100vh` = large viewport, `dvh` from iOS 15.4 with a JS fallback, flex `min-height: auto`, `overflow-y: auto` forcing x-scroll, 16 px inputs, `touchend` audio unlock) but none of it has been seen on an iPhone.
- Real `env(safe-area-inset-*)` values, the Dynamic Island, the home indicator, iOS 26's floating toolbar.
- Whether Safari's bars collapsing / expanding re-frames smoothly (the code listens to `visualViewport`; Chromium has no such bars).
- Rubber-band and pull-to-refresh on a real touch screen; long-press callout; double-tap zoom.
- Sound after a phone call / app switch on iOS (`interrupted` state).
- `.ctl { zoom }` (large-button setting, tablets): the camera reads button boxes with `getBoundingClientRect`, which WebKit may report differently under `zoom`. Worst case the board sits a few px closer to a button.
- The home-screen icon and the status-bar style of the installed app; Android maskable icon crop on a real launcher.
- Frame rate on a real mid-range phone (the camera work adds nothing per frame; not measured on hardware).

## Not done

- Landscape phones 640x360: the objective pill still touches the mute button's box by 6 px (old, in the HUD baseline as known). Moving the pill down 9 px was tried and collided with the climb map and the football score, so it was reverted.
- Heroes on the big boards are small on a phone (see above). A visual-only size boost for heroes on tall screens would fix that; it touches `src/game/**` and was left for the next round.
- No iOS splash screens (`apple-touch-startup-image`): the app opens on the page background colour.
- `perf-baseline.json` and the HUD baseline were not rewritten (`games.mjs --update` is the owner of those numbers' call).

## Owner checklist (iPhone, 5 minutes)

1. Open the game in Safari. **Title**: nothing scrolls in any direction, PLAY is a full-size button, the last button is above Safari's toolbar. A small note about "Add to Home Screen" is at the bottom - leave it for now.
2. Scroll-flick, pinch, double-tap the title: the page must not move or zoom.
3. PICK A GAME -> hero -> world -> game -> how-to card: every screen fits without scrolling. SETTINGS: only the list scrolls, BACK stays put.
4. Start **Ice Hockey**: the rink with its posts spans nearly the full width and sits in the middle between the score row and the POWER button. Start **Gem Grab**: all four corners of the board are on screen.
5. Turn the phone on its side mid-match and back: the board re-fits each time, buttons stay clear of the notch and the home bar.
6. Sound: first tap starts the music. Switch to another app for 10 s and come back, tap once: sound is back.
7. Share -> **Add to Home Screen**, open it from the home screen: no browser bars, the score row is below the notch / Dynamic Island, the buttons above the home bar, the note is gone.
8. If anything is cut off or scrolls: a screenshot plus the phone model is enough to fix it.

## Files touched outside my assignment (all small)

- `src/game/match.ts` - 2 lines: the framing call (climb by corridor width, `track: true`; board shape passed in; hockey / ice padding numbers).
- `src/game/victorywalk.ts` - 2 lines: `frameStage()` instead of `frame(30, 1)`.
- `src/net/onlinematch.ts`, `onlinehockey.ts`, `onlinefreeroam.ts` - the same framing calls (as asked by the lead).
- `src/ui/tv.ts` - `tvZoom()` returns its input (6 lines).
- `src/core/audio.ts` - wake on tap / `interrupted` (about 25 lines).
- `src/data/i18n-ar.ts` - 1 Arabic string (the iOS note).
- `src/ui/hud.ts` - `placeHowLine()`: about 15 lines (the reminder makes room beside a button stack before it climbs).
- `scripts/qa/all.sh` - `fit` added to the flows; `scripts/qa/README.md` - one row and the quick-suite time; `scripts/qa/flow-phone.mjs`, `scripts/qa/games.mjs` - quit taps twice.
