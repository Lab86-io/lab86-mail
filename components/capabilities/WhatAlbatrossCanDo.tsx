'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { CapabilityList } from '@/components/capabilities/CapabilityList';
import { prefetchCapabilities } from '@/components/capabilities/use-capabilities';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export const CAPABILITIES_TITLE = 'What Albatross can do';
export const CAPABILITIES_BLURB = 'Choose one to start it. Albatross asks you before it sends anything.';

/** One line to mount: a text button that opens the list. */
export function WhatAlbatrossCanDo({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const prefetch = () => prefetchCapabilities(client);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className={className}
          onPointerEnter={prefetch}
          onFocus={prefetch}
          data-capabilities-trigger=""
        >
          {CAPABILITIES_TITLE}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[min(44rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)] gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="px-6 pt-6 pb-5 text-left">
          <DialogTitle className="font-display text-[26px] font-normal leading-tight">
            {CAPABILITIES_TITLE}
          </DialogTitle>
          <DialogDescription className="text-[13px]">{CAPABILITIES_BLURB}</DialogDescription>
        </DialogHeader>
        <div className="scrollable min-h-0 overflow-y-auto overscroll-contain px-6 pb-6">
          <CapabilityList onStarted={() => setOpen(false)} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
