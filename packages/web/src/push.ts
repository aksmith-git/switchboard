import type { Api } from './api.ts';

// Web Push for this device: the service worker (public/sw.js) shows the coordinator's notifications. On iPhone and
// iPad, push works only in the home-screen app, so Settings explains that when push is missing.

export type PushState = 'unsupported' | 'not-set-up' | 'off' | 'on' | 'blocked';

export const pushSupported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function pushState(api: Api): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const { publicKey } = await api.pushKey();
  if (!publicKey) return 'not-set-up';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

// The presence reporter (presence.ts) sends this browser's subscription with its presence, so the coordinator can tell
// which device is in use.
const endpointListeners = new Set<(endpoint: string | null) => void>();
export function onPushEndpoint(l: (endpoint: string | null) => void): () => void {
  endpointListeners.add(l);
  return () => { endpointListeners.delete(l); };
}
const endpointChanged = (endpoint: string | null) => { for (const l of endpointListeners) l(endpoint); };

/** This browser's push subscription endpoint, or null. */
export async function pushEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription())?.endpoint ?? null;
}

export async function enablePush(api: Api): Promise<PushState> {
  const { publicKey } = await api.pushKey();
  if (!publicKey) return 'not-set-up';
  if ((await Notification.requestPermission()) !== 'granted') return 'blocked';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await api.subscribePush(sub.toJSON());
  endpointChanged(sub.endpoint);
  return 'on';
}

export async function disablePush(api: Api): Promise<PushState> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.unsubscribePush(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
    endpointChanged(null);
  }
  return 'off';
}
