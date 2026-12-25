'use client';

import { useEffect } from 'react';
import { useClientStore } from '@/lib/client-state';
import { frameLook, saveFrameLook } from '@/lib/shell/frame-look';

/** Palette changes come many times a second while the user turns the wheel. */
const SAVE_DELAY_MS = 400;

/** Keeps the look of the frame for the next page load. It draws nothing. */
export function KeepFrameLook() {
  useEffect(() => {
    let timer = 0;
    const save = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => saveFrameLook(frameLook(useClientStore.getState(), document.documentElement.style)),
        SAVE_DELAY_MS,
      );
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
