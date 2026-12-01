// Die Tests laufen in Node. Obsidian verlangt window.setTimeout statt
// setTimeout (Regel obsidianmd/prefer-window-timers, wegen Popout-Fenstern);
// in Node gibt es kein window. Hier ist window dasselbe wie globalThis.
const g = globalThis as unknown as { window?: typeof globalThis };
g.window ??= globalThis;
