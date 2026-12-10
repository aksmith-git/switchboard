import { LazyCompanion } from '../companion/index.tsx';

// Where the companion cat goes (WP5, plan 6 D12). Never on Compact, Medium or Short; App only renders it in
//   - the Desktop sidebar's COMPANION view: <CompanionSlot size="view" />. The cat is large here, so the view
//     stacks him above his caption and grows him with the window height (120 to 200 px), leaving the thread tree room
//     on short windows. Collapsing the view unmounts it, which stops the render loop and frees its WebGL context;
//   - the Wide task group when it is empty: <CompanionSlot size="group" /> (200 px), under the empty-state text.
// three.js and the model load the first time it renders (src/companion/), so phones never download them.

/** The sidebar view's cat: about a fifth of the window height, at least 120 px and at most 200 px. */
export const COMPANION_VIEW_SIZE = 'clamp(120px, 22vh, 200px)';
/** The cat in Wide's empty task group. */
export const COMPANION_GROUP_SIZE = 200;

export function CompanionSlot({ size }: { size: 'view' | 'group' }) {
  return (
    <div className={`companion-slot companion-${size}`} data-slot="companion">
      <LazyCompanion size={size === 'view' ? COMPANION_VIEW_SIZE : COMPANION_GROUP_SIZE} />
    </div>
  );
}
