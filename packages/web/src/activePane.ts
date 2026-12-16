import { useSyncExternalStore } from 'react';
import type { FocusedPane } from './usageBars.ts';

// Where the user works in a split workspace: the pane last focused or pressed (the Router or the task group; back to
// work from a page restores it, App.tsx) and the task the task group shows (App publishes it), which the Usage view
// follows (usageBars.ts activeMachine). A route change clears the pane: the newly opened tab then says where the user is.

export interface PaneState { split: boolean; groupTask: string | null; focused: FocusedPane }

let state: PaneState = { split: false, groupTask: null, focused: null };
const listeners = new Set<() => void>();

function set(patch: Partial<PaneState>): void {
  const next = { ...state, ...patch };
  if (next.split === state.split && next.groupTask === state.groupTask && next.focused === state.focused) return;
  state = next;
  for (const l of listeners) l();
}

/** App: the workspace's split and the task group's task. */
export const setWorkspacePanes = (split: boolean, groupTask: string | null): void => set({ split, groupTask: split ? groupTask : null });

/** App, on a route change: forget the last pane. */
export const clearFocusedPane = (): void => set({ focused: null });

/** The pane an element is in, or null outside the Router and task panes. */
export function paneOf(el: Element | null): FocusedPane {
  const pane = el?.closest('section.pane-router, section.pane-task');
  if (!pane) return null;
  return pane.classList.contains('pane-router') ? 'router' : 'task';
}

/** Follows focus and presses into the Router and task panes. */
export function installPaneFocus(root: Document = document): () => void {
  const on = (e: Event) => {
    const pane = paneOf(e.target instanceof Element ? e.target : null);
    if (pane) set({ focused: pane });
  };
  root.addEventListener('focusin', on, true);
  root.addEventListener('pointerdown', on, true);
  return () => {
    root.removeEventListener('focusin', on, true);
    root.removeEventListener('pointerdown', on, true);
  };
}

export function useActivePane(): PaneState {
  return useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}

/** App, back to work from a page: the pane the user was in before (the route change cleared it). */
export const restoreFocusedPane = (pane: FocusedPane): void => set({ focused: pane });
