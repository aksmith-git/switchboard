import { useEffect, useState, type ReactNode } from 'react';

// A toast (the .toast style at the foot of the screen, over the status bar): an error in err red (role alert), or a
// result in the raised colours (role status). It goes after a while, or at a tap.

export type ToastTone = 'err' | 'info';

export function useToast(): [ReactNode, (text: string, tone?: ToastTone) => void] {
  const [toast, setToast] = useState<{ text: string; tone: ToastTone; id: number } | null>(null);
  useEffect(() => {
    if (!toast) return;
    // Long enough to read a result with its skip reasons.
    const t = setTimeout(() => setToast(null), Math.max(4000, Math.min(10_000, toast.text.length * 70)));
    return () => clearTimeout(t);
  }, [toast]);
  const node = toast
    ? (
      <div key={toast.id} className={`toast${toast.tone === 'info' ? ' toast-info' : ''}`} role={toast.tone === 'err' ? 'alert' : 'status'}
        onClick={() => setToast(null)}>{toast.text}</div>
    )
    : null;
  return [node, (text, tone = 'info') => setToast({ text, tone, id: Date.now() })];
}
