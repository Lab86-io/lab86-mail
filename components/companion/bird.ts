// The companion: one small albatross. This file is the drawing, and the only
// place that holds its shape. The web (Companion.tsx) and SwiftUI draw the same
// paths, poses, and times, so keep the numbers here and copy them from here.
//
// It has the marks of a real albatross: a long heavy bill with a hook, a dark
// smudge over the eye that makes it look unimpressed, and very long wings.

export const BIRD_SIZE = { width: 66, height: 64 } as const;

/** All paths use absolute M, C, L, and Z commands in the 66 by 64 box. */
export const BIRD_PATHS = {
  body: 'M4 43.5C12 41 20 36 27 33C36 29.5 48.5 30.5 49.5 40C50.5 50 41 57 28.5 57C16.5 57 8.5 51.5 4 43.5Z',
  head: 'M23.5 38C26.5 33 25 28.5 24.6 22.5C24 13.5 30 7 38 7C46 7 51.6 12.6 51.4 20C51.2 27 48.4 31 49.4 40C44 47 28 46 23.5 38Z',
  bill: 'M49.6 13.8C53.6 15.4 57 15 60 15.4C63.8 16 65.4 19.4 64.8 23C64.5 25.4 63.4 27.2 61.8 28C62 25.8 61.2 24.8 59 24.6C55.6 24.4 52 25 49 24.4C50.6 21 50.6 17.2 49.6 13.8Z',
  mouth: 'M50.4 20.6C53.4 21.2 56.4 20.8 59.6 20.4',
  brow: 'M32.4 15.2C36.6 12.4 43.6 12.6 48.8 16.4C48.4 18 47 18.2 45 18C41 17.6 37.4 18.4 34.4 18.6C31.8 18.8 30.6 16.6 32.4 15.2Z',
  /** The closed eye of `done`. */
  eyeShut: 'M40.8 20.2C42 21.8 44.4 21.8 45.6 20.2',
  /** The folded wing, over the body. */
  wing: 'M0 39.5C9 36.5 19 32.5 29 33C38.5 33.5 42 38.5 38.5 43.5C34 50 22.5 50.5 12.5 46C15 45.4 17.4 44.4 19 43C12.5 43.8 5.5 42.6 0 39.5Z',
  /** The raised wings of flight, from the side: one over the body, one behind it. */
  wingNear:
    'M33 42C31 34 27 27 21 20C13 10.5 1 4 -13 -4C-11 5 -5 13 2 20.5C7 26 8.5 36 14 42.5C20 48.5 31 48 33 42Z',
  wingFar: 'M36 36C35 26 32 17 27 9C22 1 14 -7 3 -13C5.5 -4 9.5 5 14 13C18 20.5 18 30 24 37Z',
  feet: 'M22.5 56L22.5 61.5L29 61.5M33.5 56L33.5 61.5L40 61.5',
} as const;

export const BIRD_EYE = { cx: 43.2, cy: 20.4, rx: 2.1, ry: 2.4 } as const;

/** Where each part turns or grows. */
export const BIRD_PIVOTS = {
  neck: { x: 34, y: 36 },
  shoulder: { x: 33, y: 33 },
  /** The raised wings beat about this point. */
  wingRoot: { x: 24, y: 41 },
  keel: { x: 29, y: 57 },
} as const;

export const BIRD_LINE = {
  mouth: 1.1,
  eyeShut: 1.9,
  feet: 3,
} as const;

/** The outline sits under the fill, so half of it shows. It is heavier when the bird is small. */
export function birdOutline(size: number): number {
  if (size <= 22) return 6.6;
  if (size <= 36) return 5.8;
  return 4.6;
}

export type BirdPose = 'rest' | 'listen' | 'think' | 'done';

export interface BirdPoseSpec {
  /** The body, the head, and the folded wing move together: scale about 0,0, then move. */
  torso: { x: number; y: number; scale: number };
  /** Degrees about `neck`; a positive value points the bill down. */
  headTurn: number;
  /** 1 is folded over the body, 0 is gone. */
  folded: number;
  /** 0 is gone, 1 is fully raised. Both wings grow from `wingRoot`. */
  open: number;
  /** Feet show at 1. */
  feet: number;
  eye: 'open' | 'shut';
}

export const BIRD_POSES: Record<BirdPose, BirdPoseSpec> = {
  rest: { torso: { x: 0, y: 0, scale: 1 }, headTurn: 0, folded: 1, open: 0, feet: 0, eye: 'open' },
  listen: { torso: { x: 0, y: 0, scale: 1 }, headTurn: 10, folded: 1, open: 0, feet: 0, eye: 'open' },
  think: { torso: { x: 8, y: 13, scale: 0.82 }, headTurn: 0, folded: 0, open: 1, feet: 0, eye: 'open' },
  done: { torso: { x: 0, y: -1, scale: 1 }, headTurn: 0, folded: 1, open: 0, feet: 1, eye: 'shut' },
};

/** While the person types, the bill follows the text down to this many degrees. */
export const BIRD_LISTEN_MAX = 20;

/** The head angle of `listen` for how far the text has run, from 0 to 1. */
export function listenTurn(progress: number): number {
  const p = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
  return BIRD_POSES.listen.headTurn + (BIRD_LISTEN_MAX - BIRD_POSES.listen.headTurn) * p;
}

/** Times in milliseconds, distances in units of the 66 by 64 box, turns in degrees. */
export const BIRD_MOTION = {
  /** Between poses. Interruptible: always start from the current position. */
  pose: { ms: 420, curve: [0.3, 1.35, 0.5, 1] },
  /** rest: the body grows by `scale` from `keel`, and the head rises by `rise`. */
  breath: { ms: 4600, scale: 0.02, rise: 0.7 },
  /** rest and listen: one blink in each cycle. */
  blink: { every: 6400, ms: 170 },
  /** rest: it lifts its bill by `turn` and looks up one time in each cycle. The head never mirrors. */
  glance: { every: 27000, holdMs: 1100, turn: 11 },
  /** think: two beats of the wings, then a glide. A wing at height h, from 1
      (raised) to 0 (down), turns by `sweep` * (h - 1) degrees about `wingRoot` and
      has the scale 1 - `fold` * (1 - h), so it keeps its shape in each frame. The
      glide holds the wings at `hold`. The body goes up by `rise` on each beat and
      points its bill up by `turn`. */
  fly: { ms: 2400, sweep: 85, fold: 0.4, hold: 0.8, rise: 2.4, turn: 5 },
  /** done: it drops `drop`, flattens by `squash` on the water, and settles. Then the owner goes to rest. */
  land: { ms: 620, drop: 9, squash: 0.09, holdMs: 1900 },
} as const;
