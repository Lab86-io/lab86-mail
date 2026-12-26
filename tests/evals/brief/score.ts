import type { ObligationView } from '../../../lib/obligations/contract';
import { groupNeedsYou } from '../../../lib/obligations/groups';
import { homeQueue, todayRows } from '../../../lib/obligations/today-page';
import type { WorldReading } from './harness';
import { type EvalItem, TIMEZONE } from './types';

// The score of one reading of Home against what a good chief of staff picks.
// Every part is a count of right answers, so a change shows where it helps.

export interface Tally {
  right: number;
  of: number;
}

export const PARTS = ['place', 'precision', 'recall', 'order', 'reason', 'due', 'step'] as const;
export type Part = (typeof PARTS)[number];

/** How much each part counts, out of 100. */
export const WEIGHTS: Record<Part, number> = {
  place: 20,
  precision: 15,
  recall: 20,
  order: 15,
  reason: 12,
  due: 10,
  step: 8,
};

export interface Miss {
  world: string;
  item: string;
  part: Part;
  about: string;
  got: string;
  wanted: string;
}

export interface WorldScore {
  world: string;
  parts: Record<Part, Tally>;
  misses: Miss[];
  /** Parts that the world asks for, and that no Home row was there to answer. They count as zero. */
  unanswered: Part[];
  /** A quote or an event name that the source does not hold. Must be empty. */
  ungrounded: string[];
  unstatedDues: string[];
  /** The Home rows, in order: the item, its words, and its reason. */
  home: Array<{ item: string; what: string; why: string; due: string; step: string; joined: string[] }>;
}

interface HomeRow {
  lead: ObligationView;
  item: EvalItem | undefined;
  /** The other eval items that this row answers for. */
  joined: string[];
}

function homeRows(reading: WorldReading): { rows: HomeRow[]; joinedAnywhere: Map<string, string> } {
  const { snapshot, now } = reading;
  const page = todayRows(groupNeedsYou(snapshot.items, [], now, snapshot.timezone));
  // The last step of the page: it puts the urgent rows first.
  const queue = homeQueue(page.rows, []) as typeof page.rows;
  const byId = new Map(snapshot.items.map((view) => [view.id, view]));
  const rows: HomeRow[] = [];
  const joinedAnywhere = new Map<string, string>();
  for (const row of queue) {
    if (row.entry.type !== 'obligation') continue;
    const lead = row.entry.obligation;
    const item = reading.itemOf(lead);
    const related = [...row.others.map((view) => view.id), ...(lead.recommendation?.related ?? [])];
    const joined = [
      ...new Set(
        related.flatMap((id) => {
          const view = byId.get(id);
          const found = view && reading.itemOf(view);
          return found && found.id !== item?.id ? [found.id] : [];
        }),
      ),
    ];
    for (const id of joined) joinedAnywhere.set(id, item?.id ?? '');
    rows.push({ lead, item, joined });
  }
  // An item that another open item answers for, away from Home.
  for (const view of snapshot.items) {
    const lead = reading.itemOf(view);
    for (const id of view.recommendation?.related ?? []) {
      const other = byId.get(id);
      const found = other && reading.itemOf(other);
      if (found && lead && found.id !== lead.id && !joinedAnywhere.has(found.id))
        joinedAnywhere.set(found.id, lead.id);
    }
  }
  return { rows, joinedAnywhere };
}

const isOpen = (view: ObligationView) => view.state === 'open';

function localStamp(at: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE, dateStyle: 'short', timeStyle: 'short' })
    .format(new Date(at))
    .replace(' ', 'T');
}

/** The due time that the row shows: the time in the ledger, or the day of the due word. */
function shownDue(view: ObligationView, now: number): string | null {
  const at = view.recommendation ? view.recommendation.due?.at : view.dueAt;
  if (at !== undefined) return localStamp(at);
  if (!view.recommendation && view.due === 'today') return localStamp(now).slice(0, 10);
  return null;
}

function dueRight(shown: string | null, expected: string | null | Array<string | null> | undefined) {
  if (expected === undefined) return true;
  const options = Array.isArray(expected) ? expected : [expected];
  return options.some((option) => (option === null ? shown === null : (shown ?? '').startsWith(option)));
}

/** The first step of a row. Before the recommendations, the first button of the row told it. */
function shownStep(view: ObligationView): string {
  if (view.recommendation) return view.recommendation.step.kind;
  if (view.kind === 'rsvp') return 'rsvp';
  if (view.kind === 'code') return 'copy_code';
  if (view.kind === 'prepare') return 'delegate';
  if (view.kind === 'reply' && view.source === 'mail') return 'reply';
  if (view.threadId) return 'open_thread';
  return view.url ? 'open_link' : 'none';
}

const words = (view: ObligationView) => ({
  what: view.recommendation?.what ?? view.title,
  why: view.recommendation ? (view.recommendation.why ?? '') : (view.why ?? ''),
});

const plain = (text: string) =>
  text.replace(/\s+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim().toLowerCase();

/**
 * Every cited fact must be in a source of the world, word for word. A quote
 * of a mail must be in the message that the fact names, not only in the thread.
 */
function ungroundedFacts(reading: WorldReading): string[] {
  const bad: string[] = [];
  const events = reading.world.items.filter((item) => item.source.type === 'event');
  for (const view of reading.snapshot.items) {
    const { recommendation } = view;
    if (!recommendation || !isOpen(view)) continue;
    const sources = [view.id, ...recommendation.related]
      .map((id) => reading.snapshot.items.find((entry) => entry.id === id))
      .flatMap((entry) => (entry ? [reading.itemOf(entry)?.id] : []))
      .filter((id): id is string => Boolean(id));
    for (const fact of [recommendation.fact, recommendation.due?.fact]) {
      if (!fact) continue;
      const text = plain(fact.text).replace(/…$/, '').trim();
      const cited = fact.messageId
        ? [reading.messageOf(fact.messageId)]
        : sources.map((id) => reading.textOf(id));
      if (fact.kind === 'quote' && !cited.some((words) => plain(words).includes(text)))
        bad.push(`${sources[0]}: "${fact.text}"${fact.messageId ? ` in ${fact.messageId}` : ''}`);
      if (fact.kind === 'event' && !events.some((item) => plain(reading.textOf(item.id)).includes(text)))
        bad.push(`${sources[0]}: event "${fact.text}"`);
    }
  }
  return bad;
}

/**
 * Each due time that the set does not state: "item time". A set that states
 * only the day does not state a clock time. A person read this list once, and
 * the test keeps it.
 */
function unstatedDues({ snapshot, itemOf, now }: WorldReading): string[] {
  return snapshot.items
    .filter((view) => isOpen(view) && view.recommendation?.due)
    .flatMap((view) => {
      const item = itemOf(view);
      const shown = shownDue(view, now);
      if (!item || !shown) return [];
      const options = [item.expect.due].flat();
      const stated =
        options.includes(shown) || (shown.endsWith('T23:59') && options.includes(shown.slice(0, 10)));
      if (stated) return [];
      return [`${item.id} ${shown}`];
    })
    .sort();
}

export function scoreWorld(reading: WorldReading): WorldScore {
  const { world, snapshot, now } = reading;
  const parts = Object.fromEntries(PARTS.map((part) => [part, { right: 0, of: 0 }])) as Record<Part, Tally>;
  const misses: Miss[] = [];
  const { rows, joinedAnywhere } = homeRows(reading);
  const byItem = new Map(world.items.map((item) => [item.id, item]));
  const count = (part: Part, right: boolean, item: EvalItem | undefined, got: string, wanted: string) => {
    parts[part].of += 1;
    if (right) parts[part].right += 1;
    else misses.push({ world: world.id, item: item?.id ?? '?', part, about: item?.about ?? '', got, wanted });
  };

  // Where each item is now. One matter takes one row, so a second row about it is wrong.
  const leads = rows.map((row) => row.item?.id);
  const mayJoin = (id: string, lead: string | undefined) =>
    Boolean(lead && byItem.get(id)?.expect.with?.includes(lead));
  const placeOf = (id: string): string => {
    if (leads.includes(id)) return 'home';
    const lead = joinedAnywhere.get(id);
    // A join to a row about another matter hides the item, so it is right in no set.
    if (lead !== undefined) return mayJoin(id, lead) ? 'joined' : `joined to ${lead || 'an unknown item'}`;
    return snapshot.items.some((view) => isOpen(view) && reading.itemOf(view)?.id === id) ? 'list' : 'none';
  };
  const wanted = (item: EvalItem): string[] =>
    Array.isArray(item.expect.place) ? item.expect.place : [item.expect.place];
  const repeated = (index: number) => {
    const id = leads[index];
    const partners = [id, ...(id ? (byItem.get(id)?.expect.with ?? []) : [])];
    return leads.slice(0, index).some((other) => partners.includes(other));
  };
  for (const item of world.items) {
    const place = placeOf(item.id);
    const twice = leads.some((id, index) => id === item.id && repeated(index));
    count(
      'place',
      wanted(item).includes(place) && !twice,
      item,
      twice ? 'a second Home row' : place,
      wanted(item).join(' or '),
    );
  }

  rows.forEach((row, index) => {
    const right = Boolean(row.item && wanted(row.item).includes('home') && !repeated(index));
    count('precision', right, row.item, `Home row ${index + 1}: ${words(row.lead).what}`, 'not on Home');
  });

  // The row that answers for an expected item: its own, or the one that it joined. A row
  // about the same matter that did not join the item does not answer for it.
  const rowIndex = (id: string) =>
    rows.findIndex((row) => row.item?.id === id || (row.joined.includes(id) && mayJoin(id, row.item?.id)));
  let required = 0;
  for (const id of world.order) {
    const item = byItem.get(id)!;
    const index = rowIndex(id);
    const optional = wanted(item).includes('list');
    if (!optional) required += 1;
    if (!optional || index >= 0) count('recall', index >= 0, item, placeOf(id), 'on Home');
    if (index < 0) {
      if (!optional)
        for (const part of ['reason', 'due', 'step'] as const) count(part, false, item, 'not on Home', part);
      continue;
    }
    const { lead } = rows[index];
    const expect = (rows[index].item ?? item).expect;
    const { what, why } = words(lead);
    if (expect.reason)
      count('reason', expect.reason.test(`${what} ${why}`), item, `${what} | ${why}`, String(expect.reason));
    const due = shownDue(lead, now);
    count('due', dueRight(due, expect.due), item, String(due), String(expect.due));
    if (expect.step)
      count('step', expect.step.includes(shownStep(lead)), item, shownStep(lead), expect.step.join(' or '));
  }
  for (let a = 0; a < world.order.length; a++)
    for (let b = a + 1; b < world.order.length; b++) {
      const [first, second] = [rowIndex(world.order[a]), rowIndex(world.order[b])];
      if (first < 0 || second < 0) continue;
      count(
        'order',
        first < second,
        byItem.get(world.order[b]),
        `above ${world.order[a]}`,
        `below ${world.order[a]}`,
      );
    }

  return {
    world: world.id,
    parts,
    misses,
    unanswered: [
      ...(required > 0 && !parts.precision.of ? (['precision'] as const) : []),
      ...(required > 1 && !parts.order.of ? (['order'] as const) : []),
    ],
    ungrounded: ungroundedFacts(reading),
    unstatedDues: unstatedDues(reading),
    home: rows.map((row) => ({
      item: row.item?.id ?? '?',
      ...words(row.lead),
      due: shownDue(row.lead, now) ?? '',
      step: shownStep(row.lead),
      joined: row.joined,
    })),
  };
}

export interface EvalReport {
  score: number;
  parts: Record<Part, Tally>;
  worlds: WorldScore[];
}

/** A part with nothing to compare takes no weight. A part that a missing row left without an answer does. */
export function totalScore(worlds: WorldScore[]): EvalReport {
  const parts = Object.fromEntries(
    PARTS.map((part) => [
      part,
      worlds.reduce(
        (sum, world) => ({ right: sum.right + world.parts[part].right, of: sum.of + world.parts[part].of }),
        {
          right: 0,
          of: 0,
        },
      ),
    ]),
  ) as Record<Part, Tally>;
  const compared = PARTS.filter(
    (part) => parts[part].of || worlds.some((world) => world.unanswered.includes(part)),
  );
  const weight = compared.reduce((sum, part) => sum + WEIGHTS[part], 0);
  const points = compared.reduce(
    (sum, part) => sum + (parts[part].of ? (WEIGHTS[part] * parts[part].right) / parts[part].of : 0),
    0,
  );
  return { score: weight ? Math.round((points / weight) * 1000) / 10 : 0, parts, worlds };
}
