// The look of the app frame before its code arrives. The server draws the frame
// into the page (components/loading-ui/shell-frame.tsx), and a small script
// gives it the user's own palette, rail width, and view before the first paint.
// Without it the first paint has the default green, and the user's colors
// arrive with the shell. The rail and the view come from the saved app state.
// The palette is calculated by the app, so its result is kept here.

/** The key of lib/client-state.ts, which is a client module that the server page cannot read. */
export const APP_STATE_KEY = 'lab86-mail-ui';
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

type FrameLook = Record<string, string>;

export function frameLook(style: Pick<CSSStyleDeclaration, 'getPropertyValue'>): FrameLook {
  const look: FrameLook = {};
  for (const name of LOOK_VARIABLES) {
    const value = style.getPropertyValue(name).trim();
    if (value) look[name] = value;
  }
  return look;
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
export const FRAME_LOOK_SCRIPT = `(function(){try{var r=document.documentElement,d=r.dataset,g=function(k){return JSON.parse(localStorage.getItem(k))||{}},s=g(${JSON.stringify(
  APP_STATE_KEY,
)}).state||{},v=s.primaryView||"today";d.frameView=location.search?"":v==="chat"?"today":v;if(s.railOpen===false)d.frameRail="icons";else if(s.railWidth>0)r.style.setProperty("--frame-rail",Math.round(s.railWidth)+"px");var l=g(${JSON.stringify(
  FRAME_LOOK_KEY,
)});for(var n in l)if(/^--[a-z0-9-]+$/.test(n))r.style.setProperty(n,l[n])}catch(e){}})()`;
