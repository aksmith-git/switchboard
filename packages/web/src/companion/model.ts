// Is the companion cat's model in this build? The model (public/companion/cat.glb) is not part of the repo: supply
// your own rigged glTF with the clips companionState.ts plays (README, "The companion"). vite.config.ts sets
// __SB_CAT_MODEL__ from whether the file is there when the app is built; without it the cat never shows and three.js
// never loads.

declare const __SB_CAT_MODEL__: boolean | undefined;

export const HAS_CAT_MODEL: boolean = typeof __SB_CAT_MODEL__ === 'boolean' && __SB_CAT_MODEL__;
