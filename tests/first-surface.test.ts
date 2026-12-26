import { afterEach, describe, expect, test } from 'bun:test';
import { preloadChat, readChat } from '../lib/shell/chat-preload';
import { afterFirstSurface, firstSurface } from '../lib/shell/first-surface';

const saved = (primaryView: any, selectedWorkId: string | null = null) => ({ primaryView, selectedWorkId });

describe('the surface that a page load opens', () => {
  test('is the saved view, and Ask opens over Home', () => {
    expect(firstSurface('', saved('mail'))).toEqual({ view: 'mail', workOpen: false });
    expect(firstSurface('', saved('chat'))).toEqual({ view: 'today', workOpen: false });
    expect(firstSurface('', saved('not a view'))).toEqual({ view: 'today', workOpen: false });
  });

  test('follows a link before the saved view', () => {
    expect(firstSurface('?view=calendar', saved('mail')).view).toBe('calendar');
    expect(firstSurface('?area=one', saved('mail')).view).toBe('areas');
    expect(firstSurface('?brief=one', saved('mail')).view).toBe('today');
    expect(firstSurface('?work=one', saved('mail'))).toEqual({ view: 'albatrosses', workOpen: true });
  });

  test('knows an open thread', () => {
    expect(firstSurface('', saved('albatrosses', 'work')).workOpen).toBe(true);
    expect(firstSurface('', saved('mail', 'work')).workOpen).toBe(false);
  });
});

describe('the assistant code', () => {
  test('waits for the first surface and a quiet moment', async () => {
    const events: string[] = [];
    let arrived = () => {};
    const code = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const ready = afterFirstSurface(code, () => () => events.push('stopped'), {
      requestIdleCallback: ((callback: () => void) => {
        events.push('idle');
        callback();
        return 1;
      }) as any,
      setTimeout: (() => 0) as any,
    }).then(() => events.push('ready'));
    await Promise.resolve();
    expect(events).toEqual([]);
    arrived();
    await ready;
    expect(events).toEqual(['idle', 'stopped', 'ready']);
  });

  test('does not wait when the reader opens Ask, and a browser without idle time uses a timer', async () => {
    let open = () => {};
    const never = new Promise(() => {});
    const asked = afterFirstSurface(
      never,
      (now) => {
        open = now;
        return () => {};
      },
      { setTimeout: (() => 0) as any },
    );
    open();
    await asked;
    await afterFirstSurface(Promise.reject(new Error('offline')), () => () => {}, {
      setTimeout: ((callback: () => void) => {
        callback();
        return 0;
      }) as any,
    });
  });
});

describe('the last conversation', () => {
  const calls: string[] = [];
  const answer = (value: unknown, ok = true) =>
    (async (url: string) => {
      calls.push(url);
      if (value instanceof Error) throw value;
      return { ok, status: ok ? 200 : 503, json: async () => value };
    }) as unknown as typeof fetch;
  afterEach(() => {
    calls.length = 0;
  });

  test('loads once on intent, and Ask uses that answer', async () => {
    const fetcher = answer({ ok: true });
    preloadChat('one', fetcher);
    preloadChat('one', fetcher);
    expect(await readChat('one', fetcher)).toEqual({ ok: true });
    expect(calls).toEqual(['/api/chats?id=one&validateInbox=1']);
    // The answer is used once: the conversation can grow.
    await readChat('one', fetcher);
    expect(calls).toHaveLength(2);
  });

  test('another conversation, or a failed read, asks again', async () => {
    const fetcher = answer({ ok: true });
    preloadChat(null, fetcher);
    expect(calls).toHaveLength(0);
    preloadChat('one', fetcher);
    await readChat('two', fetcher);
    expect(calls.at(-1)).toContain('id=two');
    preloadChat('three', answer(new Error('offline')));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await readChat('three', fetcher)).toEqual({ ok: true });
  });

  test('an error answer of the preload is not shown as the conversation', async () => {
    const fetcher = answer({ ok: true });
    preloadChat('one', answer({ error: 'busy' }, false));
    // Ask opens before the preload failed, and it reads again.
    expect(await readChat('one', fetcher)).toEqual({ ok: true });
    preloadChat('one', answer({ error: 'busy' }, false));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await readChat('one', fetcher)).toEqual({ ok: true });
  });

  test('a refused read is a failure, not a conversation', async () => {
    await expect(readChat('one', answer({ error: 'busy' }, false))).rejects.toThrow('did not load');
  });
});
