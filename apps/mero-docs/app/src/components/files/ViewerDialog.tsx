// The frame of an open file or link: its name, how to download a file and how to leave.

import type { ReactNode } from 'react';
import { Download, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

export interface ViewerProps {
  name: string;
  data: ArrayBuffer;
  onDownload: () => void;
  onClose: () => void;
}

export function ViewerDialog({
  name,
  about,
  onDownload,
  onClose,
  children,
}: Omit<ViewerProps, 'data' | 'onDownload'> & { about?: string; onDownload?: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[92vh] max-h-[92vh] max-w-5xl flex-col overflow-hidden p-0"
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm">{name}</DialogTitle>
          {about && <span className="shrink-0 text-xs text-muted-foreground">{about}</span>}
          {onDownload && (
            <Button variant="outline" size="sm" onClick={onDownload}>
              <Download aria-hidden />
              Download
            </Button>
          )}
          <Button variant="ghost" size="sm" className="px-2" aria-label="Close" onClick={onClose}>
            <X aria-hidden />
          </Button>
        </div>
        {children}
      </DialogContent>
    </Dialog>
  );
}
