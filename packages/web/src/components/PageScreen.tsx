import type { Page } from '../route.ts';
import { ImportPage, SessionsPage, SettingsPage, UsagePage } from './Pages.tsx';
import { TitleTopBar } from './TopBar.tsx';

// A page as a screen (D13): Recent sessions, Import chats, Usage or Settings under a top bar with Back to the tree on Compact,
// Medium and Wide; in the main area on Desktop, where the rail is the way back.

const TITLES: Record<Exclude<Page, 'needs'>, string> = { sessions: 'Recent sessions', import: 'Import chats', usage: 'Usage', settings: 'Settings' };

export function PageScreen({ page, onBack }: { page: Exclude<Page, 'needs'>; onBack: (() => void) | null }) {
  return (
    <>
      <TitleTopBar lead={onBack ? 'back' : null} onLead={onBack ?? undefined} title={TITLES[page]} />
      <div className="pane-body page-body">
        {page === 'sessions' && <SessionsPage />}
        {page === 'import' && <ImportPage />}
        {page === 'usage' && <UsagePage />}
        {page === 'settings' && <SettingsPage />}
      </div>
    </>
  );
}
