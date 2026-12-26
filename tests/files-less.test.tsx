import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocumentHistory } from '../components/files/DocumentEditor';
import { DocumentSaveStatus } from '../components/files/DocumentSaveStatus';
import { FileActions, ProviderConnectionRow } from '../components/files/FilesSurface';
import { ItemActionList, type ItemMenu } from '../components/item-actions/ItemMenu';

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
    // Words or a mark, not both in one button.
    expect(button({ error: true })?.querySelector('svg')).toBeNull();
    expect(button({})?.querySelector('svg')).not.toBeNull();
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

  test('a drive that cannot be read says so, with or without a reason from the drive', () => {
    const row = (connection: object) =>
      new JSDOM(
        renderToStaticMarkup(
          <ProviderConnectionRow
            provider={{ id: 'onedrive', label: 'OneDrive', configured: true, connected: true } as any}
            connections={[
              {
                connectionId: 'c',
                provider: 'onedrive',
                accountEmail: 'sam@example.com',
                ...connection,
              } as any,
            ]}
            onDisconnect={() => {}}
          />,
        ),
      ).window.document.querySelector('p');
    expect(row({ status: 'connected' })).toBeNull();
    expect(row({ status: 'error', error: 'The sign-in ended.' })?.textContent).toBe('The sign-in ended.');
    const silent = row({ status: 'error' });
    expect(silent?.textContent).toBe('Albatross cannot read this drive. Connect it again.');
    expect(silent?.className).toContain('--color-danger');
  });
});

describe('the menu of a file', () => {
  /** The item actions that the menu of this file offers. */
  const offered = (file: { provider: 'icloud' | 'google_drive'; isFolder: boolean }) => {
    const menu = FileActions({ item: { id: 'f', name: 'Lease.pdf', ...file } as any, onOpen: () => {} });
    const { item, exclude } = menu.props as Parameters<typeof ItemMenu>[0];
    const page = new JSDOM(
      renderToStaticMarkup(<ItemActionList item={item} exclude={exclude} itemClassName="line" />),
    ).window.document;
    return [...page.querySelectorAll('button')].map((button) => button.dataset.itemAction);
  };

  test('a file that is only on this device has no Ask: Albatross cannot read it', () => {
    expect(offered({ provider: 'google_drive', isFolder: false })).toEqual(['make_task', 'ask']);
    expect(offered({ provider: 'icloud', isFolder: false })).toEqual(['make_task']);
    for (const provider of ['icloud', 'google_drive'] as const)
      expect(offered({ provider, isFolder: true })).toEqual([]);
  });
});

describe('the version list', () => {
  test('two saves in the same second have different marks, and each restore names its version', () => {
    const client = new QueryClient();
    const saved = { title: 'Plan', actor: 'user', reason: 'autosave', createdAt: 1_790_000_000_000 };
    client.setQueryData(['document-history', 'doc', 3], {
      revisions: [3, 2, 1].map((revision) => ({ ...saved, revision })),
    });
    const page = new JSDOM(
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <DocumentHistory
            documentId="doc"
            currentRevision={3}
            blocked={false}
            onRestoring={() => {}}
            onClose={() => {}}
            onRestored={async () => {}}
          />
        </QueryClientProvider>,
      ),
    ).window.document;
    const rows = [...page.querySelectorAll('article')];
    expect(rows.map((row) => row.querySelector('time + span')?.textContent)).toEqual([
      'Current',
      'Version 2',
      'Version 1',
    ]);
    expect(rows.map((row) => row.querySelector('button')?.getAttribute('aria-label'))).toEqual([
      undefined,
      'Restore version 2',
      'Restore version 1',
    ]);
    // The words of the row stay the same.
    expect(rows[1].querySelector('p')?.textContent).toBe('You edited this');
  });
});
