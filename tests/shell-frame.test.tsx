import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShellFrame } from '@/components/loading-ui/shell-frame';
import { visibleWait, Waiting } from '@/components/loading-ui/waiting';
import { BriefSkeleton } from '@/components/report/BriefSkeleton';
import { isAppStorageKey } from '@/lib/auth/sign-out-storage';
import {
  FRAME_LOOK_KEY,
  FRAME_LOOK_SCRIPT,
  frameLook,
  LOOK_VARIABLES,
  saveFrameLook,
} from '@/lib/shell/frame-look';

/** Runs the page script against an invented page. */
function runScript(saved: unknown, search = '') {
  const style = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const run = new Function('localStorage', 'document', 'location', FRAME_LOOK_SCRIPT);
  run(
    {
      getItem: (key: string) => {
        if (saved === 'blocked') throw new Error('blocked');
        if (key !== FRAME_LOOK_KEY || saved === undefined) return null;
        return typeof saved === 'string' ? saved : JSON.stringify(saved);
      },
    },
    { documentElement: { dataset, style: { setProperty: (n: string, v: string) => style.set(n, v) } } },
    { search },
  );
  return { style, dataset };
}

const styleOf = (vars: Record<string, string>) => ({ getPropertyValue: (name: string) => vars[name] ?? '' });

describe('the frame of the app before its code', () => {
  test('keeps only the look, and sign-out removes it', () => {
    const look = frameLook(
      { railOpen: true, railWidth: 263.6, primaryView: 'mail' },
      styleOf({ '--accent-hue': ' 262 ', '--other': 'x' }),
    );
    expect(look).toEqual({ vars: { '--accent-hue': '262' }, rail: 264, view: 'mail' });
    expect(frameLook({ railOpen: false, railWidth: 300, primaryView: 'today' }, styleOf({})).rail).toBe(0);
    expect(isAppStorageKey(FRAME_LOOK_KEY)).toBe(true);

    const written: string[] = [];
    saveFrameLook(look, { setItem: (key, value) => void written.push(key, value) });
    expect(written[0]).toBe(FRAME_LOOK_KEY);
    expect(() =>
      saveFrameLook(look, {
        setItem: () => {
          throw new Error('full');
        },
      }),
    ).not.toThrow();
  });

  test('knows each variable that the palette sets', () => {
    const panel = readFileSync('components/shell/ThemePanel.tsx', 'utf8');
    const names = [...panel.matchAll(/setOrClear\(\s*'(--[a-z0-9-]+)'/g)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(10);
    expect<string[]>([...LOOK_VARIABLES].sort()).toEqual([...new Set(names)].sort());
  });

  test('the script gives the page its look before the first paint', () => {
    const { style, dataset } = runScript({ vars: { '--accent-hue': '262' }, rail: 264, view: 'mail' });
    expect(style.get('--accent-hue')).toBe('262');
    expect(style.get('--frame-rail')).toBe('264px');
    expect(dataset.frameView).toBe('mail');
    expect(dataset.frameRail).toBeUndefined();
    expect(runScript({ vars: {}, rail: 0, view: 'today' }).dataset.frameRail).toBe('icons');
  });

  test('the script takes no other property, and no storage can break the page', () => {
    const { style } = runScript({ vars: { 'background-image': 'url(x)', '--ok': '1' }, rail: 0, view: '' });
    expect([...style.keys()]).toEqual(['--ok']);
    expect(runScript('not json').style.size).toBe(0);
    expect(runScript('blocked').style.size).toBe(0);
    expect(runScript(undefined).dataset.frameView).toBe('today');
    // A link that names a view: the frame does not guess the shape.
    expect(runScript({ vars: {}, rail: 240, view: 'mail' }, '?view=calendar').dataset.frameView).toBe('');
  });

  test('is a picture with one line for a screen reader', () => {
    const html = renderToStaticMarkup(<ShellFrame />);
    for (const word of ['Albatross', 'Search', 'Home', 'Inbox', 'Ask']) expect(html).toContain(word);
    expect(html).not.toMatch(/<(button|a|input)\b/);
    expect(html).toContain('Albatross opens.');
    // Its words are the words of the rail.
    const surfaces = readFileSync('lib/shell/rail-surfaces.ts', 'utf8');
    for (const label of ['Home', 'Inbox', 'Ask']) expect(surfaces).toContain(`label: '${label}'`);
  });

  test('Home and the letter each wait in their own shape', () => {
    const home = renderToStaticMarkup(<BriefSkeleton masthead />);
    expect(home).toContain('brief-masthead--canvas');
    expect(home.match(/role="status"/g)).toHaveLength(1);
    const letter = renderToStaticMarkup(<BriefSkeleton rows={2} />);
    expect(letter).not.toContain('brief-masthead');
    expect(letter.match(/size-7/g)).toHaveLength(2);
  });

  test('a wait that follows a visible wait continues it', () => {
    const wait = (opacity: string, currentTime: number | null) =>
      ({
        checkVisibility: () => true,
        opacity,
        firstElementChild: { getAnimations: () => (currentTime === null ? [] : [{ currentTime }]) },
      }) as unknown as Element;
    const page = (...waits: Element[]) => ({ querySelectorAll: () => waits }) as unknown as ParentNode;
    const original = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((element: { opacity: string }) => element) as never;
    try {
      expect(visibleWait(page())).toBeNull();
      // Still inside its first 300 ms: the next wait keeps its own silence.
      expect(visibleWait(page(wait('0', 100)))).toBeNull();
      expect(visibleWait(page(wait('1', 1240)))).toBe(1240);
      expect(visibleWait(page(wait('1', null)))).toBe(0);
    } finally {
      globalThis.getComputedStyle = original;
    }
    expect(visibleWait(undefined)).toBeNull();
    const html = renderToStaticMarkup(<Waiting label="Loading mail">x</Waiting>);
    expect(html).toContain('data-waiting=""');
    expect(html).toContain('aria-label="Loading mail"');
  });
});
