import { useCallback, useSyncExternalStore } from 'react';
import { useServices } from './app.ts';
import { isExpanded, setExpanded, subscribeExpanded } from './expanded.ts';
import { parseDensity, parseTextSize } from './appearance.ts';
import {
  parseRecord, parseShowArchived, Pref, SHOW_ARCHIVED_KEY, withEntry,
} from './prefs.ts';
import { parseSafariLinks } from './links.ts';
import { parseRecents } from './projects.ts';
import { parseStatusItems } from './settingsData.ts';
import { parseSeenVersion } from './updateNotice.ts';
import { ROUTER_TAB } from './route.ts';
import { parseClosed, withClosed, withReopened, type ClosedTabs } from './tabs.ts';
import { safeStorage } from './theme.ts';
import { parseGroupBy, parseSort, type TreeFilter } from './threadOrder.ts';

// The UI state that outlives a page: kept in localStorage (prefs.ts), watched by React through the hooks below.

const storage = safeStorage();
/** Closed task tabs per thread (D4). */
export const closedTabs = new Pref<ClosedTabs>(storage, 'switchboard.closedTabs', parseClosed);
/** The task the right group last showed, per thread (D3). */
export const rightTasks = new Pref(storage, 'switchboard.rightTask', parseRecord<string>('string'));
/** Threads opened or closed in the tree by hand (D6); opening a thread does not change this. */
export const treeExpanded = new Pref(storage, 'switchboard.treeExpanded', parseRecord<boolean>('boolean'));
/** Sidebar views collapsed by hand (HANDOFF-B §5 "Sidebar views"): true is collapsed. */
export const collapsedViews = new Pref(storage, 'switchboard.views', parseRecord<boolean>('boolean'));
/** The tree's sort and grouping (plan 7, P4). Settings → Threads (WP3) shares them. */
export const threadSort = new Pref(storage, 'switchboard.threadSort', parseSort);
export const threadGroupBy = new Pref(storage, 'switchboard.threadGroupBy', parseGroupBy);
/** Tree sections (Pinned, groups, Archived) opened or closed by hand, by section key: true is open. */
export const treeSections = new Pref(storage, 'switchboard.treeSections', parseRecord<boolean>('boolean'));
/** The newest release whose update notice this device has seen in Settings (the Settings dot clears; updateNotice.ts). */
export const updateSeen = new Pref<string | null>(storage, 'switchboard.updateSeen', parseSeenVersion);
/** The breadcrumb's filter on the tree; for this page only. */
export const treeFilter = new Pref<TreeFilter | null>(null, 'switchboard.treeFilter', () => null, null);
/** The thread being renamed inline in the tree; for this page only. */
export const renamingThread = new Pref<string | null>(null, 'switchboard.renaming', () => null, null);

/**
 * Asks the shell to bring the tree on screen (after the breadcrumb sets a filter): Back to the tree on Compact, the
 * drawer on Wide, the THREADS view on Medium and Desktop. App listens.
 */
const revealListeners = new Set<() => void>();
export const revealTree = (): void => { for (const l of revealListeners) l(); };
export const onRevealTree = (l: () => void): (() => void) => {
  revealListeners.add(l);
  return () => { revealListeners.delete(l); };
};

// Plan 7 (Settings, the project picker, the status bar). The tree's sort and grouping are threadSort and threadGroupBy
// above; Settings → Threads uses the same prefs.
/** Whether the tree shows the Archived section. */
export const showArchived = new Pref(storage, SHOW_ARCHIVED_KEY, parseShowArchived);
/** Settings → Appearance (appearance.ts). */
export const densityPref = new Pref(storage, 'switchboard.density', parseDensity);
export const textSizePref = new Pref(storage, 'switchboard.textSize', parseTextSize);
/** Settings → Appearance → "Open links in Safari" (links.ts): the iOS home-screen app hands links to Safari. */
export const safariLinks = new Pref(storage, 'switchboard.safariLinks', parseSafariLinks);
/** Settings → Status bar: which items show (settingsData.ts StatusItems). */
export const statusItems = new Pref(storage, 'switchboard.statusItems', parseStatusItems);
/** The project picker's recently used projects per machine (projects.ts). */
export const recentProjects = new Pref(storage, 'switchboard.recentProjects', parseRecents);

export function usePref<T>(pref: Pref<T>): T {
  return useSyncExternalStore(pref.subscribe, pref.get);
}

/** A tool row or card's expanded state, kept per tab and item (D5). */
export function useExpanded(key: string, fallback = false): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(subscribeExpanded, () => isExpanded(key, fallback));
  return [open, useCallback((v: boolean) => setExpanded(key, v), [key])];
}

export const reopenTab = (threadId: string, taskId: string): void => closedTabs.set(c => withReopened(c, threadId, taskId));
export const closeTab = (threadId: string, taskId: string): void => {
  closedTabs.set(c => withClosed(c, threadId, taskId));
  rightTasks.set(r => (r[threadId] === taskId ? withEntry(r, threadId, undefined) : r));
};

/**
 * Opens a task's tab from the tree, Needs you or the router's task list: brings a closed tab back (D4) and goes to its
 * thread with that tab active. Same thread: the entry is replaced; another thread: a new one.
 */
export function useOpenTask(): (threadId: string, taskId: string) => void {
  const { router } = useServices();
  return useCallback((threadId: string, taskId: string) => {
    reopenTab(threadId, taskId);
    router.go({ name: 'thread', threadId, tab: taskId });
  }, [router]);
}

export function useOpenThread(): (threadId: string) => void {
  const { router } = useServices();
  return useCallback((threadId: string) => router.go({ name: 'thread', threadId, tab: ROUTER_TAB }), [router]);
}
/** The Import screen's last machine and project ({ machine, project }; ImportPage.tsx). */
export const importFrom = new Pref(storage, 'switchboard.importFrom', parseRecord<string>('string'));
