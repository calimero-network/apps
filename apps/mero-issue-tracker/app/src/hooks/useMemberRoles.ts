import { useMemberRoles as useRoles, type UseMemberRolesInput } from '@calimero-apps/workspace';

import { orgConsent } from '../orgConsent';
import { removeFromWorkspace } from '../workspaces';

const WRITES = { consent: orgConsent, removeFromWorkspace };

/** Roles and capabilities in the active workspace, and the Members page's writes. */
export const useMemberRoles = (input: UseMemberRolesInput) => useRoles(input, WRITES);
