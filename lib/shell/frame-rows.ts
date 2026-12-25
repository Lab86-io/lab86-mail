// The rows that Home or the Inbox showed last, in the page before its code
// arrives. The surface keeps a few rows of plain text (hooks/use-frame-rows.ts).
// A small script in the page puts them in the shape of the list before the first
// paint, so a reload starts with words and not with bars.
//
// The rows are a copy like each other last content (lib/shell/last-seen.ts):
// one user, seven days, no code, and sign-out removes them.

import { APP_STATE_KEY } from './frame-look';
import { LAST_SEEN_OWNER_KEY } from './last-seen';
import { mayHoldSecret } from './last-seen-rules';

export type FrameView = 'today' | 'mail';

/** One row, in the words that the reader saw. */
export interface FrameRow {
  lead: string;
  text: string;
  /** The preview after the subject. */
  more?: string;
  /** The time, and the heading above the row. They are true on the same day only. */
  side?: string;
  head?: string;
  unread?: boolean;
  /** The mail thread that the row opens. */
  account?: string;
  threadId?: string;
}

const FRAME_ROW_LIMIT = 12;
const MAX_TEXT = 160;
const MAX_AGE_MS = 7 * 24 * 3_600_000;

export const frameRowsKey = (view: FrameView, list = '') => `frame:${view}${list && `:${list}`}`;

/**
 * The mail list that a page load opens. Each list has its own copy, so a reload
 * inside a search or a category never shows the rows of another list. The page
 * script makes the same name from the saved state of the app.
 */
export const mailFrameList = (state: {
  account?: string | null;
  smartCategory?: string | null;
  query?: string | null;
}) => [state.account, state.smartCategory, state.query].map((part) => part || '').join(':');

/** The rows without a code. A row that can hold one leaves the list, a preview leaves alone. */
export function frameRowsForDisk(rows: readonly FrameRow[]): FrameRow[] | null {
  const kept = rows
    .filter((row) => row.text && !mayHoldSecret(row.lead, row.text))
    .slice(0, FRAME_ROW_LIMIT)
    .map(({ more, ...row }) => ({
      ...row,
      text: row.text.slice(0, MAX_TEXT),
      ...(more && !mayHoldSecret(more) && { more: more.slice(0, MAX_TEXT) }),
    }));
  return kept.length ? kept : null;
}

const OPEN_EVENT = 'albatross-frame-open';

interface FrameWindow extends Window {
  __albatrossFill?: (root: Element) => void;
  __albatrossOpen?: string;
}

/** A ref for a list shape: the same words again when React draws the shape again. */
export function fillFrameRows(root: Element | null) {
  if (root && typeof window !== 'undefined') (window as FrameWindow).__albatrossFill?.(root);
}

/** A tap on a row before the app runs is kept. The app opens that thread when it arrives. */
export function onFrameOpen(open: (account: string, threadId: string) => void): () => void {
  const target = window as FrameWindow;
  const take = () => {
    const kept = target.__albatrossOpen;
    if (!kept) return;
    target.__albatrossOpen = undefined;
    const [account, threadId] = JSON.parse(kept) as [string, string];
    open(account, threadId);
  };
  take();
  target.addEventListener(OPEN_EVENT, take);
  return () => target.removeEventListener(OPEN_EVENT, take);
}

/**
 * The script after the frame. `userId` is the user that the server verified for
 * this page load: the rows of another user never show. The words go in as text,
 * never as HTML. When another tab signs out, the words and a kept tap go away at
 * once. It is text and not a function, because the build changes the text of a
 * function.
 */
export function frameRowsScript(userId: string | null | undefined): string {
  if (!userId) return '';
  const owner = JSON.stringify(userId).replace(/</g, '\\u003c');
  return `(function(u){
var w=window,d=document,each=function(q,f){d.querySelectorAll(q).forEach(f)},fill=w.__albatrossFill=function(root){try{
var v=root.getAttribute("data-frame-rows"),s=v==="mail"&&(JSON.parse(localStorage.getItem(${JSON.stringify(APP_STATE_KEY)})||"{}").state||{});
if(s)v+=":"+[s.account,s.smartCategory,s.query].map(function(p){return p||""}).join(":");
var r=JSON.parse(localStorage.getItem("lab86-seen-v1:frame:"+v)||"null");
if(!r||r.owner!==u||!(Date.now()-r.savedAt<${MAX_AGE_MS})||!r.value||!r.value.length)return;
var today=new Date(r.savedAt).toDateString()===new Date().toDateString(),slots=root.querySelectorAll("[data-frame-row]");
for(var i=0;i<slots.length&&i<r.value.length;i++){(function(el,row){
["lead","text","more","side","head"].forEach(function(n){var s=el.querySelector('[data-word="'+n+'"]');
if(s)s.textContent=(n==="side"||n==="head")&&!today?"":row[n]||""});
if(row.head)el.setAttribute("data-headed","");
if(row.unread)el.setAttribute("data-unread","");
if(row.account&&row.threadId){var o=JSON.stringify([row.account,row.threadId]);el.setAttribute("data-open",o);if(w.__albatrossOpen===o)el.setAttribute("data-pressed","")}
el.setAttribute("data-filled","")})(slots[i],r.value[i])}
root.setAttribute("data-filled","")
}catch(e){}};
each("[data-frame-rows]",fill);
w.addEventListener("storage",function(e){if(e.key!==null&&e.key!=="${LAST_SEEN_OWNER_KEY}"||e.newValue===u)return;
w.__albatrossOpen=undefined;each("[data-frame-rows] [data-word]",function(n){n.textContent=""});
each("[data-frame-rows],[data-frame-rows] [data-frame-row]",function(n){["filled","open","headed","unread","pressed"].forEach(function(a){n.removeAttribute("data-"+a)})})});
d.addEventListener("click",function(e){var el=e.target.closest&&e.target.closest("[data-frame-rows] [data-open]");if(!el)return;
each("[data-pressed]",function(p){p.removeAttribute("data-pressed")});
el.setAttribute("data-pressed","");w.__albatrossOpen=el.getAttribute("data-open");w.dispatchEvent(new Event("${OPEN_EVENT}"))})
})(${owner})`;
}
