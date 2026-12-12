import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (relativePath: string) => readFileSync(join(import.meta.dir, '..', relativePath), 'utf8');

describe('the Area detail workbench', () => {
  test('mounts the inbox immediately and only mounts a brief on request', () => {
    const source = read('components/albatross/AreaHome.tsx');
    const shell = source.slice(
      source.indexOf('function AreaHomeBody'),
      source.indexOf('function AreaHomeContent'),
    );
    expect(shell).toContain("useState<AreaView>('inbox')");
    expect(shell).toContain("hidden={view !== 'inbox'}");
    expect(shell).toContain('<AreaInbox area={area}');
    expect(source).toContain('Open inbox <ArrowRight');
    expect(shell).toContain('useAreaBriefRefresh(area._id)');
    expect(shell).toContain('refresh={refresh}');
    expect(source).toContain('onClick: () => setSelectedWorkId(result.workId)');
    expect(shell).toMatch(/view === 'brief' \? \(\s*<AreaHomeContent/);
    expect(shell).not.toContain('areaHome,');
    expect(source).toContain('api.albatross.areaInbox');
    expect(source).toContain('Ask about selection');
    expect(source).toContain('api.albatrossReplies.followUp');
    expect(source).toContain('api.albatrossReplies.stopFollowUp');
  });

  test('preserves secondary routes to the Brief and Area Albatrosses', () => {
    const source = read('components/albatross/AreaHome.tsx');
    expect(source).toContain("onViewChange('albatrosses')");
    expect(source).toContain("onViewChange('brief')");
    expect(source).toContain('Back to inbox');
  });
});

describe('Today is the Brief', () => {
  test('mounts the full report without the dashboard wrapper', () => {
    const today = read('components/report/Today.tsx');
    // The quiet trial note (last days of a trial) is the only thing above the
    // Brief. The Needs you layer is a context around the Brief, not a surface.
    expect(today).toContain('<DailyReport />');
    expect(today).not.toMatch(/<(?!DailyReport|TrialDaysLeftNote|TodayNeedsYouLayer|div)[A-Z]/);
    expect(today).not.toContain('TodaySurface');
    expect(today).not.toContain('embedded');
  });
});
