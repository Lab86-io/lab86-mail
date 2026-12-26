import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  mustReadAgain,
  ThreadOpening,
  threadHeadKey,
  threadIsGone,
} from '../components/loading-ui/thread-opening';

describe('a thread that opens', () => {
  test('keeps the subject and the sender of its row on the screen', () => {
    const html = renderToStaticMarkup(
      <ThreadOpening
        head={{ subject: 'The garden plan', fromAddress: 'dana@example.test' }}
        onClose={() => {}}
      />,
    );
    expect(html).toContain('The garden plan');
    expect(html).toContain('dana');
    expect(html).toContain('aria-label="Close"');
    expect(threadHeadKey('acct_1', 't1')).not.toBe(threadHeadKey('acct_1', 't2'));
  });

  test('without a row it shows no bar outside the calm wait', () => {
    const html = renderToStaticMarkup(<ThreadOpening onClose={() => {}} />);
    const beforeWait = html.slice(0, html.indexOf('data-waiting'));
    expect(beforeWait).not.toContain('waiting__bar');
  });

  test('text of an earlier read is read again when the server has no such thread', () => {
    const none = { status: 'success', hasData: false };
    expect(mustReadAgain(none, { hasData: true, isNew: false })).toBe(true);
    // One new read is enough, also when it fails.
    expect(mustReadAgain(none, { hasData: true, isNew: true })).toBe(false);
    expect(mustReadAgain(none, { hasData: false, isNew: false })).toBe(false);
    expect(mustReadAgain({ status: 'success', hasData: true }, { hasData: true, isNew: false })).toBe(false);
    expect(mustReadAgain({ status: 'pending', hasData: false }, { hasData: true, isNew: false })).toBe(false);
  });

  test('is gone only when the server says so and a new read finds no message', () => {
    const none = { status: 'success', hasData: false };
    const empty = { isNew: true, failed: false, messageCount: 0 };
    expect(threadIsGone(none, empty)).toBe(true);
    // The second read can still bring a thread that the live store does not have yet.
    expect(threadIsGone(none, { ...empty, isNew: false })).toBe(false);
    expect(threadIsGone(none, { ...empty, messageCount: 3 })).toBe(false);
    expect(threadIsGone({ status: 'success', hasData: true }, empty)).toBe(false);
    // The connection fails: the text of the last read stays.
    expect(threadIsGone({ status: 'error', hasData: false }, empty)).toBe(false);
    expect(threadIsGone({ status: 'pending', hasData: false }, empty)).toBe(false);
  });

  test('a new read that failed does not say that the thread is gone', () => {
    const none = { status: 'success', hasData: false };
    expect(threadIsGone(none, { isNew: true, failed: true, messageCount: 3 })).toBe(false);
    expect(threadIsGone(none, { isNew: true, failed: true, messageCount: 0 })).toBe(false);
    expect(threadIsGone(none, { isNew: true, failed: true })).toBe(false);
  });
});
