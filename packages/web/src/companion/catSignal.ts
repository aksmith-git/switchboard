import type { CatEmote } from '@switchboard/protocol';

// The router's cat_emote requests, from the live channel (sync.ts) to the cats on screen (CompanionView).
type Listener = (emote: CatEmote) => void;
const listeners = new Set<Listener>();

/** The clip each requested emote plays (names in public/companion/cat.glb). */
export const CAT_CLIPS: Record<CatEmote, string> = { grin: 'Grin', happy: 'Happy', wink: 'Wink', blep: 'Blep' };

export function signalCat(emote: CatEmote): void {
  for (const l of listeners) l(emote);
}

/** Listens for requests; returns the unsubscribe. */
export function onCat(l: Listener): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}
