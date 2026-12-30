// A picture, as large as the window lets it be.

import { useEffect, useState } from 'react';
import { ViewerDialog, type ViewerProps } from './ViewerDialog';
import { sniffImageType } from '@/lib/images';

export function PictureDialog({ name, data, onDownload, onClose }: ViewerProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // The type comes from the bytes, so nothing else is ever shown as a picture.
    const type = sniffImageType(new Uint8Array(data)) ?? 'image/png';
    const made = URL.createObjectURL(new Blob([data], { type }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [data]);

  return (
    <ViewerDialog name={name} onDownload={onDownload} onClose={onClose}>
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-muted p-3">
        {failed ? (
          <p role="alert" className="text-sm text-muted-foreground">
            This picture can&apos;t be shown. Download it to open it on your device.
          </p>
        ) : (
          url && (
            <img src={url} alt={name} className="max-h-full max-w-full object-contain" onError={() => setFailed(true)} />
          )
        )}
      </div>
    </ViewerDialog>
  );
}
