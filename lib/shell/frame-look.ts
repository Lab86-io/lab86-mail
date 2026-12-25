// The look of the app frame before its code arrives. The server draws the frame
// into the page (components/loading-ui/shell-frame.tsx), and a small script
// gives it the user's own palette, rail width, and view before the first paint.
// Without it the first paint has the default green, and the user's colors
// arrive with the shell. The rail and the view come from the saved app state.
// The palette is calculated by the app, so its result is kept here.

import { LEGACY_PRIMARY_VIEWS, PRIMARY_VIEWS } from '../shared/types';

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

/** Each name that a link or the saved state can hold, and the view that it opens (`migratePrimaryView`). */
const VIEW_NAMES = {
  ...LEGACY_PRIMARY_VIEWS,
  ...Object.fromEntries(PRIMARY_VIEWS.map((view) => [view, view])),
};

/**
 * Runs in the page before the first paint. It is text and not a function,
 * because the build changes the text of a function. The view is the one that
 * `firstSurface` (lib/shell/first-surface.ts) opens: a link wins over the saved
 * view, an old name opens its new view, and an unknown name counts as no name. A
 * view without its own shape gets the shape of a page with a list. Storage that
 * is blocked or damaged gives the default look, and still a view.
 */
export const FRAME_LOOK_SCRIPT = `(function(){
var r=document.documentElement,g=function(k){try{return JSON.parse(localStorage.getItem(k))||{}}catch(e){return{}}},s=g(${JSON.stringify(APP_STATE_KEY)}).state||{};
var m=${JSON.stringify(VIEW_NAMES)},w=function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:""};
var q=new URLSearchParams(location.search),v=q.get("work")||q.get("area")?"page":q.get("brief")?"today":w(q.get("view"))||w(s.primaryView)||"today";
r.dataset.frameView=v==="chat"?"today":/^(today|mail|calendar)$/.test(v)?v:"page";
if(s.railOpen===false)r.dataset.frameRail="icons";else if(s.railWidth>0)r.style.setProperty("--frame-rail",Math.round(s.railWidth)+"px");
var l=g(${JSON.stringify(FRAME_LOOK_KEY)});for(var n in l)if(/^--[a-z0-9-]+$/.test(n))r.style.setProperty(n,l[n])
})()`;
