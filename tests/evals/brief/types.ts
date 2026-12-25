// The evaluation set of the Home picks (docs/recommendations.md). Each world is
// one invented morning: the mail, the connected items, and the calendar of one
// owner, and what a good chief of staff would put on Home. Every person,
// company, and address in these files is invented.

export const OWNER = {
  name: 'Nora Castell',
  email: 'nora@fernhill.test',
  home: 'nora.castell@homemail.test',
};
export const TIMEZONE = 'America/New_York';

export interface EvalMessage {
  /** "Priya Raman <priya@fernhill.test>", or "me" for the owner. */
  from: string;
  to?: string;
  cc?: string;
  /** Local time in TIMEZONE, "2026-11-10T08:05". */
  at: string;
  subject?: string;
  body: string;
  headers?: Record<string, string>;
}

export type EvalSource =
  | { type: 'mail'; account?: 'work' | 'home'; subject: string; messages: EvalMessage[]; bulk?: boolean }
  | { type: 'slack'; at: string; author: string; text: string; channel?: string }
  | {
      type: 'github';
      at: string;
      number: number;
      title: string;
      body?: string;
      author: string;
      state?: string;
      kind?: 'issue' | 'pull_request';
      facts?: string[];
    }
  | {
      type: 'jira';
      at: string;
      key: string;
      summary: string;
      description?: string;
      status?: string;
      done?: boolean;
      priority?: string;
      due?: string;
      assigned?: boolean;
    }
  | { type: 'granola'; at: string; title: string; notes: string }
  | { type: 'drive'; at: string; title: string; text: string }
  | {
      type: 'event';
      title: string;
      start: string;
      end: string;
      description?: string;
      organizer?: { name: string; email: string };
      people?: Array<{ name?: string; email: string; status?: string }>;
      /** The owner's own answer. Left out: the owner is the organizer or said yes. */
      mine?: 'yes' | 'no' | 'maybe' | 'noreply';
      status?: string;
      /** The time that the calendar sync wrote the event. */
      at?: string;
    };

export type Place = 'home' | 'list' | 'none' | 'joined';

export interface EvalExpectation {
  /** The place that a good chief of staff picks. More than one: each is right. */
  place: Place | Place[];
  /** For `joined`: the item (or one of the items) that answers for it. */
  with?: string[];
  /** The row's words must contain this fact. Home items only. */
  reason?: RegExp;
  /** The due day "2026-11-12", a due time "2026-11-12T14:00", or null for no due time. More than one: each is right. */
  due?: string | null | Array<string | null>;
  /** The next steps that are right. Home items only. */
  step?: string[];
}

export interface EvalItem {
  id: string;
  /** What the case tests, in a few words. */
  about: string;
  source: EvalSource;
  expect: EvalExpectation;
}

/** What the owner did with an earlier item, before the morning of the world. */
export interface EvalAct {
  at: string;
  item: string;
  action: 'done' | 'not_mine';
}

export interface EvalWorld {
  id: string;
  /** The local time of the reading. */
  now: string;
  items: EvalItem[];
  acts?: EvalAct[];
  /** The Home items, in the order that a good chief of staff gives them. */
  order: string[];
}
