import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MailReason } from '../components/thread/JevMailDetails';
import { SETTINGS_TABS } from '../lib/albatross/teach-ui';
import type { JevAssessment } from '../lib/jev/contract';

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), 'utf8');

const assessment = {
  status: 'uncertain',
  purpose: 'conversation',
  model: 'invented/model-1',
  obligations: [
    { kind: 'reply', evidence: { messageId: 'm1', text: 'Can you confirm the date by Friday?' } },
  ],
  meaningfulChange: false,
} as unknown as JevAssessment;

describe('why a mail is here', () => {
  test('shows the reason and the words of the mail, and no internal value', () => {
    const html = renderToStaticMarkup(createElement(MailReason, { assessment }));
    expect(html).toContain('An unresolved request needs your reply.');
    expect(html).toContain('The request');
    expect(html).toContain('Can you confirm the date by Friday?');
    expect(html).not.toContain('invented/model-1');
    expect(html).not.toContain('uncertain');
    expect(html).not.toContain('·');
  });

  test('the reason is one step away in the More menu, not a box above the mail', () => {
    const thread = read('components/thread/ThreadView.tsx');
    expect(thread).toContain('Why this mail is here');
    expect(thread).toContain('onSelectAfterClose={() => setReasonOpen(true)}');
    expect(thread).not.toContain('<JevMailDetails');
  });

  test('the settings tab says what it does', () => {
    expect(SETTINGS_TABS.find((tab) => tab.id === 'jev')?.label).toBe('Mail sorting');
  });
});

describe('the thread summary', () => {
  test('names no model and offers a retry only after a failure', () => {
    const thread = read('components/thread/ThreadView.tsx');
    expect(thread).not.toContain('summaryModel');
    expect(thread).not.toContain('Model that generated this summary');
    expect(thread).not.toContain('No summary yet');
    expect(thread).toContain('Albatross could not write a summary of this thread.');
  });
});
