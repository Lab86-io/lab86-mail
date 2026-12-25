// The look of the app frame, kept for the next page load. The server draws the
// frame into the page (components/loading-ui/shell-frame.tsx), and a small
// script gives it the user's own palette, rail width, and view before the first
// paint. Without it the first paint has the default green, and the user's
// colors arrive with the shell.

import type { ClientState } from '@/lib/client-state';

/** `lab86-` makes sign-out remove it (lib/auth/sign-out-storage.ts). */
export const FRAME_LOOK_KEY = 'lab86-frame-v1';

/** The variables that `useApplyThemeExtras` sets on the root element. */
export const LOOK_VARIABLES = [
  '--accent-hue',
  '--accent-chroma',
  '--accent-2-hue',
  '--accent-2-chroma',
  '--accent-3-hue',
  '--accent-3-chroma',
  '--bg-hue',
  '--surface-tint',
  '--depth-spread',
  '--bg-wash-opacity',
  '--grain-opacity',
  '--grain-scale',
  '--font-display-choice',
] as const;

interface FrameLook {
  vars: Record<string, string>;
  /** The width of the rail in pixels, or 0 when only its icons show. */
  rail: number;
  /** The view that the next load opens. */
  view: string;
}

type LookState = Pick<ClientState, 'railOpen' | 'railWidth' | 'primaryView'>;

export function frameLook(state: LookState, style: Pick<CSSStyleDeclaration, 'getPropertyValue'>): FrameLook {
  const vars: Record<string, string> = {};
  for (const name of LOOK_VARIABLES) {
    const value = style.getPropertyValue(name).trim();
    if (value) vars[name] = value;
  }
  return { vars, rail: state.railOpen ? Math.round(state.railWidth) : 0, view: state.primaryView };
}

export function saveFrameLook(look: FrameLook, storage: Pick<Storage, 'setItem'> = window.localStorage) {
  try {
    storage.setItem(FRAME_LOOK_KEY, JSON.stringify(look));
  } catch {
    // Full or blocked storage: the next frame has the default look.
  }
}

/**
 * Runs in the page before the first paint. It is text and not a function,
 * because the build changes the text of a function. A link that names a view
 * wins over the saved view, so the frame then shows no shape of a surface.
 */
export const FRAME_LOOK_SCRIPT = `(function(){try{var l=JSON.parse(localStorage.getItem(${JSON.stringify(
  FRAME_LOOK_KEY,
)})),r=document.documentElement;r.dataset.frameView=location.search?"":l?l.view:"today";if(!l)return;for(var n in l.vars)if(/^--[a-z0-9-]+$/.test(n))r.style.setProperty(n,l.vars[n]);if(l.rail)r.style.setProperty("--frame-rail",l.rail+"px");else r.dataset.frameRail="icons"}catch(e){}})()`;
