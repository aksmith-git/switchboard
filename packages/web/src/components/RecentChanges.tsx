import { useState } from 'react';
import { useNow } from '../app.ts';
import { changeDay, parseChanges, type Change } from '../changes.ts';

// Recent changes (issue #21, the list alone): Settings → Updates shows what changed lately in the Switchboard this app
// was built from, newest first. The list comes with the build (vite.config.ts sets __SB_CHANGES__, src/changes.ts):
// nothing is fetched. The first few show; a button shows the rest.

declare const __SB_CHANGES__: unknown;
/** The list this build carries; empty when it was built without its history. */
const BUILD_CHANGES: readonly Change[] = parseChanges(typeof __SB_CHANGES__ === 'undefined' ? null : __SB_CHANGES__);

/** How many show before "Show all". */
const FIRST = 8;

export function RecentChanges({ changes = BUILD_CHANGES }: { changes?: readonly Change[] }) {
  const now = useNow();
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, FIRST);
  return (
    <section className="recent-changes" aria-labelledby="recent-changes-h" data-recent-changes>
      <h3 id="recent-changes-h" className="recent-changes-h">Recent changes</h3>
      {changes.length === 0
        ? <p className="set-note" data-recent-empty>This build of Switchboard has no list of changes.</p>
        : (
          <>
            <p className="set-note">What changed lately in the Switchboard you are running, newest first.</p>
            <ul className="recent-changes-list" id="recent-changes-list">
              {shown.map((c, i) => (
                <li key={i}>
                  <time dateTime={c.date}>{changeDay(c.date, now)}</time>
                  <span>{c.text}</span>
                </li>
              ))}
            </ul>
            {changes.length > FIRST && (
              <button type="button" className="link-btn" aria-expanded={all} aria-controls="recent-changes-list" onClick={() => setAll(!all)}>
                {all ? 'Show fewer' : `Show all ${changes.length}`}
              </button>
            )}
          </>
        )}
    </section>
  );
}
