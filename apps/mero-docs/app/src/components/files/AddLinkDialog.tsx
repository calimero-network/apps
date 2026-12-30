// Adds a link to a folder: its address, and a name if the person gives one.

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { typedLink } from '@/lib/embeds';

const MAX_NAME = 255; // the contract's MAX_FILE_NAME_LEN
const NOT_A_LINK = 'Enter a web address, such as https://example.com.';
export const LINK_FAILED = "Couldn't add the link. Try again.";

interface Props {
  onAdd: (url: string, name: string) => Promise<void>;
  onClose: () => void;
}

export function AddLinkDialog({ onAdd, onClose }: Props) {
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const submit = async () => {
    const url = typedLink(address);
    if (!url) return setError(NOT_A_LINK);
    setBusy(true);
    try {
      await onAdd(url, name.trim());
      onClose();
    } catch (cause) {
      console.warn('[files] link not added', cause);
      setError(LINK_FAILED);
      setBusy(false);
    }
  };
  const label = 'mb-1.5 block text-xs font-medium text-muted-foreground';

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-sm">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogTitle className="mb-4 text-[15px] tracking-[-0.01em]">Add link</DialogTitle>
          <label htmlFor={`${id}-address`} className={label}>
            Address
          </label>
          <Input
            id={`${id}-address`}
            autoFocus
            inputMode="url"
            placeholder="https://"
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${id}-note`}
          />
          <p
            id={`${id}-note`}
            role={error ? 'alert' : undefined}
            className={`mb-3 mt-1.5 text-xs ${error ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {error ?? 'A link copied in Hyperfeed Sheets or Design shows it live to everyone who can open this folder.'}
          </p>
          <label htmlFor={`${id}-name`} className={label}>
            Name (optional)
          </label>
          <Input id={`${id}-name`} maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)} />
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy || !address.trim()}>
              Add link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
