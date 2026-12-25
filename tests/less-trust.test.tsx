import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { FilesViewMenu, filesViewLabel } from '../components/files/FilesViewMenu';
import { InboxThreadRow, SearchEmptyState, SearchFilterLine } from '../components/inbox/Inbox';
import * as data from '../components/needs-you/data';
import { PreparedWorkProblem } from '../components/report/PreparedWork';
import { WithoutNeedsYou } from '../components/settings/WithoutNeedsYou';
import { SummaryCard } from '../components/thread/ThreadView';
import { revisionLine } from '../lib/documents/revision-line';
import { DANGER_TEXT, WARNING_TEXT } from '../lib/problem-text';

/* Less data must not hide a problem, an action, or a setting. */

let snapshot: { enabled: boolean } | undefined;
const needsYou = spyOn(data, 'useNeedsYouSnapshot').mockImplementation(() => snapshot as never);
afterAll(() => needsYou.mockRestore());

const body = (node: React.ReactElement) => new JSDOM(renderToStaticMarkup(node)).window.document.body;

describe('the thread summary', () => {
  const card = (props: Partial<Parameters<typeof SummaryCard>[0]>) =>
    body(<SummaryCard data="" loading={false} failed={false} onRetry={() => {}} {...props} />);

  test('a failure shows with the older summary, and offers another try', () => {
    const page = card({ data: 'Maya wants the invoice.', failed: true });
    expect(page.textContent).toContain('Albatross could not update this summary.');
    expect(page.querySelector('button')?.textContent).toBe('Try again');
  });
  test('a failure without a summary says so', () => {
    expect(card({ failed: true }).textContent).toContain(
      'Albatross could not write a summary of this thread.',
    );
  });
  test('a summary that works has no status, and no summary leaves no box', () => {
    expect(card({ data: 'Maya wants the invoice.' }).querySelector('button')).toBeNull();
    expect(card({}).innerHTML).toBe('');
  });
});

describe('an empty translated search', () => {
  test('offers the edit, the exact words, and a clear search', () => {
    const page = body(<SearchEmptyState onClear={() => {}} onEdit={() => {}} onExact={() => {}} />);
    expect([...page.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      'Edit the search',
      'Search these exact words',
      'Clear the search',
    ]);
  });
});

describe('a search in plain words that has results', () => {
  test('shows the filter that ran, with one step to change it', () => {
    let edits = 0;
    const page = body(<SearchFilterLine filter="from:maya newer_than:30d" onEdit={() => edits++} />);
    expect(page.textContent).toBe('Results for from:maya newer_than:30dEdit the search');
    expect(page.querySelectorAll('button')).toHaveLength(1);
    expect(readFileSync('components/inbox/Inbox.tsx', 'utf8')).toContain(
      'nlSearchIntent && translatedQuery && items.length > 0',
    );
  });
});

describe('one switch for the alerts of a browser', () => {
  const row = () =>
    body(
      <WithoutNeedsYou>
        <p>Alerts in this browser</p>
      </WithoutNeedsYou>,
    ).textContent;
  test('the first card has it only while Needs you is off', () => {
    expect(row()).toBe('Alerts in this browser');
    snapshot = { enabled: false };
    expect(row()).toBe('Alerts in this browser');
    snapshot = { enabled: true };
    expect(row()).toBe('');
  });
});

describe('one mark for each mail row', () => {
  const render = (props: { unread: boolean; needsYou?: string; priority?: number }) =>
    body(
      <QueryClientProvider client={new QueryClient()}>
        <InboxThreadRow
          {...({
            item: {
              _id: 't',
              from: 'Maya Chen <maya@example.com>',
              subject: 'Invoice',
              unread: props.unread,
              triage: props.priority ? { priority: props.priority } : undefined,
            },
            rowId: 'a:t',
            rowAccount: 'a',
            customLabels: [],
            needsYou: props.needsYou,
          } as any)}
        />
      </QueryClientProvider>,
    );
  const marks = (props: Parameters<typeof render>[0]) =>
    [
      ...render(props).querySelectorAll(
        'span[class*="size-1.5"][class*="rounded-full"], span[class*="rounded-r-full"]',
      ),
    ].filter((mark) => !mark.className.includes('bg-transparent'));
  test('an unread row that needs the user shows only the mark of Needs you', () => {
    expect(marks({ unread: false })).toHaveLength(0);
    expect(marks({ unread: true })).toHaveLength(1);
    const both = marks({ unread: true, needsYou: 'Pay the invoice' });
    expect(both).toHaveLength(1);
    expect(both[0].getAttribute('aria-label')).toBe('Needs you: Pay the invoice');
  });
  test('an unread row with a high priority shows only the priority', () => {
    const both = marks({ unread: true, priority: 1 });
    expect(both).toHaveLength(1);
    expect(both[0].getAttribute('aria-label')).toBe('High priority');
    expect(marks({ unread: true, priority: 1, needsYou: 'Pay the invoice' })).toHaveLength(1);
  });
  test('a screen reader hears that a row is unread, with each mark', () => {
    for (const props of [{}, { needsYou: 'Pay the invoice' }, { priority: 1 }]) {
      expect(render({ unread: true, ...props }).textContent).toContain('Unread');
      expect(render({ unread: false, ...props }).textContent).not.toContain('Unread');
    }
  });
});

describe('prepared work that did not load', () => {
  test('says so in plain words, with another try', () => {
    const page = body(<PreparedWorkProblem saving={false} onRetry={() => {}} />);
    expect(page.textContent).toBe('Prepared work did not load.Try again');
    const save = body(<PreparedWorkProblem saving onRetry={() => {}} />);
    expect(save.textContent).toBe('Albatross could not save that change. Try it again.');
    expect(readFileSync('components/report/PreparedWork.tsx', 'utf8')).not.toContain('error)?.message');
  });
});

describe('the files list', () => {
  test('has one view control, and a filter that hides files names itself on it', () => {
    expect(filesViewLabel('all')).toBe('View');
    expect(filesViewLabel('pdf')).toBe('PDFs');
    expect(filesViewLabel('unknown')).toBe('View');
    const nothing = () => {};
    const page = body(
      <FilesViewMenu
        type="images"
        onType={nothing}
        order="name"
        onOrder={nothing}
        layout="list"
        onLayout={nothing}
      />,
    );
    expect(page.querySelectorAll('button')).toHaveLength(1);
    expect(page.textContent).toBe('Images');
    expect(readFileSync('components/files/FilesSurface.tsx', 'utf8')).not.toContain('<select');
  });
});

describe('one line for a saved version', () => {
  test('the words of the server do not show', () => {
    expect(revisionLine('user', 'inline_edit')).toBe('You edited this');
    expect(revisionLine('user', 'autosave')).toBe('You edited this');
    expect(revisionLine('agent', 'agent_create')).toBe('Albatross made this');
    expect(revisionLine('user', 'create')).toBe('You made this');
    expect(revisionLine('user', 'Restored revision 4')).toBe('You brought back an earlier version');
    expect(revisionLine('agent', 'some_new_code')).toBe('Albatross');
    // A code with the name of an inherited property is an unknown code too.
    for (const code of ['constructor', 'toString', '__proto__'])
      expect(revisionLine('agent', code)).toBe('Albatross');
    expect(revisionLine('user', undefined)).toBe('You');
  });
  test('a reason in words stays', () => {
    expect(revisionLine('agent', 'Added the cost table')).toBe('Albatross: Added the cost table');
  });
});

describe('the colour of small problem text', () => {
  const channel = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const linear = (hex: string) =>
    [1, 3, 5].map((i) => channel(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
  const luminance = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const toLab = ([r, g, b]: number[]) => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const toLinear = ([L, a, b]: number[]) => {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };
  const mixed = (color: string, text: string, share: number) => {
    const [a, b] = [toLab(linear(color)), toLab(linear(text))];
    return luminance(toLinear(a.map((value, i) => value * share + b[i] * (1 - share))));
  };
  const ratio = (one: number, two: number) => (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);

  test('passes 4.5 to 1 on the light page and on the dark page', async () => {
    const css = await Bun.file('app/globals.css').text();
    const tokens = (name: string) =>
      [...css.matchAll(new RegExp(`--color-${name}: (#[0-9a-f]{6});`, 'g'))].map((m) => m[1]);
    for (const [name, style] of [
      ['danger', DANGER_TEXT],
      ['warning', WARNING_TEXT],
    ] as const) {
      const share = Number(style.match(/_(\d+)%/)?.[1]) / 100;
      const [light, dark] = [tokens(name)[0], tokens(name).at(-1)!];
      expect(ratio(mixed(light, tokens('text')[0], share), luminance(linear('#f5f8f6')))).toBeGreaterThan(
        4.5,
      );
      expect(ratio(mixed(dark, tokens('text').at(-1)!, share), luminance(linear('#1c1c1c')))).toBeGreaterThan(
        4.5,
      );
    }
  });
});
