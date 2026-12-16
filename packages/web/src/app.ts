import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { UsageInfo } from '@switchboard/protocol';
import { flushSync } from 'react-dom';
import { trackKeyboardInset } from './keyboardInset.ts';
import type { Api } from './api.ts';
import { chooseLayout, sameLayout, type Layout, type Segment } from './layout.ts';
import type { NavDirection } from './navAnim.ts';
import { historyMode, pageBackSteps, parseRoute, routePath, workExit, type Route } from './route.ts';
import type { AppState, Store } from './store.ts';
import type { Monitor, MonitorState } from './monitor.ts';
import type { Sync } from './sync.ts';
import { useActivePane } from './activePane.ts';
import { activeMachine, usageFor } from './usageBars.ts';

// The services every component reaches through context, and the hooks that read the store, the route and the window.

export interface Services {
  api: Api;
  store: Store;
  sync: Sync;
  router: RouteStore;
  /** The round trip, the coordinator's stats and the machines' history (plan 7, P6). */
  monitor: Monitor;
}

export const ServicesContext = createContext<Services | null>(null);

export function useServices(): Services {
  const s = useContext(ServicesContext);
  if (!s) throw new Error('no Services');
  return s;
}

/** A slice of the app state. The selector must return a value from the state (or a primitive), not a new object. */
export function useApp<T>(select: (s: AppState) => T): T {
  const { store } = useServices();
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

/** A slice of the monitor's state (the same rule as useApp). */
export function useMonitor<T>(select: (s: MonitorState) => T): T {
  const { monitor } = useServices();
  return useSyncExternalStore(monitor.subscribe, () => select(monitor.get()));
}

interface EntryState { prev?: string }

/**
 * The route, kept in the URL (history API). An old address is replaced by its new form at start. Each pushed entry
 * remembers the path before it, so Back to the tree can step back through the history instead of adding an entry.
 */
export class RouteStore {
  #route: Route;
  readonly #listeners = new Set<() => void>();
  /** Which way a change slides (navAnim.ts); App sets it for the current layout. */
  slide: (from: Route, to: Route) => NavDirection | null = () => null;
  /** The next change is not animated: a back swipe has already moved the screen. */
  #still = false;
  /** A history.back() of ours is on its way (the browser's own Back, or Safari's swipe, animates itself). */
  #ownPop = false;

  constructor(path: string) {
    this.#route = parseRoute(path);
    const canonical = routePath(this.#route);
    if (canonical !== path) history.replaceState(history.state, '', canonical);
    window.addEventListener('popstate', () => {
      const ours = this.#ownPop;
      this.#ownPop = false;
      const route = parseRoute(location.pathname);
      // The file viewer's entry has this screen's address (viewer.ts): stepping over it leaves the screen alone.
      if (routePath(route) === routePath(this.#route)) return;
      if (!ours) this.#still = true;
      this.#set(route);
    });
  }

  get = (): Route => this.#route;

  /** Moves to a route; by default switching tabs replaces the entry and anything else pushes one (historyMode). */
  go(route: Route, mode: 'push' | 'replace' = historyMode(this.#route, route)): void {
    const path = routePath(route);
    if (path === location.pathname) { this.#set(route); return; }
    if (mode === 'replace') history.replaceState(history.state, '', path);
    else history.pushState({ prev: location.pathname } satisfies EntryState, '', path);
    this.#set(route);
  }

  /**
   * Back to the threads tree (D1): a step back when the tree is the entry before this one, else a new entry. still:
   * without the slide, when a back swipe has already moved the screen.
   */
  up(o: { still?: boolean } = {}): void {
    if (o.still) this.#still = true;
    if ((history.state as EntryState | null)?.prev === '/') this.#back();
    else this.go({ name: 'threads' }, 'push');
  }

  /** Back to work from a page (route.ts workExit): the thread last shown, by a step back when it is the entry before. */
  toWork(work: Route | null): void {
    const exit = workExit((history.state as EntryState | null)?.prev, work);
    if (exit.back) this.#back();
    else this.go(exit.route, 'push');
  }

  /** A page's Back: a step back to the thread or tree it was opened from (route.ts pageBackSteps), else the tree. */
  pageBack(o: { still?: boolean } = {}): void {
    if (o.still) this.#still = true;
    if (pageBackSteps((history.state as EntryState | null)?.prev)) this.#back();
    else this.go({ name: 'threads' }, 'push');
  }

  /** Closes a sheet: a step back when it was pushed, else the route under it replaces it. */
  close(under: Route): void {
    if ((history.state as EntryState | null)?.prev !== undefined) this.#back();
    else this.go(under, 'replace');
  }

  #back(): void {
    this.#ownPop = true;
    history.back();
  }

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => { this.#listeners.delete(l); };
  };

  #set(route: Route): void {
    const still = this.#still;
    this.#still = false;
    const apply = () => {
      this.#route = route;
      for (const l of this.#listeners) l();
    };
    const dir = still ? null : this.slide(this.#route, route);
    // The slide is a view transition (Safari 18 and later): the old screen is captured, the new one drawn at once
    // (flushSync), and styles/motion.css moves the two pictures. Without it, or with reduced motion, the change is
    // instant.
    if (!dir || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) { apply(); return; }
    const root = document.documentElement;
    root.dataset.nav = dir;
    const t = document.startViewTransition(() => flushSync(apply));
    t.finished.finally(() => { if (root.dataset.nav === dir) delete root.dataset.nav; }).catch(() => {});
  }
}

export function useRoute(): Route {
  const { router } = useServices();
  return useSyncExternalStore(router.subscribe, router.get);
}

/**
 * The usage reading for where the user is: the machine of the task being worked on (in a split workspace, the visible
 * task's, even with the Router focused: usageBars.ts activeMachine), or of the thread's router; else the most recently read machine. Each machine can be on its own Claude
 * account, so the reading says which machine it is for, and a machine with no reading yet gets an empty one.
 */
export function useUsage(): UsageInfo | null {
  const route = useRoute();
  const panes = useActivePane();
  const all = useApp(s => s.usage);
  const tasks = useApp(s => s.tasks);
  const threads = useApp(s => s.threads);
  return useMemo(() => usageFor(all, activeMachine({ route, ...panes }, tasks, threads)), [route, panes, all, tasks, threads]);
}

interface ViewportWithSegments { segments?: readonly Segment[] | null }
interface PostureNavigator { devicePosture?: EventTarget & { type?: string } }

function readSegments(): Segment[] | null {
  const vp = (window as unknown as { viewport?: ViewportWithSegments }).viewport;
  const segs = vp?.segments;
  if (!segs || segs.length < 2) return null;
  return segs.map(s => ({ x: s.x, y: s.y, width: s.width, height: s.height }));
}

const currentLayout = () => chooseLayout(window.innerWidth, window.innerHeight, readSegments());

/** The layout for the window's current size (and the fold, when the browser reports it). */
export function useLayout(): Layout {
  const [layout, setLayout] = useState(currentLayout);
  useEffect(() => {
    const update = () => setLayout(prev => { const next = currentLayout(); return sameLayout(prev, next) ? prev : next; });
    window.addEventListener('resize', update);
    const posture = (navigator as unknown as PostureNavigator).devicePosture;
    posture?.addEventListener('change', update);
    return () => { window.removeEventListener('resize', update); posture?.removeEventListener('change', update); };
  }, []);
  return layout;
}

/** Keeps --kb-inset at the height the on-screen keyboard covers, so the composer stays above it (iOS). */
export function useKeyboardInset(): void {
  useEffect(() => trackKeyboardInset(), []);
}

/** The time, refreshed every interval (for "5 min ago" and reset times). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** True when a fine pointer is present (mouse or trackpad), so a hardware keyboard is likely: Enter sends. */
export function useFinePointer(): boolean {
  const query = '(any-pointer: fine)';
  return useSyncExternalStore(
    l => { const m = matchMedia(query); m.addEventListener('change', l); return () => m.removeEventListener('change', l); },
    () => matchMedia(query).matches,
  );
}
