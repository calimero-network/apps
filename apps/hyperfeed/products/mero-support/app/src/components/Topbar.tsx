import React, { useEffect, useState } from 'react';
import styled from 'styled-components';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { tokens as t } from '../theme';
import { APP_ROUTE } from '../config';
import { VIEWS } from '../desk/format';
import { IconMenu, IconPlus, IconSearch } from './icons';
import ThemeToggle from './ThemeToggle';

function titleOf(sub: string): string {
  if (sub.startsWith('/kb')) return 'Knowledge base';
  if (sub.startsWith('/reports')) return 'Reports';
  if (sub.startsWith('/settings')) return 'Settings';
  if (sub.startsWith('/members')) return 'Agents';
  if (sub.startsWith('/search')) return 'Search';
  const view = /^\/inbox\/([a-z]+)/.exec(sub)?.[1] ?? 'open';
  return VIEWS.find(([v]) => v === view)?.[1] ?? 'Inbox';
}

/**
 * Floating top bar: the page's title, the open desk's name, search over every conversation,
 * the Available switch (new chats go round robin to available agents), the node shield, the
 * light/dark switch, and New ticket. On a phone it gains the menu button that opens the nav
 * drawer, and search drops to a second row.
 */
export default function Topbar({
  onOpenNav,
  onNewTicket,
  deskName,
  available,
  onAvailable,
  shield,
  searchInputRef,
}: {
  onOpenNav?: () => void;
  onNewTicket: () => void;
  deskName: string | null;
  available: boolean;
  onAvailable: (on: boolean) => void;
  /** The node shield (cluster); the devserver has no node to show. */
  shield?: React.ReactNode;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
}): React.ReactElement {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const sub = pathname.startsWith(APP_ROUTE) ? pathname.slice(APP_ROUTE.length) : '';
  const q = sub.startsWith('/search') ? params.get('q') ?? '' : '';
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);

  return (
    <Bar>
      {onOpenNav && (
        <MenuBtn type="button" onClick={onOpenNav} aria-label="Open navigation" data-testid="mobile-nav-btn">
          <IconMenu />
        </MenuBtn>
      )}
      <Heading>
        <ViewTitle>{titleOf(sub)}</ViewTitle>
        {deskName && (
          <DeskName data-testid="desk-header-name" title="Open desk">
            {deskName}
          </DeskName>
        )}
      </Heading>
      <Tools>
        <Search
          onSubmit={(e) => {
            e.preventDefault();
            const v = text.trim();
            navigate(v ? `${APP_ROUTE}/search?q=${encodeURIComponent(v)}` : `${APP_ROUTE}/inbox/open`);
          }}
          role="search"
        >
          <span aria-hidden="true">
            <IconSearch />
          </span>
          <input
            ref={searchInputRef}
            type="search"
            placeholder="Search conversations…"
            aria-label="Search conversations"
            data-testid="search-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setText('');
                e.currentTarget.blur();
              }
            }}
          />
          {!text && <span className="kbd">/</span>}
        </Search>
      </Tools>
      <End>
        <Avail
          title="Take new chats: they go round robin to the agents who are available"
          data-on={available ? 'true' : 'false'}
        >
          <input
            type="checkbox"
            role="switch"
            id="available"
            data-testid="available"
            checked={available}
            onChange={(e) => onAvailable(e.target.checked)}
          />
          <span className="track" aria-hidden="true">
            <span className="thumb" />
          </span>
          <span className="txt">{available ? 'Available' : 'Away'}</span>
        </Avail>
        {shield}
        <ThemeToggle />
        <NewBtn type="button" data-testid="new-ticket-btn" onClick={onNewTicket} title="New ticket (N)">
          <IconPlus size={14} /> Ticket
        </NewBtn>
      </End>
    </Bar>
  );
}

const Bar = styled.header`
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 10px 10px 20px;
  min-height: 64px;
  flex: 0 0 auto;
  margin: 12px 16px 0;
  border: 1px solid ${t.color.edge};
  border-radius: 14px;
  position: sticky;
  top: 12px;
  z-index: 5;
  background: ${t.color.glass};
  -webkit-backdrop-filter: ${t.blur};
  backdrop-filter: ${t.blur};
  box-shadow: ${t.shadow};
  @media (max-width: 940px) { padding-left: 8px; }
  @media (max-width: 720px) {
    flex-wrap: wrap;
    margin: 10px 10px 0;
    padding: 8px;
    gap: 8px;
    top: 10px;
  }
`;
const MenuBtn = styled.button`
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: ${t.radiusControl};
  display: inline-grid;
  place-items: center;
  cursor: pointer;
  color: ${t.color.text};
  background: ${t.color.raised};
  border: 1px solid ${t.color.border};
  &:hover { background: ${t.color.hover}; }
`;
const Heading = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 0 1 auto;
`;
const ViewTitle = styled.div`
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.025em;
  white-space: nowrap;
  @media (max-width: 720px) { font-size: 16.5px; }
`;
const DeskName = styled.div`
  font-size: 12px;
  font-weight: 600;
  color: ${t.color.text2};
  white-space: nowrap;
  padding: 4px 10px;
  border-radius: ${t.radiusPill};
  background: ${t.color.raised2};
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  @media (max-width: 720px) { display: none; }
`;
const Tools = styled.div`
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 3 auto;
  @media (max-width: 720px) { order: 3; flex: 1 1 100%; margin-left: 0; }
`;
const Search = styled.form`
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  flex: 0 1 280px;
  min-width: 120px;
  overflow: hidden;
  background: ${t.color.raised};
  border: 1px solid ${t.color.border};
  border-radius: ${t.radiusControl};
  padding: 0 14px;
  color: ${t.color.text3};
  transition: border-color 150ms ease-out, box-shadow 150ms ease-out;
  &:focus-within { border-color: ${t.color.accentBorder}; box-shadow: 0 0 0 3px ${t.focus}; }
  input {
    background: none;
    border: none;
    outline: none;
    color: ${t.color.text};
    font-family: inherit;
    font-size: 13px;
    width: 100%;
    min-width: 0;
    &::placeholder { color: ${t.color.text3}; }
    &::-webkit-search-cancel-button { display: none; }
  }
  .kbd {
    font-family: ${t.font.mono};
    font-size: 10.5px;
    color: ${t.color.text3};
    border: 1px solid ${t.color.border};
    border-radius: 6px;
    padding: 1px 6px;
    background: ${t.color.raised2};
    line-height: 1.4;
  }
  @media (max-width: 1100px) { flex-basis: 200px; .kbd { display: none; } }
  @media (max-width: 720px) { flex: 1 1 auto; }
`;
const End = styled.div`
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  @media (max-width: 720px) { margin-left: auto; }
`;
const Avail = styled.label`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 0 12px 0 10px;
  border-radius: ${t.radiusControl};
  border: 1px solid ${t.color.border};
  background: ${t.color.raised};
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: ${t.color.text2};
  user-select: none;
  input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .track {
    width: 30px;
    height: 18px;
    border-radius: 999px;
    background: ${t.color.borderStrong};
    position: relative;
    transition: background 150ms ease-out;
    flex: 0 0 auto;
  }
  .thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgba(19, 18, 21, 0.25);
    transition: transform 150ms ease-out;
  }
  &[data-on='true'] {
    color: ${t.color.text};
    .track { background: ${t.color.done}; }
    .thumb { transform: translateX(12px); }
  }
  &:focus-within { box-shadow: 0 0 0 3px ${t.focus}; }
  @media (max-width: 1100px) { .txt { display: none; } padding-right: 10px; }
`;
const NewBtn = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  min-height: 40px;
  padding: 0 18px;
  border-radius: ${t.radiusControl};
  border: 1px solid transparent;
  cursor: pointer;
  background: ${t.color.accent};
  color: ${t.color.onAccent};
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 650;
  transition: background 150ms ease-out;
  &:hover { background: ${t.color.accentHover}; }
  &:focus-visible { outline: none; box-shadow: 0 0 0 3px ${t.focus}; }
`;
