import React from 'react';
import styled from 'styled-components';
import { NavLink, useLocation } from 'react-router-dom';
import { nodeBasename } from '@calimero-apps/node-served';

import { AvatarGlyph } from '@calimero-apps/workspace';
import { tokens as t } from '../theme';
import { APP_ROUTE, PRODUCT_NAME } from '../config';
import { VIEWS, type View } from '../desk/format';
import type { Counts } from '../desk/types';
import {
  IconArchive,
  IconBook,
  IconChart,
  IconCircleCheck,
  IconClock,
  IconInbox,
  IconLayers,
  IconLogout,
  IconSettings,
  IconUser,
  IconUserQuestion,
  IconUsers,
} from './icons';

const VIEW_ICON: Record<View, React.ReactElement> = {
  open: <IconInbox />,
  pending: <IconClock />,
  mine: <IconUser />,
  unassigned: <IconUserQuestion />,
  solved: <IconCircleCheck />,
  closed: <IconArchive />,
  all: <IconLayers />,
};

/** Views whose count is worth a badge: work waiting. The rest are archives. */
const COUNTED: View[] = ['open', 'pending', 'mine', 'unassigned'];

export interface SidebarProps {
  /** The switcher under the brand: organization and desks (cluster), or desk and agent (devserver). */
  context: React.ReactNode;
  counts: Counts;
  /** Other agents with a console open on this desk, through presence. */
  agentsHere: number;
  live: boolean;
  members: number;
  me: { account: string; label: string; hasName: boolean };
  onSignOut: () => void;
  /** Under the account row (the "Manage in Calimero Home" link on a cluster). */
  footerExtra?: React.ReactNode;
  variant?: 'rail' | 'drawer';
  onPicked?: () => void;
}

/**
 * The left rail: the app mark, the switcher, the inbox views with live counts, the desk's
 * pages, and a footer with the live state, who you are and Log out. On a phone the same content
 * opens as a drawer from the top bar (see Shell).
 */
export default function Sidebar({
  context,
  counts,
  agentsHere,
  live,
  members,
  me,
  onSignOut,
  footerExtra,
  variant = 'rail',
  onPicked,
}: SidebarProps): React.ReactElement {
  const { pathname } = useLocation();
  const sub = pathname.startsWith(APP_ROUTE) ? pathname.slice(APP_ROUTE.length) : '';
  const activeView = /^\/inbox\/([a-z]+)/.exec(sub)?.[1] ?? (sub === '' || sub === '/' ? 'open' : null);
  const on = (path: string) => sub === path || sub.startsWith(`${path}/`);

  return (
    <Aside $variant={variant} data-variant={variant}>
      <Brand>
        <img src={`${nodeBasename(new URL(window.location.href), '/')}favicon.svg`} alt="" width={30} height={30} />
        <span className="name">{PRODUCT_NAME}</span>
      </Brand>

      {context}

      <Scroll>
        <Nav aria-label="Inbox">
          <span className="head">Inbox</span>
          {VIEWS.map(([view, label]) => (
            <Item
              key={view}
              to={`${APP_ROUTE}/inbox/${view}`}
              $active={activeView === view}
              data-testid={`nav-${view}`}
              onClick={onPicked}
            >
              <span className="ico">{VIEW_ICON[view]}</span>
              {label}
              {COUNTED.includes(view) && (counts[view] ?? 0) > 0 && (
                <span className={`count${view === 'open' || view === 'unassigned' ? ' hot' : ''}`}>{counts[view]}</span>
              )}
            </Item>
          ))}
        </Nav>
        <Nav aria-label="Desk">
          <span className="head">Desk</span>
          <Item to={`${APP_ROUTE}/kb`} $active={on('/kb')} data-testid="nav-kb" onClick={onPicked}>
            <span className="ico"><IconBook /></span>Knowledge base
          </Item>
          <Item to={`${APP_ROUTE}/reports`} $active={on('/reports')} data-testid="nav-reports" onClick={onPicked}>
            <span className="ico"><IconChart /></span>Reports
          </Item>
          <Item to={`${APP_ROUTE}/settings`} $active={on('/settings')} data-testid="nav-settings" onClick={onPicked}>
            <span className="ico"><IconSettings /></span>Settings
          </Item>
          <Item to={`${APP_ROUTE}/members`} $active={on('/members')} data-testid="nav-members" onClick={onPicked}>
            <span className="ico"><IconUsers /></span>Agents<span className="count">{members}</span>
          </Item>
        </Nav>
      </Scroll>

      <Footer>
        <div className="live" data-testid="live" data-on={live ? 'true' : 'false'} title="Live updates from the desk's event stream">
          <span className={`pulse-dot${live ? '' : ' off'}`} aria-hidden="true" />
          <span>
            {live ? 'Live' : 'Connecting…'}
            {agentsHere > 0 && (
              <>
                {' '}
                <span className="mid">·</span> {agentsHere} {agentsHere === 1 ? 'agent' : 'agents'} here
              </>
            )}
          </span>
        </div>
        <div className="me-row">
          <AvatarGlyph seed={me.hasName ? me.label : me.account || 'me'} size="lg" keyFallback={!!me.account && !me.hasName} />
          <span className="me-meta">
            <span className="me-name">You</span>
            <span className={`me-key${me.hasName ? '' : ' mono'}`} data-testid="current-identity-label" title={me.account}>
              {me.label || '-'}
            </span>
          </span>
          <button type="button" className="logout" data-testid="logout-btn" onClick={onSignOut} aria-label="Log out" title="Log out">
            <IconLogout />
          </button>
        </div>
        {footerExtra}
      </Footer>
    </Aside>
  );
}

/** The switcher block's frame and controls, shared by the cluster's and the devserver's. */
export const Switcher = styled.div`
  padding: 10px 12px 12px;
  .label {
    display: block;
    padding: 0 6px 6px;
    font-size: 11px;
    font-weight: 600;
    color: ${t.color.text3};
  }
  .label-gap { height: 12px; }
  .ctl { display: flex; width: 100%; }
  .ctl > * { flex: 1 1 auto; min-width: 0; }
  .ctl button[aria-haspopup] { width: 100%; justify-content: space-between; }
  .ctl > button {
    background: ${t.color.raised};
    border: 1px solid ${t.color.border};
    border-radius: 14px;
    padding: 9px 12px;
    box-shadow: none;
    color: ${t.color.text};
    font-weight: 650;
    font-size: 13.5px;
    letter-spacing: -0.01em;
  }
  .ctl > button:hover { border-color: ${t.color.borderStrong}; }
  .ctl [role='listbox'] { width: 100%; }
  .actions { display: flex; gap: 6px; padding-top: 8px; }
  .actions button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    color: ${t.color.text2};
    background: transparent;
    border: 1px solid ${t.color.borderStrong};
    border-radius: ${t.radiusControl};
    min-height: 30px;
    padding: 0 10px;
    cursor: pointer;
    flex: 1 1 auto;
    &:hover { color: ${t.color.text}; background: ${t.color.hover}; }
  }
  .desks {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid ${t.color.border};
  }
  .desks-head { display: flex; align-items: center; padding: 0 6px 6px; }
  .desks-head .label { padding: 0; }
  .desk-add {
    margin-left: auto;
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    color: ${t.color.text2};
    background: transparent;
    border: 1px solid ${t.color.border};
    border-radius: ${t.radiusControl};
    cursor: pointer;
    &:hover:not(:disabled) { background: ${t.color.hover}; color: ${t.color.text}; }
    &:disabled { opacity: 0.45; cursor: not-allowed; }
  }
  .desk-list { display: flex; flex-direction: column; gap: 2px; max-height: 132px; overflow-y: auto; }
  .desk-empty { padding: 4px 6px 6px; font-size: 12px; color: ${t.color.text3}; }
  .desk-item {
    display: flex;
    align-items: center;
    gap: 9px;
    text-align: left;
    width: 100%;
    padding: 7px 8px;
    border: none;
    background: transparent;
    border-radius: ${t.radiusSm};
    color: ${t.color.text2};
    font-family: inherit;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    &:hover { background: ${t.color.hover}; color: ${t.color.text}; }
  }
  .desk-item.active { color: ${t.color.text}; font-weight: 600; }
  .desk-item.active .desk-dot { background: ${t.color.accentText}; box-shadow: 0 0 0 3px ${t.color.accentDim}; }
  .desk-dot { width: 7px; height: 7px; border-radius: 50%; background: ${t.color.text3}; flex: 0 0 auto; }
  .desk-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

const Aside = styled.aside<{ $variant: 'rail' | 'drawer' }>`
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border: 1px solid ${t.color.edge};
  border-radius: 14px;
  ${({ $variant }) =>
    $variant === 'rail'
      ? `
    background: ${t.color.glass};
    -webkit-backdrop-filter: ${t.blur};
    backdrop-filter: ${t.blur};
    box-shadow: ${t.shadow};
    margin: 12px 0 12px 12px;
    height: calc(100vh - 24px);
    position: sticky;
    top: 12px;
  `
      : `
    background: ${t.color.panel};
    box-shadow: ${t.shadowFloat};
    height: 100%;
  `}
`;
const Brand = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 18px 8px;
  img { border-radius: 8px; flex: 0 0 auto; }
  .name { font-size: 15px; font-weight: 700; letter-spacing: -0.02em; }
`;
const Scroll = styled.div`
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  border-top: 1px solid ${t.color.border};
  margin: 0 12px;
`;
const Nav = styled.nav`
  padding: 10px 0 6px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  .head { padding: 4px 6px 6px; font-size: 11px; font-weight: 600; color: ${t.color.text3}; }
`;
const Item = styled(NavLink)<{ $active?: boolean }>`
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 36px;
  padding: 0 12px;
  border-radius: 8px;
  color: ${t.color.text2};
  font-size: 13.5px;
  font-weight: 550;
  transition: background 150ms ease-out, color 150ms ease-out, box-shadow 150ms ease-out;
  .ico { color: ${t.color.text3}; display: inline-flex; }
  .count {
    margin-left: auto;
    min-width: 22px;
    height: 20px;
    padding: 0 7px;
    border-radius: var(--glass-radius-control);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 650;
    color: ${t.color.text3};
    background: ${t.color.raised2};
    font-variant-numeric: tabular-nums;
  }
  .count.hot { color: ${t.color.onAccent}; background: ${t.color.accent}; }
  &:hover { background: ${t.color.hover}; color: ${t.color.text}; }
  ${({ $active }) =>
    $active &&
    `
    background: ${t.color.panel}; color: ${t.color.text}; font-weight: 650; box-shadow: ${t.shadowCard};
    &:hover { background: ${t.color.panel}; }
    .ico { color: ${t.color.accentText}; }
  `}
`;
const Footer = styled.div`
  flex: 0 0 auto;
  margin: 0 12px;
  border-top: 1px solid ${t.color.border};
  padding: 12px 4px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  .home-link { padding: 0 4px; font-size: 12px; font-weight: 600; color: ${t.color.accentText}; text-decoration: none; }
  .home-link:hover { text-decoration: underline; }
  .live { display: flex; align-items: center; gap: 8px; padding: 0 4px; font-size: 12px; color: ${t.color.text2}; }
  .live .mid { color: ${t.color.text3}; }
  .pulse-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${t.color.done};
    position: relative;
    flex: 0 0 auto;
    &::after {
      content: '';
      position: absolute;
      inset: -3px;
      border-radius: 50%;
      background: ${t.color.done};
      opacity: 0.35;
      animation: pulse 2.4s ease-out infinite;
    }
  }
  .pulse-dot.off { background: ${t.color.text3}; }
  .pulse-dot.off::after { display: none; }
  @keyframes pulse {
    0% { transform: scale(0.6); opacity: 0.5; }
    70% { transform: scale(1.8); opacity: 0; }
    100% { opacity: 0; }
  }
  .me-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 6px 8px 8px;
    background: ${t.color.raised};
    border: 1px solid ${t.color.border};
    border-radius: 14px;
  }
  .me-meta { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
  .me-name { font-size: 13px; font-weight: 650; }
  .me-key { font-size: 12px; color: ${t.color.text2}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .me-key.mono { font-family: ${t.font.mono}; font-size: 11px; color: ${t.color.text3}; }
  .logout {
    flex: 0 0 auto;
    width: 34px;
    height: 34px;
    display: inline-grid;
    place-items: center;
    border: none;
    border-radius: ${t.radiusControl};
    background: transparent;
    color: ${t.color.text2};
    cursor: pointer;
    &:hover { background: ${t.color.badBg}; color: ${t.color.urgent}; }
  }
  @media (prefers-reduced-motion: reduce) {
    .pulse-dot::after { animation: none; }
  }
`;
