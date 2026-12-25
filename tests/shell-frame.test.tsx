import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { AssistantOpening } from '@/components/loading-ui/assistant-opening';
import { ShellFrame } from '@/components/loading-ui/shell-frame';
import { visibleWait, Waiting } from '@/components/loading-ui/waiting';
import { BriefSkeleton } from '@/components/report/BriefSkeleton';
import { isAppStorageKey } from '@/lib/auth/sign-out-storage';
import { persistedClientState, useClientStore } from '@/lib/client-state';
import { LEGACY_PRIMARY_VIEWS } from '@/lib/shared/types';
import { firstSurface } from '@/lib/shell/first-surface';
import {
  APP_STATE_KEY,
  FRAME_LOOK_KEY,
  FRAME_LOOK_SCRIPT,
  frameLook,
  LOOK_VARIABLES,
  saveFrameLook,
} from '@/lib/shell/frame-look';

/** Runs the page script against an invented page. */
function runScript(saved: Record<string, unknown> | 'blocked', search = '') {
  const style = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const run = new Function('localStorage', 'document', 'location', FRAME_LOOK_SCRIPT);
  run(
    {
      getItem: (key: string) => {
        if (saved === 'blocked') throw new Error('blocked');
        const value = saved[key];
        return value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value);
      },
    },
    { documentElement: { dataset, style: { setProperty: (n: string, v: string) => style.set(n, v) } } },
    { search },
  );
  return { style, dataset };
}
const appState = (state: Record<string, unknown>) => ({ [APP_STATE_KEY]: { state, version: 5 } });

const styleOf = (vars: Record<string, string>) => ({ getPropertyValue: (name: string) => vars[name] ?? '' });

describe('the frame of the app before its code', () => {
  test('keeps only the look, and sign-out removes it', () => {
    const look = frameLook(styleOf({ '--accent-hue': ' 262 ', '--other': 'x' }));
    expect(look).toEqual({ '--accent-hue': '262' });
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
    const { style, dataset } = runScript({
      [FRAME_LOOK_KEY]: { '--accent-hue': '262' },
      ...appState({ railOpen: true, railWidth: 263.6, primaryView: 'mail' }),
    });
    expect(style.get('--accent-hue')).toBe('262');
    expect(style.get('--frame-rail')).toBe('264px');
    expect(dataset).toEqual({ frameView: 'mail' });
    expect(runScript(appState({ railOpen: false, railWidth: 300 })).dataset.frameRail).toBe('icons');
    // Ask opens beside Home.
    expect(runScript(appState({ primaryView: 'chat' })).dataset.frameView).toBe('today');
    expect(runScript({}).dataset).toEqual({ frameView: 'today' });
  });

  test('the frame has the shape of the surface that the page opens', () => {
    const shaped = ['today', 'mail', 'calendar'];
    for (const search of ['', '?view=calendar', '?view=tasks', '?work=w1', '?area=a1', '?brief=b1', '?utm=x'])
      for (const primaryView of ['today', 'mail', 'calendar', 'chat', 'files'] as const) {
        const { view } = firstSurface(search, { primaryView });
        const shape = runScript(appState({ primaryView }), search).dataset.frameView;
        expect([search, primaryView, shape]).toEqual([
          search,
          primaryView,
          shaped.includes(view) ? view : 'page',
        ]);
      }
    const css = readFileSync('components/loading-ui/shell-frame.css', 'utf8');
    const html = renderToStaticMarkup(<ShellFrame />);
    for (const shape of [...shaped, 'page']) {
      expect(css).toContain(`[data-frame-view="${shape}"] .shell-frame__view--${shape}`);
      expect(html).toContain(`shell-frame__view--${shape}`);
    }
  });

  test('an old or unknown view name gets the frame of the view that opens', () => {
    const shape = (search: string, primaryView: string) =>
      runScript(appState({ primaryView }), search).dataset.frameView;
    for (const [name, view] of Object.entries(LEGACY_PRIMARY_VIEWS)) {
      expect([name, shape(`?view=${name}`, 'files')]).toEqual([name, shape(`?view=${view}`, 'files')]);
      expect([name, shape('', name)]).toEqual([name, shape('', view)]);
    }
    expect(shape('?view=inbox', 'today')).toBe('mail');
    expect(shape('?view=daily_report', 'mail')).toBe('today');
    // An unknown name is no name: the saved view opens, and then Home.
    for (const name of ['missing', 'constructor', '__proto__']) {
      expect(firstSurface(`?view=${name}`, { primaryView: 'calendar' }).view).toBe('calendar');
      expect(shape(`?view=${name}`, 'calendar')).toBe('calendar');
      expect(shape('', name)).toBe('today');
    }
  });

  test('the script reads the state that the app saves', () => {
    expect(readFileSync('lib/client-state.ts', 'utf8')).toContain(`PERSIST_KEY = '${APP_STATE_KEY}'`);
    const saved = persistedClientState(useClientStore.getState());
    for (const name of ['primaryView', 'railOpen', 'railWidth']) expect(saved).toHaveProperty(name);
  });

  test('the script takes no other property, and no storage can break the page', () => {
    const { style } = runScript({ [FRAME_LOOK_KEY]: { 'background-image': 'url(x)', '--ok': '1' } });
    expect([...style.keys()]).toEqual(['--ok']);
    expect(runScript({ [FRAME_LOOK_KEY]: 'not json' }).dataset.frameView).toBe('today');
    // The page still knows its view, so the panel is never blank.
    for (const page of [
      runScript({ [APP_STATE_KEY]: 'not json' }, '?view=mail'),
      runScript('blocked', '?view=mail'),
    ]) {
      expect(page.style.size).toBe(0);
      expect(page.dataset).toEqual({ frameView: 'mail' });
    }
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
      expect(visibleWait(page(wait('1', 1240)))).toMatchObject({ at: 1240 });
      expect(visibleWait(page(wait('1', null)))).toMatchObject({ at: 0 });
    } finally {
      globalThis.getComputedStyle = original;
    }
    expect(visibleWait(undefined)).toBeNull();
    const html = renderToStaticMarkup(<Waiting label="Loading mail">x</Waiting>);
    expect(html).toContain('data-waiting=""');
    expect(html).toContain('aria-label="Loading mail"');
  });

  test('a wait in another place does not take away the first 300 ms', () => {
    const original = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
    // Another test file can leave `document` read-only, so it is defined and not assigned.
    const put = (values: Record<string, unknown>) => {
      for (const [name, value] of Object.entries(values))
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    };
    const other = {
      checkVisibility: () => true,
      opacity: '1',
      firstElementChild: { getAnimations: () => [{ currentTime: 900 }] },
    };
    put({
      document: { querySelectorAll: () => [other] },
      getComputedStyle: (element: unknown) => element,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const status = () => {
      let page!: ReturnType<typeof create>;
      act(() => {
        page = create(<Waiting label="Loading mail">x</Waiting>);
      });
      const { props } = page.root.findByProps({ role: 'status' });
      act(() => page.unmount());
      return props;
    };
    try {
      // The other wait is still on the screen after this one arrives.
      expect(status()['data-waiting']).toBe('');
      // The wait before this one goes away in the same step, so this one continues it.
      let looks = 0;
      other.checkVisibility = () => {
        looks += 1;
        return looks === 1;
      };
      const next = status();
      expect(next['data-waiting']).toBe('continued');
      expect(next.style).toEqual({ '--waiting-from': '-900ms' });
    } finally {
      put(original);
    }
  });

  test('the chat panel has a way back while its code loads', () => {
    const closed: string[] = [];
    let page!: ReturnType<typeof create>;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    act(() => {
      page = create(<AssistantOpening open onClose={() => void closed.push('closed')} />);
    });
    act(() => page.root.findByProps({ 'aria-label': 'Close chat' }).props.onClick());
    expect(closed).toEqual(['closed']);
    expect(page.root.findByProps({ role: 'status' }).props['aria-label']).toBe('Loading the chat');
    act(() => page.update(<AssistantOpening open={false} onClose={() => {}} />));
    expect(page.toJSON()).toBeNull();
  });
});
