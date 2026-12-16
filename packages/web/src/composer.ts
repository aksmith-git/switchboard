import type { GptStatus, MachineStatus } from '@switchboard/protocol';

// The composer's chips edit the message's prefix, the same `@pc` / `@pc!` / `@pc/<project>` the coordinator parses
// (packages/coordinator/src/router/prefix.ts), so typing the prefix and tapping a chip (or picking a project) are the
// same thing. Pure (composer.test.ts).

export interface Prefix { machine: string | null; bypass: boolean; project: string | null }

const NO_PREFIX: Prefix = { machine: null, bypass: false, project: null };
const PREFIX = /^@([a-z0-9-]{1,32})(!?)(?:\/([a-z0-9][a-z0-9-]{0,63}))?(?=\s|$)\s*/i;

export function splitPrefix(text: string, machines: readonly string[]): { prefix: Prefix; body: string } {
  const m = PREFIX.exec(text);
  if (!m || !machines.includes(m[1].toLowerCase())) return { prefix: NO_PREFIX, body: text };
  return { prefix: { machine: m[1].toLowerCase(), bypass: m[2] === '!', project: m[3]?.toLowerCase() ?? null }, body: text.slice(m[0].length) };
}

export function joinPrefix(prefix: Partial<Prefix> & { machine: string | null }, body: string): string {
  if (!prefix.machine) return body;
  return `@${prefix.machine}${prefix.bypass ? '!' : ''}${prefix.project ? `/${prefix.project}` : ''} ${body}`;
}

/** The machine chip: picks that machine, or clears the prefix if it was already picked. */
export function toggleMachine(text: string, machines: readonly string[], machine: string): string {
  const { prefix, body } = splitPrefix(text, machines);
  return joinPrefix(prefix.machine === machine ? NO_PREFIX : { machine, bypass: prefix.bypass, project: null }, body);
}

/**
 * The project picker's choice: a machine and a project (`@pc/<project>`), the machine with the router choosing the
 * project (`@pc`, project null), or no machine at all (machine null: the router decides everything). Bypass stays.
 */
export function withTarget(text: string, machines: readonly string[], machine: string | null, project: string | null): string {
  const { prefix, body } = splitPrefix(text, machines);
  return joinPrefix(machine ? { machine, bypass: prefix.bypass, project } : NO_PREFIX, body);
}

/**
 * What the router composer sends: a project picked in the prefix goes in the body's `project`, and the text keeps
 * `@pc` / `@pc!` (POST /api/threads/:id/messages accepts both forms; the body is the explicit one).
 */
export function messageFor(text: string, machines: readonly string[]): { text: string; project?: string } {
  const { prefix, body } = splitPrefix(text, machines);
  if (!prefix.machine || !prefix.project) return { text };
  return { text: joinPrefix({ ...prefix, project: null }, body).trim(), project: prefix.project };
}

/**
 * Typing `@pc/` offers the picker's list inline: the machine and the letters typed after the slash, while the text is
 * only that prefix (no space yet). null otherwise.
 */
export function inlineProjectQuery(text: string, machines: readonly string[]): { machine: string; query: string } | null {
  const m = /^@([a-z0-9-]{1,32})!?\/([a-z0-9-]*)$/i.exec(text);
  if (!m || !machines.includes(m[1].toLowerCase())) return null;
  return { machine: m[1].toLowerCase(), query: m[2].toLowerCase() };
}

/** The `!` chip: Bypass applies only to a message with a machine prefix, so it does nothing without one. */
export function toggleBypass(text: string, machines: readonly string[]): string {
  const { prefix, body } = splitPrefix(text, machines);
  return prefix.machine ? joinPrefix({ ...prefix, bypass: !prefix.bypass }, body) : text;
}

/**
 * The letters typed after `@pc/` are a partial project name; picking one from the inline list keeps the bang and puts a
 * space after the name, ready for the message.
 */
export function completeProject(text: string, machines: readonly string[], project: string): string {
  const q = inlineProjectQuery(text, machines);
  if (!q) return text;
  return `@${q.machine}${text.includes('!') ? '!' : ''}/${project} `;
}

/** "a", "a or b", "a, b or c": the items with their separators between them, for text and for JSX alike. */
export function orList<T>(items: readonly T[]): (T | string)[] {
  return items.flatMap((x, i) => (i === 0 ? [x] : [i === items.length - 1 ? ' or ' : ', ', x]));
}

/**
 * The router composer's placeholder, from the same ordered machine list as the chips and the status bar, so the three
 * always agree: "Ask the router, or start with @mac or @pc".
 */
export function routerPlaceholder(machines: readonly string[]): string {
  if (machines.length === 0) return 'Ask the router';
  return `Ask the router, or start with ${orList(machines.map(m => `@${m}`)).join('')}`;
}

export interface KeyInfo { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; isComposing: boolean }

/**
 * Enter sends when there is a hardware keyboard (enterSends: a fine pointer is present), and Shift+Enter makes a new
 * line. On a touch screen alone Enter makes a new line and the Send button sends. Ctrl/Cmd+Enter always sends.
 */
export function sendsOnKey(e: KeyInfo, enterSends: boolean): boolean {
  if (e.key !== 'Enter' || e.isComposing) return false;
  if (e.ctrlKey || e.metaKey) return true;
  return enterSends && !e.shiftKey;
}

/** The AI a task started from the router composer runs on: Claude (the default) or GPT through the Codex CLI. */
export type AiChoice = 'claude' | 'codex';

/**
 * Whether GPT can be picked for a machine (MachineStatus.gpt, from its runner's Codex check), and what to tell the
 * user when not (or a warning when it can). A coordinator too old to say offers no GPT.
 */
export function gptFor(status: Pick<MachineStatus, 'name' | 'gpt'> | undefined): GptStatus {
  if (!status) return { ready: false, problem: 'Pick a machine first.' };
  return status.gpt ?? { ready: false, problem: 'The hub runs an older Switchboard that cannot start GPT tasks: update it first.' };
}
