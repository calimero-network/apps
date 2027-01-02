import { useState } from "react";
import SettingsPopup from "../popups/SettingsPopup";
import { styled } from "styled-components";

const SettingsIconWrapper = styled.button`
  cursor: pointer;
  border: none;
  background: transparent;
  fill: none;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  border-radius: var(--glass-radius-control);
  stroke: var(--glass-muted);
  padding: 0.375rem;
  width: 36px;
  height: 36px;
  justify-content: center;
  transition: all 0.15s ease;
  &:hover {
    background-color: color-mix(in srgb, var(--glass-accent) 8%, transparent);
    stroke: var(--glass-accent);
  }
`;

export default function SettingsIcon() {
  const [isOpen, setIsOpen] = useState(false);

  const settingsIcon = (
    <SettingsIconWrapper type="button" aria-label="Settings">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </SettingsIconWrapper>
  );

  return (
    <SettingsPopup
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      toggle={settingsIcon}
    />
  );
}
