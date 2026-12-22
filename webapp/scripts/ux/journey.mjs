import {join} from 'node:path';
import assert from 'node:assert/strict';

// Walk a single session end to end. Reviewers inspect the saved screens for
// readability, visual hierarchy and anything the numeric checks miss.
export async function checkJourney({page, site, btn, txt, outputDir}) {
  const capture = async name => {
    await page.waitForTimeout(300);
    await page.screenshot({path:join(outputDir, 'journey-' + name + '.png')});
  };
  await page.goto(site);
  await txt('课堂活动整理').click();
  await page.locator('.v3-timeline table').first().waitFor();
  await page.evaluate(() => { window.problems['/api/messages/search'] = 503; });
  await btn('打开全局搜索').click();
  await page.locator('input[name="global-search"]').fill('本月的复盘');
  const retry = page.locator('.cc-global-search-state.error button');
  await retry.waitFor();
  await page.evaluate(() => { delete window.problems['/api/messages/search']; });
  await retry.click();
  const hit = page.locator('.cc-global-search-result').filter({hasText:'本月的复盘'}).first();
  await hit.waitFor();
  await capture('1-search');
  await hit.click();
  await page.locator('.v3-shell-title').filter({hasText:'十二月项目复盘'}).waitFor();
  await page.locator('.v3-timeline').filter({hasText:'本月的复盘'}).waitFor();
  await capture('2-conversation');

  await btn('邀请好友获积分').click();
  await page.locator('#referrals-current-link:enabled').waitFor();
  const dialog = page.getByRole('dialog', {name:'邀请好友获积分'});
  const top = (await dialog.boundingBox()).y;
  for (const section of ['history', 'rules']) {
    const trigger = dialog.locator('#referrals-section-' + section);
    await trigger.click();
    await dialog.locator('#referrals-content-' + section).waitFor();
    assert(await trigger.evaluate(el => el.nextElementSibling?.querySelector('[role="region"]')?.id === el.getAttribute('aria-controls')
      || el.nextElementSibling?.id === el.getAttribute('aria-controls')), 'Content is not adjacent to the active heading');
    await capture('3-' + section);
    if (section === 'history') {
      const lastCode = dialog.locator('.oc-referrals-codes > li').last();
      await lastCode.scrollIntoViewIfNeeded();
      assert(await lastCode.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.left + 8, rect.bottom - 4));
      }), 'Last invite record is cut off');
    }
    assert(Math.abs(top - (await dialog.boundingBox()).y) <= 1, 'Referral dialog moved up');
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});

  await btn('个人工作台').click();
  await btn('打开 上课总结.md').waitFor();
  const tabs = page.locator('.cc-personal-categories');
  for (const [category, title] of [['图片','课堂活动截图.png'], ['应用','教学成果展示'], ['文件','上课总结.md']]) {
    await tabs.getByRole('button', {name:category, exact:true}).click();
    await btn('打开 ' + title).waitFor();
  }
  await capture('4-files');
  await btn('打开 上课总结.md').click();
  const preview = page.locator('.cc-personal-file-preview');
  await preview.frameLocator('iframe').getByText('教研组短版摘要').waitFor();
  await capture('5-preview');
  await page.goBack();
  await preview.waitFor({state:'hidden'});
  await btn('打开 上课总结.md').waitFor();
  await page.goForward();
  await preview.waitFor();
  await page.keyboard.press('Escape');
  await preview.waitFor({state:'hidden'});
  await btn('打开 上课总结.md').waitFor();
  assert.equal(await tabs.getByRole('button', {name:'文件'}).getAttribute('aria-pressed'), 'true');

  // Exercise real pointer hits where the filter overlaps the last card in the first row.
  await btn('打开应用与能力').click();
  const cards = page.locator('.cc-app-card');
  await cards.nth(2).waitFor();
  await btn('筛选').click();
  const panel = page.getByRole('group', {name:'应用筛选'});
  await panel.waitFor();
  await capture('6-app-filter');
  await panel.getByRole('button', {name:'来源 Agent'}).click();
  await page.getByRole('option', {name:'小巴'}).click();
  await btn('清除来源 Agent 筛选 小巴').waitFor();
  const manageable = panel.getByRole('switch', {name:'我可管理'});
  await manageable.getByText('我可管理').click();
  assert.equal(await manageable.getAttribute('aria-checked'), 'true');
  await manageable.locator('.oc-settings-switch').click();
  assert.equal(await manageable.getAttribute('aria-checked'), 'false');
  await manageable.press('Space');
  await btn('清除我可管理筛选').waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({state:'hidden'});
  assert.equal(await cards.count(), 1);
  assert.match(await cards.first().innerText(), /教学成果展示/);
  return {search:true, referrals:true, workbench:true, preview:true, appFilter:true};
}
