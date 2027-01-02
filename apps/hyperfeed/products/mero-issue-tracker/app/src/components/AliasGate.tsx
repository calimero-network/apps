import { AliasGate as Gate, type AliasGateProps } from '@calimero-apps/workspace';

/** "Your name in this workspace", asked once per organization. */
export default function AliasGate(props: AliasGateProps) {
  return (
    <Gate
      {...props}
      place="workspace"
      hint="in every project of this workspace. You can change it later on the Members page."
      markerPrefix="issue-tracker:alias-set:"
    />
  );
}
