import second from './second.json';
import third from './third.json';
import type { EvalWorld } from './types';
import { EVAL_WORLDS } from './worlds';

// The three sets of mornings (docs/recommendations.md).
//
// `written`: five mornings by hand, one for each known defect.
// `second` and `third`: four mornings each, that another model wrote from the
// item format alone, without sight of the rules. The rules were frozen, and
// each set was scored once, before anyone read a miss. Those first readings
// are the honest numbers. The rules changed after them, so no set is unseen
// now: to measure the next change, write a new set first.

function fromJson(data: unknown): EvalWorld[] {
  return (data as EvalWorld[]).map((world) => ({
    ...world,
    items: world.items.map((item) => {
      const { reason, ...expect } = item.expect as { reason?: string[] };
      const words = reason?.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      return { ...item, expect: { ...expect, ...(words ? { reason: new RegExp(words, 'i') } : {}) } };
    }),
  })) as EvalWorld[];
}

export const EVAL_SETS: Record<string, EvalWorld[]> = {
  written: EVAL_WORLDS,
  second: fromJson(second),
  third: fromJson(third),
};
