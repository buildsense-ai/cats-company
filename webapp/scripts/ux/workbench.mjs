import assert from 'node:assert/strict';
import {join} from 'node:path';

const fileRequests = page => page.evaluate(() => window.auditCalls
  .filter(({p}) => /\/files(\?|$)/.test(p)).map(({p}) => p));

// File results must scale with pages of files, not with conversation count.
export async function checkWorkbench({page, site, btn, txt, outputDir}) {
  await page.goto(site);
  await btn('个人工作台').click();
  await btn('打开 上课总结.md').waitFor();
  await page.waitForTimeout(950);
  const idle = await fileRequests(page);
  assert.deepEqual(idle, ['/api/workbench/files?limit=100']);
  const home = page.getByPlaceholder('搜索成果名称或会话');
  const start = Date.now();
  await home.fill('没有这个文件');
  await txt('没有找到匹配的成果。').waitFor();
  const emptyMs = Date.now() - start;
  assert.deepEqual(await fileRequests(page), idle);

  await txt('十二月项目复盘').click();
  await page.locator('.v3-timeline').filter({hasText:'本月的复盘'}).waitFor();
  await page.evaluate(() => {
    window.workbenchTestFile = {
      topic_id:'grp_510', message_id:51002, id:'51002:0', type:'file',
      created_at:'2025-08-02T23:45:00Z', name:'项目预算汇总.xlsx', url:'/uploads/files/budget.xlsx',
    };
    window.dispatchEvent(new Event('cc:data-changed'));
  });
  await btn('添加文件或图片').click();
  await txt('从工作台选择').click();
  const field = page.getByPlaceholder('搜索文件名或会话');
  await txt('上课总结.md').waitFor();
  const then = Date.now();
  await field.fill('预算汇总');
  const hit = txt('项目预算汇总.xlsx');
  await hit.waitFor();
  const hitMs = Date.now() - then;
  assert.equal((await fileRequests(page)).length, 2);
  await field.fill('查无此文件');
  await txt('没有匹配的文件').waitFor();
  await field.fill('预算汇总');
  await hit.click();
  await page.locator('.cc-workbench-picker').screenshot({path:join(outputDir, 'picker-hit.png')});
  await page.locator('.cc-workbench-add').click();
  await page.locator('.v3-composer').filter({hasText:'项目预算汇总.xlsx'}).waitFor();
  assert.deepEqual((await fileRequests(page)).slice(1),
    ['/api/workbench/files?limit=100', '/api/topics/grp_510/files?limit=100']);
  return {idle:idle.length, emptyMs, hitMs, rechecked:true};
}

export async function checkPhoneTable({page, site, btn, txt, outputDir}) {
  await page.goto(site);
  await btn('打开左侧栏').click();
  await txt('下季度提案').click();
  const expand = page.locator('.oc-table-frame button').first();
  await expand.waitFor();
  await page.waitForTimeout(600);
  // Playwright click scrolls off-screen controls into view. Check the real
  // visible target first so a button above the chat cannot accidentally pass.
  assert(await expand.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), 'Expand is unreachable at the end of the table');
  await expand.click();
  const viewport = page.locator('.oc-table-dialog .oc-table-scroll');
  await viewport.evaluate(el => { el.scrollLeft = el.scrollWidth; el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(200);
  assert(await viewport.evaluate(el => {
    const label = el.querySelector('tbody tr:last-child td:first-child');
    const heading = el.querySelector('thead th:first-child');
    return el.scrollLeft > 100 && [label, heading].every(node => {
      const r = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(r.x + 6, r.y + 6));
    });
  }), 'A row label or header disappeared after scrolling');
  await page.screenshot({path:join(outputDir, 'phone-table.png')});
  return {header:true, rowLabel:true};
}
