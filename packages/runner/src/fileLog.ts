import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { format } from 'node:util';

// The PC starts the runner hidden (conhost --headless), so its console goes nowhere. With `logFile` in the config, the
// runner's own log lines (never Claude's output) are also appended to that file. On the Mac launchd captures the
// console instead (StandardOutPath).

interface Target {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export function teeConsole(file: string, target: Target = console, now: () => Date = () => new Date()): void {
  mkdirSync(dirname(file), { recursive: true });
  for (const name of ['log', 'error'] as const) {
    const original = target[name].bind(target);
    target[name] = (...args: unknown[]) => {
      original(...args);
      try { appendFileSync(file, `${now().toISOString()} ${format(...args)}\n`); } catch { /* the console still has it */ }
    };
  }
}
