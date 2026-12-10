import { describe, expect, it } from 'vitest';
import { appearanceVars, applyAppearance, parseDensity, parseTextSize } from '../src/appearance.ts';

describe('appearance', () => {
  it('Compact and M keep the plan 6 sizes (both scales 1)', () => {
    expect(appearanceVars('compact', 'm')).toEqual({ '--sb-row-scale': '1', '--sb-text-scale': '1' });
  });

  it('Comfortable makes rows taller; S and L make text smaller and larger', () => {
    expect(Number(appearanceVars('comfortable', 'm')['--sb-row-scale'])).toBeGreaterThan(1);
    expect(Number(appearanceVars('compact', 's')['--sb-text-scale'])).toBeLessThan(1);
    expect(Number(appearanceVars('compact', 'l')['--sb-text-scale'])).toBeGreaterThan(1);
  });

  it('sets both properties on the element', () => {
    const set: Record<string, string> = {};
    applyAppearance({ style: { setProperty: (k: string, v: string | null) => { set[k] = String(v); } } }, 'comfortable', 'l');
    expect(set).toEqual(appearanceVars('comfortable', 'l'));
  });

  it('reads stored values, falling back to Compact and M', () => {
    expect(parseDensity('comfortable')).toBe('comfortable');
    expect(parseDensity('huge')).toBe('compact');
    expect(parseDensity(undefined)).toBe('compact');
    expect(parseTextSize('l')).toBe('l');
    expect(parseTextSize('s')).toBe('s');
    expect(parseTextSize(3)).toBe('m');
  });
});
