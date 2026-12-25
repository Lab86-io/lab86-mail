import { createContext, useContext } from 'react';

// Where the chat can go from here. The frame measures the window, so a control
// never offers a page half that has no room.

export type ChatFrame = 'corner' | 'split' | 'full';

export interface FrameState {
  /** What the frame paints now. A split with no room paints as full. */
  now: ChatFrame;
  /** The window has room for the page and the chat. */
  splitFits: boolean;
}

export interface FrameMove {
  to: ChatFrame;
  label: string;
}

const SHRINK: FrameMove = { to: 'corner', label: 'Shrink to the corner' };
const FILL: FrameMove = { to: 'full', label: 'Fill the window' };

/** The two steps from here: one smaller, one larger. */
export function frameMoves({ now, splitFits }: FrameState): {
  shrink: FrameMove | null;
  grow: FrameMove | null;
} {
  if (now === 'split') return { shrink: SHRINK, grow: FILL };
  if (now === 'full')
    return {
      shrink: splitFits ? { to: 'split', label: 'Show the page beside the chat' } : SHRINK,
      grow: null,
    };
  return { shrink: null, grow: splitFits ? { to: 'split', label: 'Open beside the page' } : FILL };
}

export const AssistantFrameContext = createContext<FrameState | null>(null);

/** The frame around this chat. Without one, the requested place counts. */
export function useFrameState(requested: ChatFrame): FrameState {
  return useContext(AssistantFrameContext) ?? { now: requested, splitFits: true };
}
