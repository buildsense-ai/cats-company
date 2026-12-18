// After npm run build, run node scripts/ux/tide-drag.mjs against the local fixture.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { openBrowser } from './browser.mjs';

export async function checkTideDrag({page, errors, site}) {
  page.setDefaultTimeout(5000);
  await page.goto(site);
  const first = page.locator('.cc-history-item').first();
  const bin = page.locator('.tide-recent > button');
  const topic = await first.getAttribute('data-history-topic');
  const original = page.locator('[data-history-topic="' + topic + '"]');
  async function drag(cancel) {
    const from = await first.locator('.cc-sidebar-row-main').boundingBox();
    const to = await bin.boundingBox();
    await page.mouse.move(from.x + 40, from.y + 12);
    await page.mouse.down();
    await page.mouse.move(to.x + 32, to.y + 14, { steps: 24 });
    await page.locator('.q-task-flight[data-over="trash"]').waitFor();
    await page.locator('.tide-recent[data-tide-drop="active"]').waitFor();
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.locator('.q-task-flight').waitFor({ state: 'detached' });
  }
  await drag(true);
  assert.equal(await first.getAttribute('data-history-topic'), topic);
  await drag(false);
  await original.waitFor({ state: 'detached' });
  await page.reload();
  await first.waitFor();
  assert.equal(await original.count(), 0);
  await bin.click();
  await page.locator('.tide-recent div button').click();
  await original.waitFor();
  await original.click();
  await page.locator('.v3-message').first().waitFor();
  assert.deepEqual(errors, []);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lab = await openBrowser();
  try {
    const session = await lab.prepare({theme:'tide', tasks:520});
    await checkTideDrag({...session, site:lab.site});
  } finally {
    await lab.close();
  }
}
