import { describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { BriefSection } from '../components/settings/BriefSection';
import { BRIEF_EMAIL_UNAVAILABLE_REASON, type BriefPreferences } from '../lib/brief/preferences';

function render(preferences: BriefPreferences) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['brief-preferences'], preferences);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <BriefSection />
    </QueryClientProvider>,
  );
}

const base: BriefPreferences = {
  deliveryHour: 8,
  weekendMode: 'light',
  weeklyReview: true,
  emailEnabled: false,
  timezone: 'America/New_York',
  email: { available: true, reason: null },
};

describe('Daily Brief settings', () => {
  test('each row shows its value once, and a saved page has no status text', () => {
    const html = render({ ...base, weekendMode: 'full' });
    expect(html).toContain('America/New York time. Change the zone in Notifications.');
    expect(html).not.toContain('Saved');
    expect(html).not.toContain('Saturday and Sunday get');
  });

  test('renders the delivery rows and an enabled email switch when email is set up', () => {
    const html = render(base);
    expect(html).toContain('Delivery time');
    expect(html).toContain('Only replies you owe, what is due, and your calendar.');
    expect(html).toContain('Weekly review on Sunday');
    expect(html).toContain('Send each edition by email');
    expect(html).not.toContain(BRIEF_EMAIL_UNAVAILABLE_REASON);
    expect(html).not.toMatch(/\bAI\b/);
  });

  test('disables the email switch with the reason when email is not set up', () => {
    const html = render({ ...base, email: { available: false, reason: BRIEF_EMAIL_UNAVAILABLE_REASON } });
    expect(html).toContain(BRIEF_EMAIL_UNAVAILABLE_REASON);
    expect(html).toMatch(/role="switch"[^>]*disabled=""[^>]*id="brief-email"/);
  });
});
