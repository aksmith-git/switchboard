// How Switchboard refers to the person using it in the text it gives Claude: the router's system prompt, the MCP tool
// descriptions, approval and retry messages, and the router's error messages. coordinator.json's `owner.name` sets it
// (for example "Sam"); without one it is "the user".

export interface Owner {
  /** As written in the middle of a sentence: "Sam" or "the user". */
  name: string;
  /** At the start of a sentence: "Sam" or "The user". */
  Name: string;
}

export const DEFAULT_OWNER_NAME = 'the user';

export function makeOwner(name?: string | null): Owner {
  const n = name?.trim() || DEFAULT_OWNER_NAME;
  return { name: n, Name: n.charAt(0).toUpperCase() + n.slice(1) };
}

export const DEFAULT_OWNER: Owner = makeOwner(null);
