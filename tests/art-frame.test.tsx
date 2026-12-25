import { describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { BriefMasthead } from '../components/report/brief-canvas/BriefMasthead';
import { artFocus, suitsWideFrame, WIDEST_OPENING } from '../lib/mail/art-frame';
import { WIDE_ART } from '../lib/mail/art-wide';
import { artCandidate, dailyArtCandidates, getDailyArt } from '../lib/mail/daily-art';
import { ART_POOL } from '../lib/mail/daily-art-pool';

const DAY = 86_400_000;
const byPage = new Map(ART_POOL.map((piece) => [piece.sourceUrl, piece]));

describe('the wide frame of Home', () => {
  test('no date gets a pair, a panel, or a tall image, in any of its sources', () => {
    const start = Date.UTC(2026, 0, 1, 12);
    for (let day = 0; day < 4 * 366; day += 1) {
      const art = getDailyArt(start + day * DAY);
      for (const work of dailyArtCandidates(art)) {
        if (!work.sourceUrl) continue; // The bundled landscapes of the app.
        expect(WIDE_ART[work.sourceUrl]).toBeDefined();
      }
      expect(art.sourceUrl).toBeTruthy();
    }
  });

  test('each work that suits is one wide picture in the art list', () => {
    for (const [page, work] of Object.entries(WIDE_ART)) {
      expect(byPage.has(page)).toBe(true);
      expect(work.aspect).toBeGreaterThanOrEqual(1.25);
      expect(work.aspect).toBeLessThanOrEqual(3);
      expect(byPage.get(page)!.title).not.toMatch(
        /\b(pair|pendants?|diptych|triptych|polyptych|panels?|scroll|fan|portraits of)\b/i,
      );
    }
  });

  test('each museum keeps enough works, and a work that is not measured does not show', () => {
    for (const source of new Set(ART_POOL.map((piece) => piece.source)))
      expect(
        ART_POOL.filter((piece) => piece.source === source && suitsWideFrame(piece)).length,
      ).toBeGreaterThan(15);
    expect(suitsWideFrame({ sourceUrl: 'https://museum.example.org/new-work' })).toBe(false);
    const unknown = { ...ART_POOL[0], sourceUrl: 'https://museum.example.org/new-work' };
    expect(getDailyArt(Date.UTC(2026, 11, 25), [unknown]).imageUrl).toContain('/art/fallback-1.jpg');
  });

  test('a work whose title names a person says where the heads are', () => {
    for (const [page, work] of Object.entries(WIDE_ART))
      if (/\b(portrait of|women|woman|lady|girl|boys|madonna)\b/i.test(byPage.get(page)!.title))
        expect(work.heads).toBeDefined();
  });

  test('the heads stay in the opening, from a phone to the widest page', () => {
    for (const work of Object.values(WIDE_ART)) {
      if (!work.heads) continue;
      const [top, bottom] = work.heads;
      for (let opening = 1.4; opening <= WIDEST_OPENING; opening += 0.2) {
        const shown = Math.min(1, work.aspect / opening);
        const start = (artFocus(work) / 100) * (1 - shown);
        expect(start).toBeLessThanOrEqual(top + 0.02);
        expect(start + shown).toBeGreaterThanOrEqual(Math.min(bottom, top + shown) - 0.04);
      }
    }
  });

  test('a work without people keeps its middle, and the masthead uses the place of the work', () => {
    expect(artFocus(undefined)).toBe(50);
    expect(artFocus({ aspect: 1.5 })).toBe(50);
    const couple = ART_POOL.find((piece) => piece.title === 'Portrait of a Couple')!;
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <BriefMasthead
          generatedAt={Date.UTC(2026, 11, 25)}
          artwork={{ ...artCandidate(couple), fallbacks: [] }}
          plain
        />
      </QueryClientProvider>,
    );
    expect(html).toContain(`object-position:50% ${artFocus(WIDE_ART[couple.sourceUrl])}%`);
    expect(artFocus(WIDE_ART[couple.sourceUrl])).toBeLessThan(15);
  });
});
