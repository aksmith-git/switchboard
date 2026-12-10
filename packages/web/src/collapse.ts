// Your own long messages show collapsed to a few lines behind Show more / Show less (components/UserMessage.tsx). Which
// ones you opened is kept outside React so it survives a row re-rendering or remounting on live updates, scrolling and
// tab switches; keyed by the pane and the message's sequence number.

/** How many lines a collapsed message shows. */
export const COLLAPSED_LINES = 3;

const opened = new Set<string>();

export const collapseKey = (paneKey: string, seq: number): string => `${paneKey}:${seq}`;
export const isOpened = (key: string): boolean => opened.has(key);
export function setOpened(key: string, open: boolean): void {
  if (open) opened.add(key); else opened.delete(key);
}
