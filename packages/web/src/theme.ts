// Light or dark: "system" follows the device (and changes with it); the choice is remembered in this browser. Copied
// from an earlier project, with this app's storage key. resolveTheme and readThemeChoice are tested.

export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'switchboard.theme';

/** --sb-bg of each theme (styles/tokens.css): every top bar is drawn in it, so the colour at the top edge matches. */
export const THEME_COLOR = { light: '#ffffff', dark: '#1f1f1f' } as const;

export const resolveTheme = (choice: ThemeChoice, systemDark: boolean): 'light' | 'dark' =>
  choice === 'system' ? (systemDark ? 'dark' : 'light') : choice;

export function readThemeChoice(storage: Pick<Storage, 'getItem'> | null): ThemeChoice {
  try {
    const value = storage?.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

export function saveThemeChoice(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, choice: ThemeChoice): void {
  try {
    if (choice === 'system') storage?.removeItem(KEY);
    else storage?.setItem(KEY, choice);
  } catch {
    // Private window or blocked storage: the choice lasts until the page reloads.
  }
}

let stopFollowing: (() => void) | null = null;

/** Puts data-theme on <html> and the matching theme-color, and for "system" keeps following the device. */
export function applyTheme(choice: ThemeChoice): void {
  stopFollowing?.();
  stopFollowing = null;
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const set = () => {
    const theme = resolveTheme(choice, !!media?.matches);
    document.documentElement.dataset.theme = theme;
    // The page background shows in Safari's side column on the closed Duo, so theme-color matches the shell.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? THEME_COLOR.dark : THEME_COLOR.light);
  };
  set();
  if (choice === 'system' && media) {
    media.addEventListener('change', set);
    stopFollowing = () => media.removeEventListener('change', set);
  }
}

const themeListeners = new Set<() => void>();

/** Saves, applies and announces a choice, so Settings' picker and the palette's Toggle theme stay in step. */
export function setThemeChoice(choice: ThemeChoice): void {
  saveThemeChoice(safeStorage(), choice);
  applyTheme(choice);
  for (const l of themeListeners) l();
}

/** For useSyncExternalStore: the stored choice, and a listener for setThemeChoice. */
export const themeChoiceNow = (): ThemeChoice => readThemeChoice(safeStorage());
export const subscribeTheme = (l: () => void): (() => void) => {
  themeListeners.add(l);
  return () => { themeListeners.delete(l); };
};

/** Toggle theme: from the theme on screen to the other one. */
export const toggledTheme = (shown: string | undefined): ThemeChoice => (shown === 'dark' ? 'light' : 'dark');

export function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
