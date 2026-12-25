import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentSaveStatus } from '../components/files/DocumentSaveStatus';

const files = readFileSync('components/files/FilesSurface.tsx', 'utf8');
const quiet = {
  applying: false,
  saving: false,
  error: false,
  recovered: false,
  dirty: false,
  googleBehind: false,
};
const button = (props: Partial<typeof quiet>) =>
  new JSDOM(renderToStaticMarkup(<DocumentSaveStatus {...quiet} {...props} />)).window.document.querySelector(
    'button',
  );
/** The text that a person can see without a hover. */
const visible = (props: Partial<typeof quiet>) =>
  button(props)?.querySelector('span[aria-hidden]')?.textContent ?? '';

describe('the save status', () => {
  test('a saved document shows one mark and no version number', () => {
    expect(button({})?.getAttribute('aria-label')).toBe('Saved');
    expect(visible({})).toBe('');
  });

  test('a failed save says so without a hover', () => {
    expect(button({ error: true })?.getAttribute('aria-label')).toBe(
      'Not saved. Your changes are kept here.',
    );
    expect(visible({ error: true })).toBe('Not saved');
    expect(button({ error: true })?.className).toContain('--color-danger');
  });

  test('a Google file that is behind is named', () => {
    expect(button({ googleBehind: true })?.getAttribute('aria-label')).toBe(
      'Saved. The Google file does not have these changes yet.',
    );
  });
});

describe('the file list', () => {
  test('has no item count, no size, no healthy mark, and no setup words', () => {
    for (const gone of ['formatBytes', 'visibleItems.length === 1', 'Connected', 'Setup needed', 'OAuth'])
      expect(files).not.toMatch(new RegExp(`[>'"\`( ]${gone}[<'"\`( ]`));
  });

  test('a drive that cannot be read says why in the danger colour', () => {
    expect(files).toContain('{failure.connection}: {failure.message}');
    expect(files).toContain('text-[var(--color-danger)]');
  });
});
