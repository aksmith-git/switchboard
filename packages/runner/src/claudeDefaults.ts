import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClaudeDefaults } from '@switchboard/protocol';

/**
 * The model and effort Claude Code itself would use on this machine when a task passes none: `model` and `effortLevel`
 * in its user settings file (an account's own default applies when neither is set, and is not knowable from here).
 * Only those two values leave this function; the rest of the file is never read out. Null when there is no readable file.
 */
export function readClaudeDefaults(configDir: string): ClaudeDefaults | null {
  try {
    const s = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.length <= 80 ? v : null);
    return { model: str(s.model), effort: str(s.effortLevel) };
  } catch { return null; }
}
