// Where the user is lives in the URL, never in the layout, so folding or resizing keeps it (plan 6, D2). Pure
// (route.test.ts); RouteStore in app.ts applies it to the history.
// - `/` is the threads tree.
// - `/thread/<id>/<tab>`: a thread's workspace, where tab is `router` or a task id. `/thread/<id>` is the router tab.
// - `/sessions`, `/import` (Import chats), `/usage`, `/settings`, and `/needs` (the Needs you sheet on Compact, Medium and Wide).
// - Old addresses still open: `/threads/<id>` is the router tab, and `/tasks/<id>` (what push notifications open,
//   D15) is a task route until its thread is known, then `/thread/<its thread>/<id>`. Both are replaced, not pushed.

export type Page = 'sessions' | 'import' | 'usage' | 'settings' | 'needs';

export type Route =
  | { name: 'threads' }
  | { name: 'thread'; threadId: string; tab: string }
  | { name: 'task'; taskId: string }
  | { name: Page };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const THREAD = new RegExp(`^/thread/(${UUID})(?:/(router|${UUID}))?/?$`, 'i');
const OLD_THREAD = new RegExp(`^/threads/(${UUID})/?$`, 'i');
const TASK = new RegExp(`^/tasks/(${UUID})/?$`, 'i');
const PAGES: readonly Page[] = ['sessions', 'import', 'usage', 'settings', 'needs'];

export const ROUTER_TAB = 'router';

export function parseRoute(path: string): Route {
  const thread = THREAD.exec(path);
  if (thread) return { name: 'thread', threadId: thread[1].toLowerCase(), tab: (thread[2] ?? ROUTER_TAB).toLowerCase() };
  const old = OLD_THREAD.exec(path);
  if (old) return { name: 'thread', threadId: old[1].toLowerCase(), tab: ROUTER_TAB };
  const task = TASK.exec(path);
  if (task) return { name: 'task', taskId: task[1].toLowerCase() };
  const page = path.replace(/^\/|\/$/g, '');
  return (PAGES as readonly string[]).includes(page) ? { name: page as Page } : { name: 'threads' };
}

export function routePath(route: Route): string {
  switch (route.name) {
    case 'threads': return '/';
    case 'thread': return `/thread/${route.threadId}/${route.tab}`;
    case 'task': return `/tasks/${route.taskId}`;
    default: return `/${route.name}`;
  }
}

/** A task route becomes its thread's workspace with the task's tab, once the task's thread is known. */
export function resolveRoute(route: Route, taskThreadId: string | null): Route {
  if (route.name === 'task' && taskThreadId) return { name: 'thread', threadId: taskThreadId, tab: route.taskId };
  return route;
}

/**
 * How a move adds to the history (D1): switching tabs in one thread, a task route becoming its thread's tab, and a
 * pick on the Needs you sheet replace the entry, so the iOS swipe back never walks through tabs. Anything else is a
 * new entry.
 */
export function historyMode(from: Route, to: Route): 'push' | 'replace' {
  if (from.name === 'thread' && to.name === 'thread' && from.threadId === to.threadId) return 'replace';
  if (from.name === 'task' && to.name === 'thread' && to.tab === from.taskId) return 'replace';
  // What the user picks on the Needs you sheet takes the sheet's place: Back then returns to the screen under it.
  if (from.name === 'needs') return 'replace';
  return 'push';
}

export const sameRoute = (a: Route, b: Route): boolean => routePath(a) === routePath(b);

export const isPage = (r: Route): r is { name: Page } => (PAGES as readonly string[]).includes(r.name);

/**
 * Back to work from a page (Usage, Settings, Import chats, Recent sessions): the thread route last shown, with its
 * tabs, or the tree when no thread was open. `back` when that route is the history entry before this one, so the
 * way out is a step back rather than a new entry. Home is not work: it has its own button.
 */
export function workExit(prev: string | undefined, work: Route | null): { route: Route; back: boolean } {
  const route = work?.name === 'thread' ? work : { name: 'threads' } as Route;
  return { route, back: prev !== undefined && prev === routePath(route) };
}

/** A page's Back (phone and tablet): a step back when the entry before is a thread or the tree, else the tree. */
export function pageBackSteps(prev: string | undefined): boolean {
  return prev !== undefined && (prev === '/' || THREAD.test(prev));
}
