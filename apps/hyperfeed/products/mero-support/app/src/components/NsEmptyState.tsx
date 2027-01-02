import React from "react";
import styled from "styled-components";
import type { OtherOrg } from "@calimero-apps/connect";
import { CHECKING_RELEASE, ConnectExistingOrg } from "@calimero-apps/passkey";
import { SelectMenu } from '@calimero-apps/workspace';
import type { Organization } from "../workspaces";
import { tokens as t } from "../theme";
import { PRODUCT_NAME } from "../config";
import { LogoMark } from "./icons";
import ThemeToggle from "./ThemeToggle";
import { useSignOut } from "../auth/signOut";

interface Props {
  orgs: Organization[];
  onSelect: (id: string) => void;
  onCreate: () => void;
  /** The organization list failed: offer a retry, not a create that may duplicate. */
  failed?: boolean;
  onRetry?: () => void;
  /** "Connect to an existing organization": the account's other orgs, and adding this app to one. */
  loadOtherOrgs?: () => Promise<OtherOrg[]>;
  onConnect?: (org: OtherOrg) => Promise<void>;
  /** The release is still being read: connecting an existing organization waits for it. */
  releasePending?: boolean;
}

/** Full-pane welcome shown whenever no organization is open: the app mark, what
 *  happens next, and the create action, which makes the organization and its first
 *  desk in one go. Joining needs no button: an invitation link someone sent is
 *  opened, and the app offers it. When the account already has organizations with a
 *  desk it offers a picker instead of assuming the visitor has none yet. */
export default function NsEmptyState({
  orgs,
  onSelect,
  onCreate,
  failed = false,
  onRetry,
  loadOtherOrgs,
  onConnect,
  releasePending = false,
}: Props): React.ReactElement {
  const hasOrgs = orgs.length > 0;
  const signOut = useSignOut();
  return (
    <Wrap data-testid="ns-empty-state">
      {/* No sidebar here, so the theme switch and Log out sit in the corner. */}
      <Corner>
        <ThemeToggle />
        <button
          type="button"
          className="logout"
          data-testid="logout-btn"
          onClick={signOut}
        >
          Log out
        </button>
      </Corner>
      <Panel>
        <span className="mark">
          <LogoMark />
        </span>
        <h1>Welcome to {PRODUCT_NAME}</h1>
        {failed && !hasOrgs ? (
          <p data-testid="ns-list-failed">
            Your help desks could not be loaded. Try again before creating one,
            so you do not end up with a second copy of a desk you have.
          </p>
        ) : hasOrgs ? (
          <>
            <p>
              Open one of your help desks, or create a new one. To join
              someone else's, open the invitation link they sent you.
            </p>
            <SelectMenu
              className="pick"
              testId="ns-empty-select"
              ariaLabel="Select a help desk"
              placeholder="Select a help desk"
              value=""
              options={orgs.map((n) => ({
                value: n.orgId,
                label: n.name || n.orgId.slice(0, 8),
              }))}
              onChange={(v) => {
                if (v) onSelect(v);
              }}
            />
          </>
        ) : (
          <>
            <p>
              Create your help desk: an organization for your team and a desk that
              answers your customers, with a chat widget for your website. To join
              someone else's, open the invitation link they sent you.
            </p>
            <ul className="steps" data-testid="welcome-steps">
              <li><b>1</b>Name your organization and yourself</li>
              <li><b>2</b>Approve it with your passkey</li>
              <li><b>3</b>Your desk opens, ready for the widget</li>
            </ul>
          </>
        )}
        <div className="row">
          {failed && !hasOrgs ? (
            <button
              className="primary"
              data-testid="ns-retry-btn"
              onClick={onRetry}
            >
              Try again
            </button>
          ) : (
            <button
              className="primary"
              data-testid="ns-create-btn"
              onClick={onCreate}
            >
              Create your help desk
            </button>
          )}
        </div>
        {loadOtherOrgs && onConnect && !failed && (
          <div className="connect">
            {releasePending ? (
              <p data-testid="release-checking">{CHECKING_RELEASE}</p>
            ) : (
              <ConnectExistingOrg appName={PRODUCT_NAME} load={loadOtherOrgs} onConnect={onConnect} />
            )}
          </div>
        )}
      </Panel>
    </Wrap>
  );
}

const Wrap = styled.div`
  flex: 1;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: transparent;
  color: ${t.color.text};
  font-family: ${t.font.sans};
`;
const Corner = styled.div`
  position: fixed;
  top: 16px;
  right: 16px;
  display: flex;
  align-items: center;
  gap: 6px;
  .logout {
    font-family: inherit;
    font-size: 13px;
    font-weight: 600;
    padding: 9px 16px;
    cursor: pointer;
    border-radius: ${t.radiusControl};
    color: ${t.color.text};
    background: ${t.color.raised};
    border: 1px solid ${t.color.border};
    &:hover {
      background: ${t.color.raised2};
    }
  }
`;
const Panel = styled.div`
  max-width: 460px;
  width: 100%;
  text-align: center;
  padding: 44px 36px;
  background: ${t.color.glass};
  -webkit-backdrop-filter: ${t.blur};
  backdrop-filter: ${t.blur};
  border: 1px solid ${t.color.edge};
  border-radius: 14px;
  box-shadow: ${t.shadow};
  @media (max-width: 720px) {
    padding: 32px 22px;
  }
  .mark {
    display: inline-grid;
    place-items: center;
    width: 46px;
    height: 46px;
    margin-bottom: 18px;
    border-radius: 8px;
    background: ${t.color.accentDim};
    border: 1px solid ${t.color.accentBorder};
    color: ${t.color.accentText};
  }
  h1 {
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.035em;
    margin: 0 0 10px;
  }
  p {
    font-size: 13.5px;
    color: ${t.color.text2};
    margin: 0 0 26px;
    line-height: 1.6;
  }
  .pick {
    display: flex;
    width: 100%;
    margin: -12px 0 26px;
  }
  .pick > button {
    width: 100%;
    padding: 10px 12px;
    border-radius: ${t.radius};
    font-size: 13px;
    font-weight: 600;
  }
  .pick [role="listbox"] {
    text-align: left;
    font-weight: 500;
  }
  .row {
    display: flex;
    gap: 10px;
    justify-content: center;
    flex-wrap: wrap;
  }
  .row button {
    font-family: inherit;
    border-radius: ${t.radiusControl};
    font-size: 13.5px;
    font-weight: 600;
    min-height: 42px;
    padding: 0 20px;
    cursor: pointer;
  }
  .connect {
    margin-top: 18px;
  }
  .steps {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    text-align: left;
    margin: -8px 0 26px;
    padding: 14px 16px;
    border-radius: ${t.radius};
    background: ${t.color.raised2};
    border: 1px solid ${t.color.border};
    font-size: 13px;
    color: ${t.color.text2};
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .steps b {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    font-size: 11px;
    color: ${t.color.accentText};
    background: ${t.color.accentDim};
  }
  .primary {
    background: ${t.color.accent};
    color: ${t.color.onAccent};
    border: 1px solid transparent;
    &:hover {
      background: ${t.color.accentHover};
    }
  }
`;
