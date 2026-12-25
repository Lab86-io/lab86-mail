import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = process.env.ALBATROSS_STYLE_PREVIEW_URL || 'http://127.0.0.1:18859';
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  headless: true,
  args: ['--no-sandbox'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin);
  await page.locator('[data-mail-thread-row]').first().waitFor();
  await page.evaluate(() => window.workspacePreview.state().setRailOpen(false));
  const mailStyles = await page
    .locator('[data-mail-thread-row]')
    .first()
    .evaluate((row) => {
      const style = getComputedStyle(row);
      const divider = getComputedStyle(row, '::after');
      const frame = document.querySelector('[data-mail-frame]');
      return {
        border: style.borderBottomWidth,
        dividerHeight: divider.height,
        dividerRadius: divider.borderRadius,
        searchPadding: getComputedStyle(frame.children[1]).paddingLeft,
        pageBackground: getComputedStyle(document.querySelector('.workspace-panel')).backgroundColor,
        mailBackground: getComputedStyle(frame).backgroundColor,
        bodyBackground: getComputedStyle(document.body).backgroundColor,
        dateBackground: getComputedStyle(document.querySelector('[data-mail-date-group]')).backgroundColor,
      };
    });
  assert.equal(mailStyles.border, '0px');
  assert.equal(mailStyles.dividerHeight, '1px');
  assert.equal(mailStyles.dividerRadius, '0px');
  assert.equal(mailStyles.searchPadding, '12px');
  assert.equal(mailStyles.mailBackground, mailStyles.pageBackground);
  assert.equal(mailStyles.pageBackground, mailStyles.bodyBackground);
  assert.equal(mailStyles.dateBackground, mailStyles.pageBackground);
  await page.locator('[data-assistant-launcher]').click();
  const header = page.locator('[data-assistant-header]:visible');
  await header.waitFor();
  assert.equal(await header.evaluate((element) => getComputedStyle(element).borderTopWidth), '0px');
  assert.equal(
    await header.evaluate((element) => getComputedStyle(element).backgroundColor),
    'rgba(0, 0, 0, 0)',
  );
  // The title opens the past chats. The controls stand at the right, with no boxes, apart and in view.
  assert.equal(await header.locator('button[data-variant="outline"]').count(), 0);
  const headerBounds = await header.boundingBox();
  const controlBounds = await header.locator('button').evaluateAll((buttons) =>
    buttons.map((button) => {
      const { left, right, height } = button.getBoundingClientRect();
      return { left, right, height };
    }),
  );
  assert.ok(controlBounds.length >= 3, 'The header has the title, a size control, and Close');
  assert.ok(controlBounds.at(-1).right <= headerBounds.x + headerBounds.width);
  for (const [index, control] of controlBounds.entries()) {
    assert.ok(control.height >= 24);
    if (index) assert.ok(control.left >= controlBounds[index - 1].right);
  }
  // One companion waits in the empty chat, and its wings may leave its box.
  const companion = page.locator('[data-assistant-chat] .companion');
  assert.equal(await companion.count(), 1);
  assert.equal(await companion.evaluate((element) => getComputedStyle(element).overflow), 'visible');
  await page.screenshot({ path: '/tmp/albatross-style-mail-chat-light.png' });
  await page.evaluate(() => {
    document.documentElement.classList.replace('light', 'dark');
    document.documentElement.style.setProperty('--surface-tint', '0.25');
    document.documentElement.style.setProperty('--depth-spread', '1.6');
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/albatross-style-mail-chat-dark.png' });
  await page.evaluate(() => {
    window.workspacePreview.state().setAiBarOpen(false);
    window.workspacePreview.state().setRailOpen(true);
    document.documentElement.style.setProperty('--radius-ui', '18px');
    document.documentElement.style.setProperty('--corner-shape-ui', 'squircle');
  });
  await page.getByRole('button', { name: 'Resize navigation rail' }).waitFor();
  const rail = await page.locator('.rail-wash').evaluate((element) => {
    return {
      curve: getComputedStyle(element, '::after').content,
      background: getComputedStyle(element).backgroundColor,
      canvas: getComputedStyle(document.querySelector('.app-paper')).backgroundColor,
      sharedCanvas: element.closest('.app-paper') === document.querySelector('[data-slot="sidebar-wrapper"]'),
      border: getComputedStyle(element).borderRightWidth,
    };
  });
  assert.equal(rail.curve, 'none');
  assert.equal(rail.border, '0px');
  assert.equal(rail.background, 'rgba(0, 0, 0, 0)');
  assert.equal(rail.sharedCanvas, true);
  await page.screenshot({ path: '/tmp/albatross-style-frame-dark.png' });
  await page.evaluate(() => document.documentElement.classList.replace('dark', 'light'));
  await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/albatross-style-frame-light.png' });
  await page.evaluate(() => {
    document.documentElement.classList.replace('light', 'dark');
    window.workspacePreview.state().setRailOpen(false);
  });
  await page.evaluate(() => {
    window.workspacePreview.state().setAiBarOpen(false);
    window.workspacePreview.state().setPrimaryView('files');
  });
  await page.getByRole('textbox', { name: 'Search files' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Files', exact: true }).count(), 0);
  const filesSearch = await page.getByRole('textbox', { name: 'Search files' }).boundingBox();
  assert.ok(filesSearch.width > 700);
  await page.screenshot({ path: '/tmp/albatross-style-files-dark.png' });
  await page.goto(`${origin}/?review=styles`);
  await page.getByRole('button', { name: 'Brief preview', exact: true }).click();
  await page.evaluate(() => document.documentElement.classList.replace('light', 'dark'));
  await page.waitForTimeout(250);
  await page.locator('[data-brief-letter-row]').first().waitFor();
  const briefLane = page.locator('.brief-letter-lane').first();
  assert.notEqual(await briefLane.evaluate((element) => getComputedStyle(element).boxShadow), 'none');
  await briefLane.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: '/tmp/albatross-style-brief-dark.png' });

  await page.getByRole('button', { name: 'Work preview', exact: true }).click();
  await page.getByRole('button', { name: 'Open check-in', exact: true }).waitFor();
  const door = page.locator('[data-assistant-launcher]');
  const launcher = await door.evaluate((element) => {
    const copy = element.querySelector('.assistant-launcher__copy');
    return {
      right: element.getBoundingClientRect().right,
      shortcutLeft: element.querySelector('kbd').getBoundingClientRect().left,
      shortcutRight: element.querySelector('kbd').getBoundingClientRect().right,
      copyRight: copy.getBoundingClientRect().right,
      overflow: copy.scrollWidth - copy.clientWidth,
    };
  });
  assert.ok(launcher.copyRight <= launcher.shortcutLeft);
  assert.ok(launcher.shortcutRight <= launcher.right);
  assert.ok(launcher.overflow <= 1, `Launcher clips ${launcher.overflow}px`);
  const pose = () => door.locator('.companion').getAttribute('data-pose');
  assert.equal(await pose(), 'rest');
  await door.hover();
  assert.equal(await pose(), 'listen');
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const mode of ['light', 'dark']) {
    for (const depth of [0.4, 1, 1.6]) {
      await page.evaluate(
        ({ mode, depth }) => {
          document.documentElement.classList.toggle('dark', mode === 'dark');
          document.documentElement.style.setProperty('--depth-spread', String(depth));
          document.documentElement.style.setProperty('--radius-ui', '18px');
          document.documentElement.style.setProperty('--corner-shape-ui', 'squircle');
        },
        { mode, depth },
      );
      const surface = await page.locator('.workspace-panel').evaluate((element) => ({
        page: getComputedStyle(element).backgroundColor,
        card: getComputedStyle(element.querySelector('ul')).backgroundColor,
        radius: getComputedStyle(element.querySelector('button')).borderRadius,
        chipRadius: getComputedStyle(element.querySelector('[data-state]')).borderRadius,
      }));
      assert.notEqual(surface.page, surface.card);
      assert.equal(surface.radius, '18px');
      assert.equal(surface.chipRadius, '18px');
    }
  }
  await page.screenshot({ path: '/tmp/albatross-style-work-dark.png' });
  await page.getByRole('button', { name: 'Notifications preview', exact: true }).click();
  const title = await page.getByRole('heading', { name: 'Notifications', exact: true }).boundingBox();
  const filters = await page.getByRole('group', { name: 'Filter notifications' }).boundingBox();
  assert.ok(Math.abs(title.y + title.height / 2 - filters.y - filters.height / 2) < 2);
  await page.getByRole('button', { name: 'Questions', exact: false }).click();
  assert.equal(
    await page.getByRole('button', { name: 'Questions', exact: false }).getAttribute('aria-pressed'),
    'true',
  );
  await page.screenshot({ path: '/tmp/albatross-style-notifications-dark.png' });
  await page.getByRole('button', { name: 'Open check-in', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Review the studio proposal work', exact: false }).click();
  const selected = page.getByRole('dialog').locator('[aria-pressed="true"]');
  assert.equal(await selected.count(), 1);
  const modal = await page.getByRole('dialog').evaluate((element) => ({
    surface: getComputedStyle(element).backgroundColor,
    section: getComputedStyle(element.querySelector('section')).backgroundColor,
    input: getComputedStyle(element.querySelector('textarea')).backgroundColor,
  }));
  assert.equal(new Set(Object.values(modal)).size, 3);
  await page.screenshot({ path: '/tmp/albatross-style-checkin-dark.png' });
  await page.evaluate(() => document.documentElement.classList.replace('dark', 'light'));
  await page.waitForTimeout(250);
  await page.screenshot({ path: '/tmp/albatross-style-checkin-light.png' });
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await page.getByRole('dialog').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  assert.deepEqual(errors, []);
  console.log(
    'Passed: surface hierarchy, straight dividers, custom corners, toolbar spacing, launcher and companion, notification filters, check-in states, and narrow layouts.',
  );
} finally {
  await browser.close();
}
