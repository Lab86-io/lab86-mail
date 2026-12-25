import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThreadOpening, threadHeadKey, threadIsGone } from '../components/loading-ui/thread-opening';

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

  test('is gone only when the server says so and the second read fails', () => {
    expect(threadIsGone({ status: 'success', hasData: false }, true)).toBe(true);
    // The second read can still bring a thread that the live store does not have yet.
    expect(threadIsGone({ status: 'success', hasData: false }, false)).toBe(false);
    expect(threadIsGone({ status: 'success', hasData: true }, true)).toBe(false);
    // The connection fails: the text of the last read stays.
    expect(threadIsGone({ status: 'error', hasData: false }, true)).toBe(false);
    expect(threadIsGone({ status: 'pending', hasData: false }, true)).toBe(false);
  });
});
