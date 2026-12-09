import React from 'react';
import styled from 'styled-components';
import { useLocation } from 'react-router-dom';
import { NodeShield } from '@calimero-apps/passkey';
import { tokens as t } from '../theme';
import { APP_ROUTE } from '../config';
import { IconMenu, IconFolder } from './icons';
import { InstallAppIconButton } from '@calimero-apps/install';
import ThemeToggle from './ThemeToggle';

/** Floating top bar: contextual view title, the active folder, the node
 *  shield and the light/dark switch. On a phone it gains the menu button that
 *  opens the nav drawer. */
export default function Topbar({
  onOpenNav,
  folderName,
}: {
  /** Present on a narrow screen, where the nav lives in a drawer. */
  onOpenNav?: () => void;
  folderName: string | null;
}): React.ReactElement {
  const loc = useLocation();

  let title: React.ReactNode = 'Boards';
  if (loc.pathname === `${APP_ROUTE}/members`) {
    title = 'Members';
  } else if (loc.pathname === `${APP_ROUTE}/trust`) {
    title = null; // the page's own card is titled Trust
  } else if (loc.pathname === `${APP_ROUTE}/updates`) {
    title = null; // the page's own card is titled Updates
  }

  return (
    <Bar>
      {onOpenNav && (
        <MenuBtn type="button" onClick={onOpenNav} aria-label="Open navigation" data-testid="mobile-nav-btn">
          <IconMenu />
        </MenuBtn>
      )}
      <Heading>
        {title && <ViewTitle>{title}</ViewTitle>}
        {folderName && (
          <FolderChip title="Active folder">
            <span className="ico"><IconFolder /></span>
            <span className="folder-name" data-testid="folder-header-name">{folderName}</span>
          </FolderChip>
        )}
      </Heading>
      <End>
        <NodeShield compactBelow={1100} />
        <InstallAppIconButton />
        <ThemeToggle />
      </End>
    </Bar>
  );
}

/* Floating glass header (glass.css `glass-header`). Its blur makes it the
   containing block for fixed descendants; nothing opens from it but the
   drawer, which Shell portals to <body>. */
const Bar = styled.header`
  display: flex; align-items: center; gap: 12px;
  padding: 10px 10px 10px 20px; min-height: 64px; flex: 0 0 auto;
  margin: 12px 16px 0; border: 1px solid ${t.color.edge}; border-radius: 22px;
  position: sticky; top: 12px; z-index: 5;
  background: ${t.color.glass};
  -webkit-backdrop-filter: ${t.blur}; backdrop-filter: ${t.blur};
  box-shadow: ${t.shadow};
  @media (max-width: 940px) { padding-left: 8px; }
  @media (max-width: 720px) {
    flex-wrap: wrap; margin: 10px 10px 0; padding: 8px; gap: 8px; border-radius: 20px; top: 10px;
  }
`;
const MenuBtn = styled.button`
  flex: 0 0 auto; width: 40px; height: 40px; border-radius: ${t.radiusPill};
  display: inline-grid; place-items: center; cursor: pointer;
  color: ${t.color.text}; background: ${t.color.raised}; border: 1px solid ${t.color.border};
  &:hover { background: ${t.color.hover}; }
`;
const Heading = styled.div`
  display: flex; align-items: center; gap: 12px; min-width: 0; flex: 0 1 auto;
`;
const ViewTitle = styled.div`
  margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.025em;
  display: flex; align-items: center; gap: 8px; white-space: nowrap; flex: none;
  @media (max-width: 720px) { font-size: 16.5px; }
`;
const FolderChip = styled.div`
  display: flex; align-items: center; gap: 7px; min-width: 0;
  padding: 4px 10px; border-radius: ${t.radiusPill}; background: ${t.color.raised2};
  .ico { display: inline-flex; color: ${t.color.text3}; }
  .folder-name { font-size: 12.5px; font-weight: 650; color: ${t.color.text}; white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 720px) { display: none; }
`;
const End = styled.div`
  display: flex; align-items: center; gap: 6px; flex: 0 0 auto; margin-left: auto;
`;
