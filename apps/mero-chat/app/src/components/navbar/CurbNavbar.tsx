import styled from "styled-components";
import type { ActiveChat } from "../../types/Common";
import DetailsDropdown from "./DetailsDropdown";
import ChannelDetailsPopup from "../popups/ChannelDetailsPopup";
import UsersButtonGroup from "./UsersButtonGroup";
import { useState } from "react";
import type { UserId } from "../../api/clientApi";
import SettingsIcon from "./SettingsIcon";
import AdminIcon from "./AdminIcon";
import GroupInviteIcon from "./GroupInviteIcon";
import { WebSocketStatus } from "../WebSocketStatus";
import ThemeToggle from "./ThemeToggle";
import InstallButton from "./InstallButton";
import { NodeShield } from "@calimero-apps/passkey";
import ChatAppIcon from "/icons/icon-96x96.png";

const NavigationBar = styled.div<{ $isSidebarOpen: boolean }>`
  display: flex;
  justify-content: space-between;
  align-items: center;
  background-color: var(--glass-surface);
  /* No backdrop-filter: it would make this the containing block for the
     position: fixed modals rendered inside it. Nothing sharp scrolls under
     the frame, only the soft fields, so the translucent fill reads the same. */
  border: 1px solid var(--glass-edge);
  box-shadow: var(--glass-shadow);
  padding-left: 0.375rem;
  padding-right: 0.75rem;
  @media (min-width: 1025px) {
    position: relative;
    z-index: 30;
    margin: 12px 16px 0;
    border-radius: 14px;
  }
  @media (max-width: 1024px) {
    ${(props) => (props.$isSidebarOpen ? "display: none;" : "display: flex;")}
    position: fixed;
    left: 0;
    right: 0;
    z-index: 1000;
    /* Messages scroll under it here, so it is solid. */
    background-color: var(--glass-surface-solid);
    border-width: 0 0 1px;
    border-color: var(--glass-line);
  }
`;

const AppMark = styled.img`
  display: block;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  box-shadow: 0 0 0 1px var(--glass-line);
`;

const AppName = styled.strong`
  color: var(--glass-ink);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1;
  white-space: nowrap;
  @media (min-width: 1025px) {
    padding-right: 1rem;
  }
  @media (max-width: 1024px) {
    span {
      display: none;
    }
  }
`;

const VerticalSeparatorFull = styled.div`
  width: 1px;
  height: 32px;
  background-color: var(--glass-line-strong);
  @media (max-width: 1024px) {
    display: none;
  }
}
`;

export const OrgNameContainer = styled.div<{ $isMobile: boolean }>`
  color: var(--glass-muted);
  font-family: var(--glass-font);
  font-size: 14px;
  font-style: normal;
  font-weight: 500;
  line-height: 120%;
  padding-left: 0.75rem;
  padding-right: 4rem;
  padding-top: 0.75rem;
  padding-bottom: 0.75rem;
  display: flex;
  justify-content: center;
  align-items: center;
  border-left: 1px solid var(--glass-line-strong);
  @media (max-width: 1024px) {
    display: ${(props) => (props.$isMobile ? "flex" : "none")};
  }
}
`;

const ItemsContainer = styled.div<{ $align: boolean }>`
  display: flex;
  min-width: 0;
  ${(props) => props.$align && "align-items: center;"}
`;

/* The member avatars are a shortcut to the channel's details, which the
   channel name also opens; on a phone they give their room to the controls. */
const MembersSlot = styled(ItemsContainer)`
  @media (max-width: 560px) {
    display: none;
  }
`;

const LogoContainer = styled.div<{ $isMobile: boolean; justify?: boolean }>`
  display: flex;
  gap: 0.625rem;
  padding: 0 1rem 0 0.75rem;
  @media (max-width: 1024px) {
      display: ${(props) => (props.$isMobile ? "flex" : "none")};
    }
  }
  align-items: center;
  ${(props) => props.justify && "justify-content: center;"}
`;

const BackIcon = styled.svg`
  fill: var(--glass-accent);
  display: none;
  @media (max-width: 1024px) {
    display: flex;
  }
  maring-right: 14px;
`;

const IconWrapper = styled.div`
  padding: 6px;
  display: none;
  justify-content: center;
  align-items: center;
  margin-right: 8px;
  @media (max-width: 1024px) {
    display: flex;
  }
`;

const FlexContainer = styled.div`
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-shrink: 0;
  @media (max-width: 1024px) {
    gap: 0.125rem;
  }
`;

const SearchButton = styled.button<{ $active: boolean }>`
  border: none;
  background: ${(props) =>
    props.$active ? "color-mix(in srgb, var(--glass-accent) 12%, transparent)" : "transparent"};
  color: ${(props) => (props.$active ? "var(--glass-accent)" : "var(--glass-ink-2)")};
  width: 36px;
  height: 36px;
  border-radius: var(--glass-radius-control);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  fill: var(--glass-muted);
  cursor: pointer;
  transition:
    color 0.2s ease,
    background 0.2s ease;
  &:hover {
    color: var(--glass-ink);
    fill: var(--glass-ink);
    background-color: color-mix(in srgb, var(--glass-ink) 10%, transparent);
  }
    transition: background-color 0.2s;
`;

const SearchIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="18"
    height="18"
    viewBox="0 0 18 18"
  >
    <path d="M12.5 11h-.79l-.28-.27a6 6 0 1 0-.71.71l.27.28v.79l4.25 4.24L16.74 15.5 12.5 11zm-5.5 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z" />
  </svg>
);

export const CurbLogo = ({ isMobile }: { isMobile: boolean }) => {
  return (
    <LogoContainer $isMobile={isMobile} role="banner">
      <AppMark src={ChatAppIcon} alt="Hyperfeed Chat logo" />
      <AppName><span>Hyperfeed </span>Chat</AppName>
    </LogoContainer>
  );
};

const BackIconContainer = ({ onClick }: { onClick: () => void }) => {
  return (
    <IconWrapper
      onClick={onClick}
      role="button"
      aria-label="Toggle sidebar"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <BackIcon
        xmlns="http://www.w3.org/2000/svg"
        width="16"
        height="16"
        fill="var(--glass-ink)"
        className="bi bi-chevron-left"
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <path
          fillRule="evenodd"
          d="M11.354 1.646a.5.5 0 0 1 0 .708L5.707 8l5.647 5.646a.5.5 0 0 1-.708.708l-6-6a.5.5 0 0 1 0-.708l6-6a.5.5 0 0 1 .708 0z"
        />
      </BackIcon>
    </IconWrapper>
  );
};

interface CurbNavbarProps {
  activeChat: ActiveChat | null;
  isSidebarOpen: boolean;
  setIsSidebarOpen: (isOpen: boolean) => void;
  isOpenSearchChannel: boolean;
  setIsOpenSearchChannel: () => void;
  channelUserList: Map<string, string>;
  nonInvitedUserList: UserId[];
  reFetchChannelMembers: () => void;
  setActiveChat: (chat: ActiveChat | null) => void;
  fetchChannels: () => void;
  onChannelLeft?: (contextId: string) => void;
  getSubgroupForContext?: (contextId: string) => string | undefined;
  wsIsSubscribed?: boolean;
  wsContextId?: string | null;
  wsSubscriptionCount?: number;
  onToggleSearchOverlay: () => void;
  isSearchOverlayOpen: boolean;
}

export default function CurbNavbar({
  activeChat,
  isSidebarOpen,
  setIsSidebarOpen,
  isOpenSearchChannel,
  channelUserList,
  nonInvitedUserList,
  reFetchChannelMembers,
  setActiveChat,
  fetchChannels,
  onChannelLeft,
  getSubgroupForContext,
  wsIsSubscribed = false,
  wsContextId = null,
  wsSubscriptionCount = 0,
  onToggleSearchOverlay,
  isSearchOverlayOpen,
}: CurbNavbarProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <NavigationBar
      $isSidebarOpen={isSidebarOpen}
      role="navigation"
      aria-label="Main navigation"
    >
      <ItemsContainer $align={true}>
        <>
          <CurbLogo isMobile={false} />
        </>
        <VerticalSeparatorFull />
        <BackIconContainer
          onClick={() => {
            setIsSidebarOpen(!isSidebarOpen);
          }}
        />
        {activeChat && (
          <DetailsDropdown
            activeChat={activeChat}
            isOpenSearchChannel={isOpenSearchChannel}
            channelUserList={channelUserList}
            nonInvitedUserList={nonInvitedUserList}
            reFetchChannelMembers={reFetchChannelMembers}
            setActiveChat={setActiveChat}
            fetchChannels={fetchChannels}
            onChannelLeft={onChannelLeft}
            getSubgroupForContext={getSubgroupForContext}
          />
        )}
      </ItemsContainer>
      <FlexContainer>
        {activeChat &&
          activeChat?.type === "channel" &&
          channelUserList.size > 0 && (
            <MembersSlot $align={false}>
              <ChannelDetailsPopup
                toggle={
                  <div data-testid="channel-details">
                    <UsersButtonGroup
                      channelUserList={channelUserList}
                      openMemberList={() => {}}
                    />
                  </div>
                }
                chat={activeChat}
                channelUserList={channelUserList}
                nonInvitedUserList={nonInvitedUserList}
                isOpen={isOpen}
                setIsOpen={setIsOpen}
                selectedTabIndex={0}
                reFetchChannelMembers={reFetchChannelMembers}
                setActiveChat={setActiveChat}
                fetchChannels={fetchChannels}
                onChannelLeft={onChannelLeft}
                getSubgroupForContext={getSubgroupForContext}
              />
            </MembersSlot>
          )}
        <WebSocketStatus
          isSubscribed={wsIsSubscribed}
          contextId={wsContextId}
          subscriptionCount={wsSubscriptionCount}
        />
        <SearchButton
          type="button"
          onClick={onToggleSearchOverlay}
          aria-label="Toggle message search"
          $active={isSearchOverlayOpen}
        >
          <SearchIcon />
        </SearchButton>
        <GroupInviteIcon />
        <AdminIcon />
        <InstallButton />
        <NodeShield compactBelow={1240} />
        <ThemeToggle />
        <SettingsIcon />
      </FlexContainer>
    </NavigationBar>
  );
}
