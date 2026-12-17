#!/usr/bin/env node
// Node still calls its built-in SQLite experimental. Hide only that notice; show every other warning.
// This has to run before anything loads SQLite, so the rest of the program is imported afterwards.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning' || !w.message.includes('SQLite')) console.error(`${w.name}: ${w.message}`);
});
await import('./main.ts');
