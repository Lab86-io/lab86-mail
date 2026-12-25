'use client';

import { useEffect } from 'react';
import { useClientStore } from '@/lib/client-state';
import { frameLook, saveFrameLook } from '@/lib/shell/frame-look';
import { mayKeepOnDisk } from '@/lib/shell/last-seen';

/** Palette changes come many times a second while the user turns the wheel. */
const SAVE_DELAY_MS = 400;

/** Keeps the palette of the frame for the next page load. It draws nothing. */
export function KeepFrameLook() {
  useEffect(() => {
    let timer = 0;
    const save = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // A sign-out in another tab removed it. This tab must not write it again.
        if (mayKeepOnDisk()) saveFrameLook(frameLook(document.documentElement.style));
      }, SAVE_DELAY_MS);
    };
    save();
    const stop = useClientStore.subscribe(save);
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, []);
  return null;
}
