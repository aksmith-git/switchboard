// Copying text (Copy link, Copy session id, Copy transcript). iOS Safari allows a clipboard write only inside the tap
// itself, so a text that loads first (a transcript) cannot be copied with writeText after an await. A ClipboardItem
// built from a promise can: the write is called in the tap and the text arrives later. Each way that rejects falls back
// to the next: ClipboardItem, writeText, then execCommand on a hidden text area (an insecure page). Tested with a fake
// browser (clipboard.test.ts).

export interface ClipboardEnv {
  clipboard: Partial<Pick<Clipboard, 'write' | 'writeText'>> | undefined;
  ClipboardItem: (new (items: Record<string, Promise<Blob>>) => ClipboardItem) | undefined;
  /** Copies through a hidden text area; false when the browser refuses. */
  execCopy: (text: string) => boolean;
}

function execCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  try { return document.execCommand('copy'); } finally { area.remove(); }
}

export const browserClipboard = (): ClipboardEnv => ({
  clipboard: navigator.clipboard,
  ClipboardItem: typeof ClipboardItem === 'undefined' ? undefined : ClipboardItem,
  execCopy,
});

/**
 * Copies text, or the text a promise gives. Call it straight from the click: the ClipboardItem write starts before
 * anything is awaited. A text that fails to load is the error reported.
 */
export async function copyText(source: string | Promise<string>, env: ClipboardEnv = browserClipboard()): Promise<void> {
  const text = Promise.resolve(source);
  const { clipboard, ClipboardItem: Item } = env;
  if (Item && clipboard?.write) {
    try {
      await clipboard.write([new Item({ 'text/plain': text.then(t => new Blob([t], { type: 'text/plain' })) })]);
      return;
    } catch {
      // Refused (or the text did not load): the next way, below.
    }
  }
  const value = await text;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(value);
      return;
    } catch {
      // Refused: the text area, below.
    }
  }
  if (!env.execCopy(value)) throw new Error('Copying is blocked in this browser.');
}
