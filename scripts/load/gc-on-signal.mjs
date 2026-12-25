// Test helper for the soak run, never used in production: lets the load test
// ask the server for a full garbage collection, so "memory after everyone
// left" is the memory still in use, not garbage waiting to be collected.
//
//   node --expose-gc --import ./scripts/load/gc-on-signal.mjs server/dist/index.js
//   kill -USR2 <pid>          (or: docker kill -s USR2 <container>)
process.on('SIGUSR2', () => {
  if (typeof globalThis.gc !== 'function') return;
  globalThis.gc();
  globalThis.gc();
});
