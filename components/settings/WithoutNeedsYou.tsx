'use client';

import type { ReactNode } from 'react';
import { useNeedsYouSnapshot } from '@/components/needs-you/data';
import { NeedsYouGate } from '@/components/needs-you/NeedsYouGate';

function Hidden({ children }: { children: ReactNode }) {
  return useNeedsYouSnapshot()?.enabled ? null : children;
}

/** A setting that the Needs you card already has. It shows only while Needs you is off. */
export function WithoutNeedsYou({ children }: { children: ReactNode }) {
  return (
    <NeedsYouGate fallback={children}>
      <Hidden>{children}</Hidden>
    </NeedsYouGate>
  );
}
