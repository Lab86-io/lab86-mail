import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const today = readFileSync(
  new URL('../apps/ios/Lab86Mail/Features/Today/TodayView.swift', import.meta.url),
  'utf8',
);
const area = readFileSync(
  new URL('../apps/ios/Lab86Mail/Features/Work/AreaDetailView.swift', import.meta.url),
  'utf8',
);

// These are composition guardrails, not a substitute for native rendering.
// The regressions were missing SwiftUI modifiers, so protect the actual wiring
// in addition to BriefChromeTests' masthead threshold checks.
describe('desktop brief chrome composition', () => {
  it('uses one scroll observer for both native and legacy Mac editions', () => {
    const start = today.indexOf('private func macBriefBody(');
    const end = today.indexOf('\n    #endif', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = today.slice(start, end);

    expect(body.match(/ScrollView \{/g)).toHaveLength(1);
    expect(body).toMatch(/ScrollView \{\s+if let document = report\.document/);
    // An older HTML edition has no native masthead, so the source line and
    // the Reconnect rows lead the legacy branch (round 2).
    expect(body).toMatch(
      /BriefDocumentView\([\s\S]+\} else \{\s+LazyVStack\([^\n]+\{(?:\s+\/\/[^\n]*)*\s+sourceStrip\s+editionActions\s+(?:NarrativeBriefView\([^\n]+\)|narrativeView)\s+DailyBriefView\(/,
    );
    expect(body.match(/^\s+sourceStrip$/gm)).toHaveLength(2);
    expect(body.match(/^\s+editionActions$/gm)).toHaveLength(2);
    expect(today).toMatch(
      /private var editionActions:[\s\S]*?if store\.showsLatestDailyReport \{[\s\S]*?TodayNeedsYouSection\(/,
    );
    expect(body).toMatch(/\.padding\(\.bottom, 32\)\s+\}\s+\}\s+\.background/);
    expect(body.match(/\.onScrollGeometryChange\(/g)).toHaveLength(1);
    expect(body).toContain('containerWidth: min(geometry.containerSize.width, 920)');
    expect(body).toContain('showsInlineDate = crossed');
  });

  it('removes redundant text-first Mac clearance without changing iPhone or masthead insets', () => {
    const lead = area.slice(area.indexOf('private struct AreaBriefLead: View'));
    expect(lead).toMatch(
      /#if os\(macOS\)[\s\S]*?\.padding\(\.top, mastheadURL == nil \? 0 : 20\)\s+#else[\s\S]*?\.padding\(\.top, mastheadURL == nil \? 60 : 20\)\s+#endif/,
    );
  });
});
