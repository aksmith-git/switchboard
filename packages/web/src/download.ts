import type { StoredEvent } from '@switchboard/protocol';
import type { Api, Page } from './api.ts';
import { exportFileName, threadMarkdown } from './exportThread.ts';
import { iosMajor, isStandalone } from './links.ts';
import { viewer } from './viewer.ts';

// Export a thread as markdown (Settings → Data, and the palette): fetches the Router's events and each task's, every
// page of them, writes the markdown (exportThread.ts) and downloads it as a .md file through a Blob. In the iOS
// home-screen app a download can leave the app with no way back, so the file opens in the viewer instead, whose Share
// saves it (Save to Files).

async function allEvents<T>(fetchPage: (after: number) => Promise<Page<T>>): Promise<StoredEvent<T>[]> {
  const out: StoredEvent<T>[] = [];
  let after = 0;
  for (;;) {
    const page = await fetchPage(after);
    out.push(...page.events);
    const last = page.events.at(-1)?.seq ?? after;
    if (page.events.length === 0 || last >= page.lastSeq) return out;
    after = last;
  }
}

/** Downloads the thread's transcript; answers the file name. */
export async function exportThread(api: Api, threadId: string, now = new Date()): Promise<string> {
  const { thread, tasks } = await api.thread(threadId);
  const router = await allEvents(after => api.threadEvents(threadId, after));
  const transcripts = await Promise.all(tasks.map(async task => ({ task, events: await allEvents(after => api.taskEvents(task.id, after)) })));
  const at = now.toISOString();
  const name = exportFileName(thread.title, at);
  saveText(name, threadMarkdown(thread, router, transcripts, at), 'text/markdown');
  return name;
}

export function saveText(name: string, text: string, type: string): void {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  if (isStandalone() && iosMajor(navigator.userAgent, navigator.maxTouchPoints) !== null) {
    viewer.open([{ url, name, mime: type, size: blob.size, blob, owned: true }]);
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
