import { useRef } from 'react';
import { SLASH_GROUP_LABEL, type SlashItem, type SlashSection } from '../slash.ts';
import { useActiveRow, useWholeRows } from './listHooks.ts';
import { highlight } from './ProjectPicker.tsx';

// The slash command menu (plan 8, S2), Claude Code style: typing `/` at the very start of a composer lists the commands
// just above the message box, grouped Switchboard, Claude, then Skills and commands, each row `/name <hint>` and its
// description. The composer's text box is the combobox (aria-controls, aria-activedescendant) and keeps the focus; this
// is its listbox. 44 px rows on touch, 26 px under a fine pointer; only whole rows show. A press keeps the focus in the box.

export function SlashMenu({ id, sections, active, query, onActive, onPick }: {
  /** The listbox id; option i is `${id}-${i}`. */
  id: string;
  sections: readonly SlashSection[];
  /** The flat index of the highlighted row. */
  active: number;
  /** What was typed after the slash, for bold highlighting. */
  query: string;
  onActive: (index: number) => void;
  onPick: (item: SlashItem) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const hover = useActiveRow(list, active, onActive);
  useWholeRows(list, true, `${query}\n${sections.reduce((n, s) => n + s.items.length, 0)}`);
  let index = 0;
  return (
    <div ref={list} id={id} role="listbox" aria-label="Commands" className="slash-menu" onMouseDown={e => e.preventDefault()}>
      {sections.map(section => (
        <div key={section.group} role="group" aria-labelledby={`${id}-g-${section.group}`} className="qp-group">
          <div className="qp-group-label" id={`${id}-g-${section.group}`}>{SLASH_GROUP_LABEL[section.group]}</div>
          {section.items.map(item => {
            const i = index++;
            return (
              <div key={`${section.group}:${item.name}`} id={`${id}-${i}`} role="option" aria-selected={i === active} data-index={i}
                data-name={item.name} className={`qp-row slash-row${i === active ? ' active' : ''}`}
                onMouseMove={e => hover(i, e)} onClick={() => onPick(item)}>
                <span className="slash-name mono">/{highlight(item.name, query)}</span>
                {item.argumentHint && <span className="slash-hint mono">{item.argumentHint}</span>}
                {item.description && <span className="slash-desc">{item.description}</span>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
