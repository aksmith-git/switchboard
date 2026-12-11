import type { ReactNode } from 'react';

// Thin monochrome line icons on a 16-unit grid, drawn with the current text colour, in the Codicon style of the
// Claude Code extension (HANDOFF-B §1). The paths are the Workbench design's own.
// The stroke is 1.25 units, about 1.5 px at the 18-22 px the rail and the top bars use.

const ICONS = {
  back: <path d="M10 3.5 5.5 8l4.5 4.5" />,
  chevron: <path d="M6 3.5 10.5 8 6 12.5" />,
  chevronDown: <path d="M3.5 6 8 10.5 12.5 6" />,
  /** The drag handle of a row you can reorder. */
  grip: <path d="M5.5 4h.2M10.5 4h.2M5.5 8h.2M10.5 8h.2M5.5 12h.2M10.5 12h.2" strokeWidth={2.2} />,
  menu: <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />,
  more: <path d="M3.5 8h.2M8 8h.2M12.5 8h.2" strokeWidth={2.2} />,
  plus: <path d="M8 3v10M3 8h10" />,
  search: <><circle cx="7" cy="7" r="4.2" /><path d="m10.2 10.2 3.3 3.3" /></>,
  collapseAll: <path d="M3 3.5h10M3 8h10M3 12.5h10" />,
  x: <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />,
  close: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
  check: <path d="M3.2 8.6 6.4 11.6 12.8 4.6" />,
  /** Threads (the Explorer's files icon). */
  threads: <><path d="M5.5 2.5h4.5l2.5 2.5v7H5.5z" /><path d="M3.5 5v9h6.5" /></>,
  history: <><path d="M2.8 8A5.2 5.2 0 1 0 4.3 4.3" /><path d="M2.6 2.6v2.6h2.6" /><path d="M8 5.2V8l2 1.4" /></>,
  gauge: <><path d="M2.6 11.5a5.5 5.5 0 1 1 10.8 0" /><path d="M8 10l2.6-3" /></>,
  /** Settings (sliders). */
  gear: <><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" /><circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" /></>,
  /** The router: one node fanning out to two. */
  router: <><circle cx="3.8" cy="8" r="1.6" /><circle cx="12.2" cy="4" r="1.6" /><circle cx="12.2" cy="12" r="1.6" /><path d="M5.4 8h1.4c1.6 0 1.8-4 3.8-4M6.8 8c1.6 0 1.8 4 3.8 4" /></>,
  bell: <><path d="M4 11.5V7.5a4 4 0 0 1 8 0v4l1 1H3z" /><path d="M6.6 13.6a1.5 1.5 0 0 0 2.8 0" /></>,
  /** Connected: the remote indicator's >< . */
  connected: <path d="M2 4.5 5.5 8 2 11.5M14 4.5 10.5 8l3.5 3.5" />,
  cloudOff: <><path d="M5 12.5h6.3a2.7 2.7 0 0 0 .6-5.3A4 4 0 0 0 4.7 6.6 2.9 2.9 0 0 0 5 12.5z" /><path d="M2.5 2.5l11 11" /></>,
  warning: <><path d="M8 2.4 14 13H2z" /><path d="M8 6.4v3.2M8 11.3v.3" /></>,
  plan: <><path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7" /><path d="M2.5 4.6l.9.9 1.5-1.8M2.5 8h2M2.5 11.5h2" /></>,
  question: <><circle cx="8" cy="8" r="5.8" /><path d="M6.4 6.4a1.7 1.7 0 0 1 3.2.6c0 1.2-1.6 1.4-1.6 2.5M8 11.1v.3" /></>,
  shield: <path d="M8 2.2 13 4v3.8c0 3-2.2 5.1-5 6-2.8-.9-5-3-5-6V4z" />,
  /** Waiting on a background job: a still hourglass, not a spinner. */
  hourglass: <path d="M4.5 2.5h7M4.5 13.5h7M5 2.5c0 3 3 3.5 3 5.5s-3 2.5-3 5.5M11 2.5c0 3-3 3.5-3 5.5s3 2.5 3 5.5" />,
  bolt: <path d="M9 1.8 3.8 9h4l-1 5.2L12.2 7h-4z" />,
  send: <path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" />,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" stroke="none" />,
  copy: <><rect x="5.5" y="5.5" width="8" height="8" rx="1" /><path d="M3.5 10.5h-1v-8h8v1" /></>,
  edit: <path d="M10.8 2.8l2.4 2.4L6 12.4l-3.2.8.8-3.2z" />,
  /** Home (plan 7, P7): a house outline. */
  home: <><path d="M2.5 7.5 8 2.8l5.5 4.7" /><path d="M4 6.4v6.8h3v-3.6h2v3.6h3V6.4" /></>,
  /** Sort: lines shortening downwards, with an arrow. */
  sort: <><path d="M2.5 4h7M2.5 8h5M2.5 12h3" /><path d="M12 3.5v9M10.2 10.7 12 12.5l1.8-1.8" /></>,
  /** Group by: stacked layers. */
  layers: <><path d="M8 2.6 13.5 5.5 8 8.4 2.5 5.5z" /><path d="M2.5 8.2 8 11.1l5.5-2.9M2.5 10.9 8 13.8l5.5-2.9" /></>,
  pin: <><path d="M6 2.5h4l-.6 4 2.1 2.2H4.5l2.1-2.2z" /><path d="M8 8.7v4.8" /></>,
  /** Attach files (plan 9). */
  paperclip: <path d="M10.8 5.2 6.3 9.7a1.3 1.3 0 0 0 1.8 1.8l4.7-4.7a2.6 2.6 0 0 0-3.7-3.7L4.4 7.8a3.9 3.9 0 0 0 5.5 5.5l3.6-3.6" />,
  /** An attached file that is not an image. */
  file: <><path d="M4 2.5h5.2L12 5.3v8.2H4z" /><path d="M9 2.5v3h3" /></>,
  /** Open outside the app (the file viewer): a box with an arrow leaving it. */
  external: <><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5" /><path d="M11.5 9.5v4h-9v-9h4" /></>,
  /** Share (the file viewer): the iOS share glyph, an arrow out of a tray. */
  share: <><path d="M8 10V2.5M5.3 5.2 8 2.5l2.7 2.7" /><path d="M5.5 7H3.5v6.5h9V7h-2" /></>,
  /** Download (the file viewer): an arrow into a tray. */
  download: <><path d="M8 2.5V10M5.3 7.3 8 10l2.7-2.7" /><path d="M2.5 11v2.5h11V11" /></>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

/** An icon; with a label it is an image with that name, without one it is decoration (aria-hidden). */
export function Icon({ name, size = 16, label, className }: { name: IconName; size?: number; label?: string; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round"
      strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}
      className={className} focusable="false">
      {ICONS[name]}
    </svg>
  );
}

/** The Switchboard mark: two nodes joined by a line on a Claude-orange square. */
export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false" className="brand-mark">
      {/* The app icon's motif (scripts/make-icons.ts): a hub linked to three nodes. Strokes are a little heavier than
          the icon's so it still reads at 20 px. */}
      <rect width="20" height="20" rx="5" fill="#d97757" />
      <g fill="none" stroke="#fff" strokeWidth="1.1">
        <circle cx="10" cy="12.1" r="2.15" />
        <circle cx="10" cy="6.2" r="1.25" />
        <circle cx="4.1" cy="12.1" r="1.2" />
        <circle cx="15.9" cy="12.1" r="1.2" />
        <path d="M10 7.45V9.95M5.3 12.1H7.85M14.7 12.1H12.15" />
      </g>
    </svg>
  );
}
