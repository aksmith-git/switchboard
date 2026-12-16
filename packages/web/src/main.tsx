import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/content.css';
import './styles/conversation.css';
import './styles/pages.css';
import './styles/dashboard.css';
import './styles/controls.css';
import './styles/appearance.css';
import './styles/motion.css';
import { App } from './App.tsx';
import { createApi } from './api.ts';
import { droppedPreviews } from './attachments.ts';
import { RouteStore, ServicesContext, type Services } from './app.ts';
import { LiveConnection, liveUrl } from './live.ts';
import { Monitor } from './monitor.ts';
import { deviceKind, IN_FRONT_EVERY_MS, PresenceReporter, TOUCH_ONLY_QUERY } from './presence.ts';
import { onPushEndpoint, pushEndpoint } from './push.ts';
import { initialState, Store } from './store.ts';
import { trackStatusBar } from './shell.ts';
import { flushDecisions, markSynced, watchDecisions } from './decisions.ts';
import { markUpdated } from './update.ts';
import { Sync } from './sync.ts';
import { withWaitingReopened } from './tabs.ts';
import { closedTabs, densityPref, safariLinks, textSizePref } from './ui.ts';
import { installExternalLinks, iosMajor, isStandalone, isWindowsInstalledApp } from './links.ts';
import { headItem, viewer } from './viewer.ts';
import { applyAppearance } from './appearance.ts';
import { applyTheme, readThemeChoice, safeStorage } from './theme.ts';
import { installPaneFocus } from './activePane.ts';
import { installSpinSync } from './spinSync.ts';
import { isCatTestPath } from './companion/catTest.ts';

const DRAFTS = 'switchboard.drafts';

function readDrafts(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(safeStorage()?.getItem(DRAFTS) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const api = createApi();
const store = new Store(initialState(readDrafts()));
const sync = new Sync({ api, store });
// /cat-test is the cat test page (companion/CatTest.tsx), shown instead of the app; the router leaves its address alone.
const catTest = isCatTestPath(location.pathname);
const CatTest = lazy(() => import('./companion/CatTest.tsx'));
const router = new RouteStore(catTest ? '/' : location.pathname);
const monitor = new Monitor({ api });
const services: Services = { api, store, sync, router, monitor };

// The status bar's live numbers (plan 7, P6): each machine reading goes into its sparkline history, and each task
// that starts running gets its start time for Home.
let lastMachines = store.get().machines;
let lastSeenTasks = store.get().tasks;
store.subscribe(() => {
  const { machines, tasks } = store.get();
  if (machines !== lastMachines) { lastMachines = machines; monitor.onMachines(machines); }
  if (tasks !== lastSeenTasks) { lastSeenTasks = tasks; monitor.onTasks(Object.values(tasks)); }
});
monitor.start();

// Drafts survive a reload (and the home-screen app being killed in the background).
let lastDrafts = store.get().drafts;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
store.subscribe(() => {
  const drafts = store.get().drafts;
  if (drafts === lastDrafts) return;
  lastDrafts = drafts;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { safeStorage()?.setItem(DRAFTS, JSON.stringify(lastDrafts)); } catch { /* storage full or blocked */ } }, 300);
});

// An attachment chip's thumbnail is an object URL: freed once the chip is gone (removed, sent, or its thread deleted).
let lastChips = store.get().chips;
store.subscribe(() => {
  const chips = store.get().chips;
  if (chips === lastChips) return;
  for (const url of droppedPreviews(lastChips, chips)) URL.revokeObjectURL(url);
  lastChips = chips;
});

// A closed tab whose task needs the user opens again for good, in any thread (D4), so it stays after they answer: when
// the tasks change, and when a tab is closed (a tab closed while its task waits stays open).
let lastTasks = store.get().tasks;
const reopenWaiting = () => closedTabs.set(c => withWaitingReopened(c, Object.values(store.get().tasks)));
store.subscribe(() => {
  const tasks = store.get().tasks;
  if (tasks === lastTasks) return;
  lastTasks = tasks;
  reopenWaiting();
});
closedTabs.subscribe(reopenWaiting);

const live = new LiveConnection({
  url: liveUrl(location),
  onMessage: m => {
    sync.onLive(m);
    monitor.onLive(m);
    // In step with the coordinator (D11): the offline banner names this time. Decisions made offline go out now.
    markSynced(m.kind === 'hello');
    if (m.kind === 'hello') {
      flushDecisions(api, store).catch(() => {});
      presence.connected();
    }
  },
  onStatus: s => {
    const was = store.get().conn;
    store.set(st => ({ ...st, conn: s }));
    if (s === 'reconnecting') {
      if (was === 'online') markSynced(true);
      void sync.onDisconnected();
    }
  },
});
// Presence (presence.ts): while Switchboard is in use on any device, the coordinator sends no pushes.
const presence = new PresenceReporter({
  device: deviceKind(matchMedia(TOUCH_ONLY_QUERY).matches, Math.min(screen.width, screen.height)),
  send: p => live.send(p),
});
for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'] as const) {
  window.addEventListener(event, () => presence.used(), { capture: true, passive: true });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') presence.used(); else presence.hidden(); });
window.addEventListener('pagehide', () => presence.hidden());
// A phone or tablet with the app in front is in use even untouched (a desktop ignores this).
const inFront = () => { if (document.visibilityState === 'visible') presence.inFront(); };
inFront();
setInterval(inFront, IN_FRONT_EVERY_MS);
onPushEndpoint(e => presence.setEndpoint(e));
pushEndpoint().then(e => presence.setEndpoint(e)).catch(() => {});
live.start();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') live.wake(); });
window.addEventListener('online', () => live.wake());
// Queued decisions also go out when the network comes back, and on their retry timer while online (decisions.ts).
watchDecisions(api, store);

applyTheme(readThemeChoice(safeStorage()));
// Density and text size (Settings → Appearance), here and in every other tab that changes them.
const appearance = () => applyAppearance(document.documentElement, densityPref.get(), textSizePref.get());
appearance();
densityPref.subscribe(appearance);
textSizePref.subscribe(appearance);
trackStatusBar();
// Every spinner turns in step (spinSync.ts).
installSpinSync();
// The Usage view follows the pane being worked in (activePane.ts).
installPaneFocus();
// Links in chat open outside the app, in Safari from the iOS home-screen app (links.ts).
const ios = iosMajor(navigator.userAgent, navigator.maxTouchPoints);
// The app installed on a Windows PC: its links open in the PC's default browser, through the runner there.
const hostOpen = isWindowsInstalledApp();
// A link to an uploaded file opens the file viewer (viewer.ts), which Back closes; moving to another screen closes it too.
installExternalLinks(
  () => ({ origin: location.origin, standalone: isStandalone(), ios, safari: safariLinks.get(), hostOpen }),
  id => { void headItem(id, fetch).then(item => viewer.open([item])); },
);
window.addEventListener('popstate', () => viewer.popped());
let shownPath = location.pathname;
router.subscribe(() => {
  if (location.pathname === shownPath) return;
  shownPath = location.pathname;
  viewer.dismiss();
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // The page opens from the worker's cache, so a deploy arrives as a new worker. It is checked for whenever the app
  // comes back to the foreground, and once it has taken over, the next return to the foreground reloads into it
  // (drafts are saved), never in the middle of use. The first worker taking over a fresh page is not an update.
  const sw = navigator.serviceWorker;
  const hadWorker = !!sw.controller;
  let updated = false;
  sw.addEventListener('controllerchange', () => { if (hadWorker) { updated = true; markUpdated(); } });
  sw.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (updated) location.reload();
      else reg.update().catch(() => {});
    });
  }).catch(() => {});
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ServicesContext value={services}>
      {catTest ? <Suspense fallback={null}><CatTest /></Suspense> : <App />}
    </ServicesContext>
  </StrictMode>,
);
