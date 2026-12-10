import { resolve } from 'node:path';
import type { ClaudeInstall } from '../src/claudeLocator.ts';

export const FAKE_CLAUDE = resolve(import.meta.dirname, '../../../testing/fake-claude.cjs');

/** A locator that "finds" the fake claude: node + the script in session mode. */
export function fakeLocator(): { get(): Promise<ClaudeInstall | null> } {
  return { get: async () => ({ path: process.execPath, version: '9.9.9', prefixArgs: [FAKE_CLAUDE, 'session'] }) };
}

export function userLine(text: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: '' });
}

export async function waitUntil(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out');
    await new Promise(r => setTimeout(r, 20));
  }
}
