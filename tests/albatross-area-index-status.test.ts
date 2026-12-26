import { describe, expect, test } from 'bun:test';
import { areaIndexStatusSummary } from '../lib/albatross/area-home';

// The Area page speaks about its own reading only when an area can miss mail
// now: a mailbox that stopped, a check that stopped, or a read in progress.

describe('areaIndexStatusSummary', () => {
  test('a healthy area has no status, and no count of what was read', () => {
    expect(areaIndexStatusSummary(null)).toBeNull();
    expect(areaIndexStatusSummary(undefined)).toBeNull();
    expect(areaIndexStatusSummary({ mail: { total: 2 } })).toBeNull();
    expect(areaIndexStatusSummary({ mail: { total: 0 } })).toBeNull();
    expect(
      areaIndexStatusSummary({ latestRun: { status: 'done', scanned: 10, matched: 4 }, mail: { total: 1 } }),
    ).toBeNull();
  });

  test('a read in progress says so without numbers', () => {
    const checking = { label: 'Checking areas now', tone: 'active' } as const;
    expect(areaIndexStatusSummary({ latestRun: { status: 'queued' } })).toEqual(checking);
    expect(areaIndexStatusSummary({ latestRun: { status: 'running', scanned: 1234 } })).toEqual(checking);
    expect(
      areaIndexStatusSummary({
        latestRun: { status: 'done', scanned: 500 },
        mail: { total: 2, indexing: 1, messagesSynced: 1200 },
      }),
    ).toEqual({ label: 'Albatross reads your mail now', tone: 'active' });
  });

  test('a check that stopped is a warning', () => {
    expect(areaIndexStatusSummary({ latestRun: { status: 'error' } })).toEqual({
      label: 'The last area check stopped',
      tone: 'warning',
    });
  });

  test('a mailbox that stopped is a warning, also while a new check runs', () => {
    expect(areaIndexStatusSummary({ mail: { total: 4, errored: 1 } })).toEqual({
      label: '1 mailbox has stopped',
      tone: 'warning',
    });
    expect(areaIndexStatusSummary({ mail: { errored: 3 } })?.label).toBe('3 mailboxes have stopped');
    expect(
      areaIndexStatusSummary({ latestRun: { status: 'running' }, mail: { total: 2, errored: 1 } })?.tone,
    ).toBe('warning');
  });

  test('a wrong count makes no claim', () => {
    expect(areaIndexStatusSummary({ mail: { errored: -5, total: 2.7 } })).toBeNull();
  });
});
