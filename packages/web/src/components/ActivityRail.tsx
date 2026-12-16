import { BrandMark, Icon, type IconName } from './Icons.tsx';

// The Desktop activity rail (48 px, 22 px icons, HANDOFF-B §5): Home (plan 7, P7), Threads, Recent sessions, Import chats, Usage and
// Search at the top, Settings at the bottom. The view in the sidebar has a 2 px orange bar on its left; Home, which is
// the main area rather than a sidebar view, is only drawn brighter while it shows. The brand mark goes Home too.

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
  const button = (item: RailItem, icon: IconName, label: string) => {
    const on = item === 'home' ? home : active === item;
    return (
      <button key={item} type="button" className={`rail-btn${on ? (item === 'home' ? ' here' : ' on') : ''}`} aria-label={label}
        aria-current={on ? (item === 'home' ? 'page' : 'true') : undefined} aria-keyshortcuts={item === 'search' ? 'Control+K Meta+K' : undefined}
        title={label} onClick={() => onPick(item)}>
        <Icon name={icon} size={22} />
      </button>
    );
  };
  return (
    <nav className="rail" aria-label="Views">
      <button type="button" className="rail-brand" aria-label="Switchboard home" title="Home" onClick={() => onPick('home')}><BrandMark /></button>
      {TOP.map(([item, icon, label]) => button(item, icon, label))}
      <span className="rail-spacer" />
      {button('settings', 'gear', 'Settings')}
    </nav>
  );
}
