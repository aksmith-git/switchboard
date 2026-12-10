import { useCallback, useLayoutEffect, useRef, type Ref, type TextareaHTMLAttributes } from 'react';

// A text box that grows with its text (from an earlier project). Browsers with
// CSS field-sizing do it themselves; elsewhere (Safari) the height is set from the content after every change.

const nativeAutosize = typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content');

export function AutoTextarea({ ref: outer, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const setRef = useCallback((el: HTMLTextAreaElement | null) => {
    ref.current = el;
    if (typeof outer === 'function') outer(el);
    else if (outer) outer.current = el;
  }, [outer]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || nativeAutosize) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [props.value]);
  return <textarea ref={setRef} {...props} />;
}
