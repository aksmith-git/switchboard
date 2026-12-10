/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
import manifestText from '../public/manifest.webmanifest?raw';
import { readFileSync } from 'node:fs';
import { pageUnderStatusBar } from '../src/shell.ts';
import { THEME_COLOR } from '../src/theme.ts';

// vitest does not hand CSS to ?raw imports, so the tokens are read from disk.
const tokens = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

describe('pageUnderStatusBar', () => {
  it('is false for the home-screen app on an iPhone: the page starts below the status bar', () => {
    // iPhone 13 mini: screen 375 x 812, the status bar takes 50 px off the top.
    expect(pageUnderStatusBar({ screenW: 375, screenH: 812, innerW: 375, innerH: 762 })).toBe(false);
  });

  it('is true when the page fills the whole screen height, so it sits under the status bar', () => {
    expect(pageUnderStatusBar({ screenW: 375, screenH: 812, innerW: 375, innerH: 812 })).toBe(true);
  });

  it('is false in Safari with its toolbars', () => {
    expect(pageUnderStatusBar({ screenW: 375, screenH: 812, innerW: 375, innerH: 635 })).toBe(false);
  });

  it('compares a landscape window with the short side, because iOS does not rotate screen.width and height', () => {
    expect(pageUnderStatusBar({ screenW: 375, screenH: 812, innerW: 812, innerH: 375 })).toBe(true);
    expect(pageUnderStatusBar({ screenW: 375, screenH: 812, innerW: 812, innerH: 340 })).toBe(false);
  });

  it('is false on a desktop browser window', () => {
    expect(pageUnderStatusBar({ screenW: 2560, screenH: 1440, innerW: 1400, innerH: 1200 })).toBe(false);
  });
});

describe('the home-screen shell', () => {
  it('has no status-bar-style meta: with one, iOS 26 puts the page under a blurred bar', () => {
    expect(indexHtml).not.toContain('apple-mobile-web-app-status-bar-style');
  });

  it('covers the whole screen and stays standalone (iOS does not support fullscreen)', () => {
    expect(indexHtml).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover/);
    expect(JSON.parse(manifestText).display).toBe('standalone');
  });

  it('uses the light background token as theme-color in the page and the manifest', () => {
    const bg = /:root \{[^}]*--sb-bg:\s*(#[0-9A-Fa-f]{6})/.exec(tokens)?.[1];
    expect(bg).toBeTruthy();
    expect(indexHtml).toContain(`<meta name="theme-color" content="${bg}" />`);
    const manifest = JSON.parse(manifestText);
    expect([manifest.theme_color, manifest.background_color]).toEqual([bg, bg]);
  });

  it('sets theme-color to --sb-bg of each theme, so the top edge matches the top bars', () => {
    const light = /:root \{[^}]*--sb-bg:\s*(#[0-9a-f]{6})/.exec(tokens)?.[1];
    const dark = /\[data-theme="dark"\] \{[^}]*--sb-bg:\s*(#[0-9a-f]{6})/.exec(tokens)?.[1];
    expect(THEME_COLOR).toEqual({ light, dark });
  });

  it('follows the device in dark mode before the script runs, unless Light is chosen', () => {
    expect(tokens).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\) \{[^}]*--sb-bg: #1f1f1f/);
  });

  it('shows errors on the page when the app fails before it draws anything', () => {
    expect(indexHtml).toContain("box.id = 'boot-error'");
    expect(indexHtml).toContain("addEventListener('unhandledrejection'");
  });
});
