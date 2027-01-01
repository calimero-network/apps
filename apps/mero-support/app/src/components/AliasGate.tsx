import { AliasGate as Gate, type AliasGateProps } from '@calimero-apps/workspace';

/** "Your name in this help desk", asked once per organization. */
export default function AliasGate(props: AliasGateProps) {
  return (
    <Gate
      {...props}
      place="help desk"
      hint="and customers see it on your replies. You can change it later in Settings."
      markerPrefix="support:name-set:"
    />
  );
}
