// Claude Code's permission updates: the `permission_suggestions` of a can_use_tool request. Switchboard stores them as
// sent; "Always" hands back only the ones the approval card can describe (alwaysUpdates), so the user grants exactly what
// the card says. No zod here, so the web app can import this file (`@switchboard/protocol/permissions`) without the
// schemas.

/**
 * One permission update as Claude Code sent it, for example
 * `{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }`.
 */
export type PermissionUpdate = Record<string, unknown>;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The suggestions when the value is a non-empty array of objects; null for anything else. */
export function permissionSuggestions(value: unknown): PermissionUpdate[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return value.every(isObject) ? value : null;
}

/** Where an update is saved, as the card's footnote says it (`{project}` is the task's project). */
const DESTINATIONS: Record<string, string> = {
  localSettings: 'in {project}',
  projectSettings: 'in {project}’s shared settings',
  userSettings: 'in every project',
  session: 'for the rest of this task',
};

/**
 * What one update grants, for the footnote: each allow rule's content (`npm --version`), or its tool when it has none
 * (`WebSearch`), and each directory. Null unless the update is an allow addRules or an addDirectories that can be
 * described in full and saved somewhere the card can name.
 */
function grantOf(u: PermissionUpdate): string[] | null {
  if (typeof u.destination !== 'string' || !Object.hasOwn(DESTINATIONS, u.destination)) return null;
  let items: (string | null)[];
  if (u.type === 'addRules' && u.behavior === 'allow' && Array.isArray(u.rules)) {
    items = u.rules.map(r => (isObject(r) && text(r.toolName) ? text(r.ruleContent) ?? text(r.toolName) : null));
  } else if (u.type === 'addDirectories' && Array.isArray(u.directories)) {
    items = u.directories.map(text);
  } else {
    return null;
  }
  return items.length > 0 && items.every(x => x !== null) ? (items as string[]) : null;
}

/**
 * The updates "Always" sends as `updatedPermissions`: the allow addRules and the addDirectories entries, unchanged.
 * A mode change, deny rules, removeRules and replaceRules (which replaces a whole list) are never sent. Null when none
 * is left: then the card shows no Always and the coordinator refuses it.
 */
export function alwaysUpdates(suggestions: readonly PermissionUpdate[] | null | undefined): PermissionUpdate[] | null {
  const out = (suggestions ?? []).filter(u => grantOf(u) !== null);
  return out.length ? out : null;
}

/** One line of the footnote: the rules and directories, and where they are saved ("in demo"). */
export interface AlwaysGrant { rules: string[]; where: string }

/**
 * What "Always" grants, grouped by where it is saved, in first-seen order and each rule once: the card's footnote
 * ("Always = don't ask again for `npm --version` in demo").
 */
export function alwaysGrants(suggestions: readonly PermissionUpdate[] | null | undefined, project: string | null | undefined): AlwaysGrant[] {
  const out: AlwaysGrant[] = [];
  for (const u of alwaysUpdates(suggestions) ?? []) {
    const where = DESTINATIONS[u.destination as string].replace('{project}', project || 'this project');
    let group = out.find(g => g.where === where);
    if (!group) out.push(group = { rules: [], where });
    for (const r of grantOf(u)!) if (!group.rules.includes(r)) group.rules.push(r);
  }
  return out;
}
