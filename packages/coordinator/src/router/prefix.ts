import { ProjectName } from '@switchboard/protocol';
import { ApiError } from '../errors.ts';

export type ParsedMessage =
  | { target: 'router'; text: string }
  | { target: 'machine'; machine: string; bypass: boolean; project: string | null; text: string };

const PREFIX = /^@([a-z0-9-]{1,32})(!?)(?:\/(\S*))?(?=\s|$)\s*([\s\S]*)$/i;

/**
 * `@pc …` / `@mac …` go straight to that machine; `@pc! …` also asks for Bypass mode (the client confirms first).
 * `@pc/<project> …` (and `@pc!/<project> …`) also names the project. Anything else, including `@someone` that is not a
 * configured machine, goes to the router unchanged. hasFiles: the message has attachments, so `@pc` alone is a message.
 */
export function parseMessage(text: string, machines: string[], hasFiles = false): ParsedMessage {
  const trimmed = text.trim();
  const m = PREFIX.exec(trimmed);
  const machine = m?.[1].toLowerCase();
  if (!m || !machine || !machines.includes(machine)) return { target: 'router', text: trimmed };
  let project: string | null = null;
  if (m[3] !== undefined) {
    project = m[3].toLowerCase();
    if (!ProjectName.safeParse(project).success) {
      throw new ApiError(400, 'unknown_project', `"${m[3]}" is not a project name; write @${machine}/<project> with the name the picker shows`);
    }
  }
  const rest = m[4].trim();
  if (!rest && !hasFiles) throw new ApiError(400, 'bad_request', `write a message after @${machine}${project ? `/${project}` : ''}`);
  return { target: 'machine', machine, bypass: m[2] === '!', project, text: rest };
}
