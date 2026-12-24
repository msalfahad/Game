// Control layout check: every game, phone portrait 390x780, 8 s into the match
// (countdown over, all buttons up). In the normal, left-handed, large-button
// and left-handed + large layouts no on-screen control may overlap another
// control or the HUD (heads / clock / rule line), and none may leave the screen.
// Faster than the sweep (no fast-forward to the results screen).
//   node scripts/qa/layout.mjs [all | id,id,…]
import { launch, newPage, turbo, gotoTitle, startGame, controlLayout, layoutProblems, checker, GAMES } from './lib.mjs';
const ids = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : GAMES;
const c = checker('layout');
const browser = await launch();
for (const id of ids) {
  const { ctx, page, log } = await newPage(browser, {});
  try {
    await gotoTitle(page); await startGame(page, id); await turbo(page, 8000);
    const L = await controlLayout(page);
    const probs = await layoutProblems(page);
    c.ok(probs.length === 0 && log.pageerrors.length === 0, `${id}: ${L.items.length} controls / HUD boxes, no overlap in 4 layouts`, [...probs, ...log.pageerrors].join(' | '));
    c.note(L.items.map((i) => i.id).filter((i) => !['clock', 'objective', 'head'].includes(i)).join(' '));
  } catch (e) { c.ok(false, `${id}: harness error`, String(e).slice(0, 300)); }
  await ctx.close();
}
await browser.close();
c.done();
