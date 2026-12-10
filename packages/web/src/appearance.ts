// Density and text size (plan 7 P9, Settings → Appearance): two CSS custom properties on <html> that every size in
// styles/appearance.css multiplies by, so the change is app-wide. Compact and M are the plan 6 sizes exactly (both
// scales 1). On touch, rows never drop under the 44 px target whatever the density. Pure (appearance.test.ts).

export type Density = 'compact' | 'comfortable';
export type TextSize = 's' | 'm' | 'l';

export const DENSITIES: readonly [Density, string][] = [['compact', 'Compact'], ['comfortable', 'Comfortable']];
export const TEXT_SIZES: readonly [TextSize, string][] = [['s', 'S'], ['m', 'M'], ['l', 'L']];

export const parseDensity = (raw: unknown): Density => (raw === 'comfortable' ? 'comfortable' : 'compact');
export const parseTextSize = (raw: unknown): TextSize => (raw === 's' || raw === 'l' ? raw : 'm');

const ROW_SCALE: Record<Density, number> = { compact: 1, comfortable: 1.25 };
const TEXT_SCALE: Record<TextSize, number> = { s: 0.9, m: 1, l: 1.15 };

export interface AppearanceVars { '--sb-row-scale': string; '--sb-text-scale': string }

/** The two properties for a choice. */
export function appearanceVars(density: Density, text: TextSize): AppearanceVars {
  return { '--sb-row-scale': String(ROW_SCALE[density]), '--sb-text-scale': String(TEXT_SCALE[text]) };
}

/** Sets them on the element (document.documentElement in the app). */
export function applyAppearance(el: { style: Pick<CSSStyleDeclaration, 'setProperty'> }, density: Density, text: TextSize): void {
  for (const [k, v] of Object.entries(appearanceVars(density, text))) el.style.setProperty(k, v);
}
