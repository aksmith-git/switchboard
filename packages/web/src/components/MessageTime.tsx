import { useState } from 'react';
import { useNow } from '../app.ts';
import { messageTime, messageTimeFull } from '../format.ts';

/**
 * When a chat message was sent, in the viewer's time zone: the short time, with the full date and time on hover (its
 * title) and, on a touch screen (or a click or Enter), in place of the short one until pressed again.
 */
export function MessageTime({ at }: { at: string }) {
  const now = useNow();
  const [full, setFull] = useState(false);
  const long = messageTimeFull(at);
  return (
    // Its name is what it shows ("Sent 2:05 pm"), so speech input can say it; the title has the full date and time.
    <button type="button" className="msg-time" title={long} aria-pressed={full} onClick={() => setFull(f => !f)}>
      <span className="visually-hidden">Sent </span>
      <time dateTime={at}>{full ? long : messageTime(at, now)}</time>
    </button>
  );
}
