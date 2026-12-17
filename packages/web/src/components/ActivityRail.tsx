import { BrandMark, Icon, type IconName } from './Icons.tsx';
import { useUpdateDot } from './UpdateNotice.tsx';

// The Desktop activity rail (48 px, 22 px icons, HANDOFF-B §5): Home (plan 7, P7), Threads, Recent sessions, Import chats, Usage and
// Search at the top, Settings at the bottom. The view in the sidebar has a 2 px orange bar on its left; Home, which is
// the main area rather than a sidebar view, is only drawn brighter while it shows. The brand mark goes Home too. Settings
// carries a dot while a newer Switchboard release has not been seen in Settings yet (UpdateNotice.tsx).

export type RailItem = 'home' | 'threads' | 'sessions' | 'import' | 'usage' | 'search' | 'settings';

const TOP: [RailItem, IconName, string][] = [
  ['home', 'home', 'Home'],
  ['threads', 'threads', 'Threads'],
  ['sessions', 'history', 'Recent sessions'],
  ['import', 'download', 'Import chats'],
  ['usage', 'gauge', 'Usage'],
  ['search', 'search', 'Switch thread'],
];

export function ActivityRail({ active, home, onPick }: {
  active: RailItem;
  /** Home is showing (the route is `/`). */
  home: boolean;
  onPick: (item: RailItem) => void;
}) {
  const updateDot = useUpdateDot();
  const button = (item: RailItem, icon: IconName, label: string, dot = false) => {
    const on = item === 'home' ? home : active === item;
    return (
      <button key={item} type="button" className={`rail-btn${on ? (item === 'home' ? ' here' : ' on') : ''}`} aria-label={dot ? `${label}, update available` : label}
        aria-current={on ? (item === 'home' ? 'page' : 'true') : undefined} aria-keyshortcuts={item === 'search' ? 'Control+K Meta+K' : undefined}
        title={dot ? `${label}, update available` : label} onClick={() => onPick(item)}>
        <Icon name={icon} size={22} />
        {dot && <span className="update-dot" aria-hidden="true" data-update-dot />}
      </button>
    );
  };
  return (
    <nav className="rail" aria-label="Views">
      <button type="button" className="rail-brand" aria-label="Switchboard home" title="Home" onClick={() => onPick('home')}><BrandMark /></button>
      {TOP.map(([item, icon, label]) => button(item, icon, label))}
      <span className="rail-spacer" />
      {button('settings', 'gear', 'Settings', updateDot)}
    </nav>
  );
}
