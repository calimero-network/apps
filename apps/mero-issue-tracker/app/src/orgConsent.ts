import { workspaceConsent, type WorkspaceConsent } from '@calimero-apps/workspace';

import { APP_NAME, PRODUCT_NAME } from './config';

/** The workspace's organization-wide changes, on the node's consent page where the session is this frontend's. */
export const orgConsent: WorkspaceConsent = workspaceConsent({ appName: APP_NAME, productName: PRODUCT_NAME, place: 'workspace' });

export const { consentOptions, finishOrgConsent, installConsentDefaults } = orgConsent;
