import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const origin = 'http://127.0.0.1:18848';
const artifacts = await mkdtemp('/tmp/albatross-jev-ui-');
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || chromium.executablePath(),
  args: ['--no-sandbox'],
});
const evidence = [];
try {
  for (const width of [390, 768, 1440]) {
    await fetch(`${origin}/__preview/reset`);
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin);
    await page.getByRole('heading', { name: 'Mail sorting', exact: true }).waitFor();
    assert.equal(await page.getByRole('switch').count(), 6);
    const picker = page.getByRole('combobox', { name: /Sorting model/ });
    assert.equal(await picker.inputValue(), 'jev-1.13');
    await picker.selectOption('tev1-4b');
    await page.getByText('Model changed. Albatross sorts recent mail again.').waitFor();
    await page.waitForFunction(() => document.querySelector('#classifier-model')?.value === 'tev1-4b');
    const selectCall = (await (await fetch(`${origin}/__preview/state`)).json()).calls.at(-1);
    assert.deepEqual(selectCall, { action: 'selectClassifier', classifierId: 'tev1-4b', revision: 0 });
    assert.equal(
      await page
        .getByRole('switch', { name: 'Offers and event invitations in the Brief', exact: true })
        .getAttribute('aria-checked'),
      'false',
    );
    const promo = page.getByRole('switch', {
      name: 'Offers and event invitations in the Brief',
      exact: true,
    });
    await promo.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(
      () => document.querySelector('#jev-briefPromotions')?.getAttribute('aria-checked') === 'true',
    );
    await page.getByRole('combobox', { name: 'Remind me about unanswered mail after' }).selectOption('7');
    await page.waitForFunction(() => document.querySelector('#jev-follow-up')?.value === '7');
    await page.getByRole('textbox', { name: 'Correction value' }).fill('athletics@university.test');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'Remove correction for athletics@university.test' }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: 'Correction value' }).inputValue(), '');
    let state = await (await fetch(`${origin}/__preview/state`)).json();
    assert.equal(state.state.preferences.followUpDays, 7);
    assert.equal(state.state.preferences.briefPromotions, true);
    assert.equal(state.state.corrections[0].scope, 'sender');
    await page.getByRole('textbox', { name: 'Correction value' }).fill('athletics@university.test');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#jev-correction-value')?.value === '');
    state = await (await fetch(`${origin}/__preview/state`)).json();
    assert.equal(state.state.corrections.length, 1);
    await page.reload();
    await page.getByRole('button', { name: 'Remove correction for athletics@university.test' }).waitFor();
    assert.equal(
      await page
        .getByRole('switch', { name: 'Offers and event invitations in the Brief', exact: true })
        .getAttribute('aria-checked'),
      'true',
    );
    await page.getByRole('button', { name: 'Sort recent mail again' }).click();
    await page.getByText('Albatross sorts your recent mail again. This can take some minutes.').waitFor();
    await page.getByText('Please confirm the budget by Friday.', { exact: true }).waitFor();
    await page.locator('summary').filter({ hasText: '1 more conversation' }).click();
    await page.getByRole('button', { name: /Older request still needs a reply/ }).click();
    assert.equal(await page.locator('#opened-thread').innerText(), 'account-a:older-request');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (theme) => document.documentElement.classList.toggle('dark', theme === 'dark'),
        theme,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        `${width}/${theme}: no horizontal overflow`,
      );
      await page.screenshot({ path: `${artifacts}/jev-${width}-${theme}.png`, fullPage: true });
    }
    await page.getByRole('switch', { name: 'Show why mail needs attention' }).click();
    await page.waitForFunction(
      () => document.querySelector('#jev-showExplanations')?.getAttribute('aria-checked') === 'false',
    );
    await page.getByRole('button', { name: 'Remove correction for athletics@university.test' }).click();
    await page
      .getByRole('button', { name: 'Remove correction for athletics@university.test' })
      .waitFor({ state: 'detached' });
    state = await (await fetch(`${origin}/__preview/state`)).json();
    assert(state.calls.some((c) => c.action === 'reprocess'));
    assert.equal(state.state.corrections.length, 0);
    await page.goto(`${origin}/?setup=true`);
    await page.getByText('Connect your OpenRouter key to start classifying.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sort recent mail again' }).isDisabled(), true);
    assert.deepEqual(errors, []);
    evidence.push({
      width,
      keyboardToggle: true,
      preferencesSurviveReload: true,
      corrections: true,
      recheck: true,
      evidence: true,
      backlogNavigation: true,
      modelPicker: true,
      horizontalOverflow: false,
    });
    await page.close();
  }
  await writeFile(`${artifacts}/evidence.json`, JSON.stringify({ passed: true, evidence }, null, 2));
  console.log(JSON.stringify({ passed: true, artifacts, evidence }, null, 2));
} finally {
  await browser.close();
}
