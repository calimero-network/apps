// A titled panel of the open document: beside the editor from lg up, a
// right-hand sheet below it that Escape and the backdrop close.

import * as React from 'react';
import { X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

interface Props {
  title: string;
  sheet: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

export function SidePanel({ title, sheet, onClose, children }: Props) {
  const Title: React.ElementType = sheet ? DialogTitle : 'h2';
  const inner = (
    <>
      <div className="flex shrink-0 items-center justify-between border-b py-3 pl-4 pr-3">
        <Title className="text-[13px] font-semibold text-foreground">
          {title}
        </Title>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={`Close ${title.toLowerCase()}`}
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {children}
      </div>
    </>
  );
  if (!sheet) {
    return (
      <aside
        aria-label={title}
        className="flex h-full w-[300px] shrink-0 flex-col border-l bg-background"
      >
        {inner}
      </aside>
    );
  }
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="left-auto right-0 top-0 flex h-full max-h-none w-[300px] max-w-[85vw] translate-x-0 translate-y-0 flex-col rounded-none border-y-0 border-r-0 bg-background p-0 data-[state=open]:animate-in data-[state=open]:slide-in-from-right"
      >
        {inner}
      </DialogContent>
    </Dialog>
  );
}
