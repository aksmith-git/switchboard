// Whether a new service worker (a deploy) has taken over this page, which still runs the older build until it reloads
// (main.tsx sets it on controllerchange). The companion cat reads it: its files may have gone with the old build.

let updated = false;

export function markUpdated(): void {
  updated = true;
}

export function appUpdated(): boolean {
  return updated;
}
