// The approval card to show when its task tab opens: Needs you asks for it before the tab (and maybe its log) has
// loaded, and the tab takes the request once the card is open in it. Tested in approvals.test.ts.

let wanted: string | null = null;

/** Show this approval's card when its task tab next has it open (a later request replaces this one). */
export function showApprovalLater(id: string): void { wanted = id; }

/** The requested approval when it is among the tab's open cards, taken (so it is shown once); else null. */
export function takeApprovalToShow(open: readonly { id: string }[]): string | null {
  if (wanted === null || !open.some(a => a.id === wanted)) return null;
  const id = wanted;
  wanted = null;
  return id;
}
