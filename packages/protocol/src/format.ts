/** A size for people: "812 B", "1.5 KB", "300 KB", "48.2 MB". One decimal under 100 of a unit, none above. */
export function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
  if (u === 0) return `${n} B`;
  return `${n < 100 ? +n.toFixed(1) : Math.round(n)} ${units[u]}`;
}
