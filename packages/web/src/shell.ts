// Whether the page sits under the iOS status bar. The home-screen app has no status-bar-style meta, so iOS draws its
// own opaque bar in theme-color and the page starts below it; env(safe-area-inset-top) still reports the bar's height,
// and padding by it would leave an empty band. So the top inset applies only when the page fills the whole screen
// height. iOS reports screen.width and screen.height for portrait whatever the orientation, so a landscape window
// is compared with the short side. Tested in shell.test.ts.

export interface Viewport { screenW: number; screenH: number; innerW: number; innerH: number }

export function pageUnderStatusBar(v: Viewport): boolean {
  const long = Math.max(v.screenW, v.screenH);
  const short = Math.min(v.screenW, v.screenH);
  const fullHeight = v.innerH > v.innerW ? long : short;
  return Math.abs(fullHeight - v.innerH) <= 4;
}

/** Sets data-under-status-bar on <html>, which turns on --top-inset in app.css; kept current on resize. */
export function trackStatusBar(): void {
  const mark = () => document.documentElement.toggleAttribute('data-under-status-bar', pageUnderStatusBar({
    screenW: screen.width, screenH: screen.height, innerW: window.innerWidth, innerH: window.innerHeight,
  }));
  mark();
  window.addEventListener('resize', mark);
}
