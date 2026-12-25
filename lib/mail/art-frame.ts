import { WIDE_ART, type WideArt } from './art-wide';

/** The opening of the frame at its widest, as width divided by height. */
export const WIDEST_OPENING = 4.8;

/** True when the work fills the wide frame as one picture. */
export function suitsWideFrame(piece: { sourceUrl: string }): boolean {
  return Object.hasOwn(WIDE_ART, piece.sourceUrl);
}

/**
 * The vertical place of the crop, 0 (top) to 100 (bottom), for
 * `object-position`. A work with people keeps their heads in the opening, a
 * little above its middle, because the date lies on the lower edge.
 */
export function artFocus(work: WideArt | undefined): number {
  if (!work?.heads) return 50;
  const [top, bottom] = work.heads;
  const shown = Math.min(1, work.aspect / WIDEST_OPENING);
  if (shown === 1) return 50;
  const start = top - Math.max(0, shown - (bottom - top)) * 0.35;
  return Math.round(100 * Math.min(1, Math.max(0, start / (1 - shown))));
}
