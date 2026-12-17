import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';

const tasks = [
  ['课堂活动整理', '整理好了课堂记录。'],
  ['十二月项目复盘', '本月的复盘分为三个部分。'],
  ['下季度提案', '下季度提案，已整理第 27 条。'],
];
const draft = '仅本地测试的草稿';

function readingPosition(pane) {
  const {top, bottom} = pane.getBoundingClientRect();
  for (const row of pane.querySelectorAll('.cc-message-anchor[data-search-message-id]')) {
    const r = row.getBoundingClientRect();
    if (r.bottom > top && r.top < bottom) {
      return {id:row.dataset.searchMessageId, offset:Math.round(r.top - top)};
    }
  }
  return null;
}

// Runs inside Chromium. Query fresh elements each frame to catch transient unmounts.
function monitorSearch({id, draft, title}) {
  const stats = {frames:0, openFrames:0, closedFrames:0, maxShift:0, firstIssue:null};
  const selectors = {
    timeline:'.v3-timeline',
    message:'.v3-timeline .cc-message-anchor[data-search-message-id="' + id + '"]',
    composer:'.v3-composer-box',
    input:'textarea.v3-composer-input',
    title:'.v3-shell-title',
  };
  const baseline = {};
  let raf;
  function sample() {
    stats.frames++;
    const open = document.querySelector('input[name=global-search]')?.checkVisibility();
    if (open) stats.openFrames++;
    else if (stats.openFrames) stats.closedFrames++;
    const fail = reason => {
      stats.firstIssue ??= {frame:stats.frames, open:!!open, reason};
    };
    for (const [key, selector] of Object.entries(selectors)) {
      const el = document.querySelector(selector);
      if (!el?.checkVisibility({opacityProperty:true, visibilityProperty:true})) {
        fail(key + ' vanished');
        continue;
      }
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || Number(getComputedStyle(el).opacity) < 0.95) fail(key + ' faded');
      if (key === 'message' && !el.textContent.trim()) fail('blank message');
      if (key === 'input' && el.value !== draft) fail('draft changed');
      if (key === 'title' && !el.textContent.includes(title)) fail('task title changed');
      baseline[key] ??= box;
      for (const prop of ['x', 'y', 'width', 'height']) {
        const shift = Math.abs(box[prop] - baseline[key][prop]);
        stats.maxShift = Math.max(stats.maxShift, shift);
        if (shift > 1) fail(key + '.' + prop + ' moved by ' + shift + 'px');
      }
    }
    raf = requestAnimationFrame(sample);
  }
  sample();
  return () => {
    cancelAnimationFrame(raf);
    return stats;
  };
}

async function checkSearch(page, btn, shot, anchor) {
  const search = page.locator('input[name=global-search]');
  const trace = await page.evaluateHandle(monitorSearch, {id:anchor.id, draft, title:tasks[2][0]});
  let stats;
  try {
    await btn('打开全局搜索').click();
    await search.waitFor();
    await page.waitForTimeout(250);
    await shot('search');
    await page.keyboard.press('Escape');
    await search.waitFor({state:'hidden'});
    await page.waitForTimeout(300);
  } finally {
    stats = await trace.evaluate(stop => stop());
    await trace.dispose();
  }
  assert(stats.openFrames > 1 && stats.closedFrames > 1, 'Incomplete search trace ' + JSON.stringify(stats));
  assert.equal(stats.firstIssue, null, 'Unstable search frame ' + JSON.stringify(stats));
  return stats;
}

// On a return to the bottom, cached rows can be mounted in stages. The last
// message must be readable from the first frame with the destination title.
function monitorReturn([title, reply]) {
  const stats = {frames:0, maxGap:0, missing:0};
  let raf;
  function sample() {
    if (document.querySelector('.v3-shell-title')?.textContent.includes(title)) {
      const pane = document.querySelector('.v3-timeline');
      if (!pane?.textContent.includes(reply)) stats.missing++;
      else {
        stats.frames++;
        stats.maxGap = Math.max(stats.maxGap, pane.scrollHeight - pane.clientHeight - pane.scrollTop);
      }
    }
    raf = requestAnimationFrame(sample);
  }
  sample();
  return () => {
    cancelAnimationFrame(raf);
    return stats;
  };
}

async function checkTable(page, btn, shot) {
  const scroll = page.locator('.v3-timeline .oc-table-scroll').last();
  await scroll.evaluate(el => el.parentElement.scrollIntoView({block:'start'}));
  await shot('table-header');
  const width = await scroll.evaluate(el => {
    el.scrollLeft = el.scrollWidth;
    return {viewport:el.clientWidth, full:el.scrollWidth};
  });
  assert(width.full > width.viewport, 'Stress table should overflow only inside the table');
  await page.waitForFunction(() => {
    const el = document.querySelector('.v3-timeline .oc-table-scroll');
    return el && el.scrollLeft > 0 && el.scrollWidth - el.clientWidth - el.scrollLeft < 2;
  });
  const offset = await scroll.evaluate(el => el.scrollLeft);
  await shot('table');
  await btn('放大表格').click();
  const dialog = page.getByRole('dialog', {name:'表格预览'});
  await dialog.waitFor();
  assert.equal(await dialog.locator('th').count(), 8);
  assert.equal(await dialog.locator('tbody tr').count(), 12);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await scroll.evaluate(el => el.scrollLeft), offset, 'Table lost its horizontal position');
  return {...width, offset};
}

async function checkSidebarViewport(page, btn) {
  const desktop = page.viewportSize();
  const sidebar = page.locator('#catsco-function-sidebar');
  const backdrop = page.locator('.v3-mobile-sidebar-backdrop');
  const main = page.locator('.v3-main');
  await btn('收起左侧栏').click();
  await btn('展开左侧栏').waitFor();
  await sidebar.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const rail = await sidebar.boundingBox();

  await page.setViewportSize({width:390, height:844});
  await backdrop.waitFor({state:'attached'});
  const box = await main.boundingBox();
  assert(Math.abs(box.x) < 1 && Math.abs(box.width - 390) < 1, 'Desktop rail left space on mobile');
  assert(await backdrop.isDisabled(), 'Closed drawer still intercepts input');
  await page.emulateMedia({reducedMotion:'reduce'});
  await btn('打开左侧栏').click();
  const drawer = await sidebar.boundingBox();
  assert(Math.abs(drawer.x) < 1 && Math.abs(drawer.width - (await main.boundingBox()).x) < 1,
    'Reduced motion left the drawer and chat out of sync');
  await backdrop.click({position:{x:370, y:400}});
  await btn('打开左侧栏').waitFor();
  await page.setViewportSize(desktop);
  await btn('展开左侧栏').waitFor();
  assert.equal((await sidebar.boundingBox()).width, rail.width, 'Mobile menu changed desktop preference');
}

async function checkHistory(page, btn, shot) {
  const list = page.locator('.v3-chat-list').first();
  const rows = list.locator(':scope > .cc-history-item');
  const initial = await rows.count();
  assert(initial >= 100, 'Expected long task history, got ' + initial);
  const scroll = () => list.evaluate(el => el.scrollTop);
  await list.evaluate(el => { el.scrollTop = 4500; });
  await page.waitForTimeout(450);
  const saved = await scroll();
  assert(saved > 3000, 'Could not scroll task history, scrollTop=' + saved);
  const topic = await list.evaluate(el => {
    const target = el.getBoundingClientRect().top + el.clientHeight / 2;
    return Array.from(el.querySelectorAll(':scope > .cc-history-item'))
      .find(row => row.getBoundingClientRect().top >= target)?.dataset.historyTopic;
  });
  assert(topic, 'No task at history viewport midpoint');
  const row = list.locator('[data-history-topic="' + topic + '"]');
  await row.hover();
  await row.locator('.v3-history-menu-trigger').click();
  const menu = page.locator('.cc-sidebar-floating-menu').first();
  await menu.waitFor();
  await shot('menu');
  const box = await menu.boundingBox();
  const view = page.viewportSize();
  assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width + 1 &&
    box.y + box.height <= view.height + 1, 'Menu outside viewport ' + JSON.stringify(box));
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  const closed = await scroll();
  assert(Math.abs(saved - closed) <= 3, 'Menu moved task history ' + saved + ' -> ' + closed);
  await row.locator('button.cc-sidebar-row-main').click();
  await list.locator('.active[data-history-topic="' + topic + '"]').waitFor();
  await page.waitForTimeout(350);
  const before = await scroll();
  await page.keyboard.press('Control+b');
  await btn('展开左侧栏').waitFor();
  await page.waitForTimeout(350);
  await page.keyboard.press('Control+b');
  await btn('收起左侧栏').waitFor();
  await page.waitForTimeout(550);
  const restored = await scroll();
  assert(Math.abs(before - restored) <= 3, 'Sidebar lost its place ' + before + ' -> ' + restored);

  // Offscreen rows may have estimated heights until Chromium paints the end of the list.
  for (let pass = 0; pass < 2; pass++) {
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(350);
  }
  assert.equal(await rows.count(), initial, 'Reached end without asking to expand, task count changed');
  const more = list.locator('.cc-conversation-more');
  const bounds = await list.boundingBox();
  const inside = rect => rect && rect.y >= bounds.y - 1 && rect.y + rect.height <= bounds.y + bounds.height + 1;
  const button = await more.boundingBox();
  assert(inside(button), 'More tasks button unreachable ' + JSON.stringify({button, bounds}));
  await more.click();
  await rows.nth(initial).waitFor({state:'attached'});
  await page.waitForTimeout(450);
  const expanded = await rows.count();
  const firstNew = await rows.nth(initial).boundingBox();
  assert(expanded > initial && inside(firstNew), 'Expansion skipped new rows ' +
    JSON.stringify({initial, expanded, firstNew, bounds}));
  await shot('expanded');
  await list.evaluate(el => { el.scrollTop = 0; });
  return {topic, initial, expanded, saved, closed, before, restored};
}

export async function checkStability({page, txt, btn, site, outputDir, theme}) {
  await mkdir(outputDir, {recursive:true});
  const shot = name => page.screenshot({path:join(outputDir, theme + '-stability-' + name + '.png')});
  const pane = page.locator('.v3-timeline');
  const input = page.locator('textarea.v3-composer-input').first();
  async function verifyTask(index, expectedDraft) {
    const [name, answer] = tasks[index];
    await page.locator('.v3-shell-title').filter({hasText:name}).waitFor();
    await pane.locator('.cc-message-anchor').filter({hasText:answer}).first().waitFor({state:'attached'});
    await page.waitForTimeout(450);
    assert.equal(await input.inputValue(), expectedDraft, 'Wrong draft in ' + name);
    const content = await pane.textContent();
    for (const [other, reply] of tasks) {
      assert.equal(content.includes(reply), name === other, 'Unexpected messages from ' + other + ' in ' + name);
    }
  }
  let stage = 'open long task';
  try {
    await page.goto(site);
    await txt(tasks[2][0]).click();
    await verifyTask(2, '');
    stage = 'restore cached history at the bottom';
    await txt(tasks[0][0]).click();
    await verifyTask(0, '');
    const trace = await page.evaluateHandle(monitorReturn, tasks[2]);
    await txt(tasks[2][0]).click();
    await verifyTask(2, '');
    const restore = await trace.evaluate(stop => stop());
    await trace.dispose();
    assert(restore.frames > 1 && restore.missing === 0 && restore.maxGap < 2,
      'Cached conversation moved or flashed ' + JSON.stringify(restore));
    assert(await pane.locator('.cc-message-anchor').count() >= 50, 'Incomplete cached history');
    stage = 'inspect wide table';
    const table = await checkTable(page, btn, shot);
    const verifyColumn = async () => {
      const offset = await pane.locator('.oc-table-scroll').last().evaluate(el => el.scrollLeft);
      assert.equal(offset, table.offset, 'Lost horizontal reading position on task switch');
    };
    stage = 'composer pointer focus';
    await input.click();
    if (theme !== 'liquid') {
      // Verify the painted edge actually changes after clicking a real textarea.
      // An animation name by itself won't catch a missing angle registration.
      const edge = () => input.evaluate(el => {
        const box = el.closest('.v3-composer-box');
        const ring = getComputedStyle(box, '::before');
        return { gradient:ring.backgroundImage, opacity:Number(ring.opacity), outline:getComputedStyle(box).outlineStyle };
      });
      const start = await edge();
      await page.waitForTimeout(350);
      const focused = await edge();
      assert(focused.opacity > 0 && focused.gradient !== 'none' && focused.gradient !== start.gradient,
        'Composer edge did not move after pointer focus');
      assert.equal(focused.outline, 'none', 'Static outline covers the composer edge');
    }
    await input.fill(draft);
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 670; });
    await page.waitForTimeout(350);
    const anchor = await pane.evaluate(readingPosition);
    assert(anchor?.id, 'No visible reading anchor');
    await shot('reading');

    stage = 'open and close search';
    const search = await checkSearch(page, btn, shot, anchor);
    assert.deepEqual(await pane.evaluate(readingPosition), anchor, 'Search lost reading position');
    stage = 'switch away and return';
    await txt(tasks[0][0]).click();
    await verifyTask(0, '');
    await txt(tasks[2][0]).click();
    await verifyTask(2, draft);
    assert.deepEqual(await pane.evaluate(readingPosition), anchor, 'Switch lost reading position');
    await verifyColumn();

    stage = 'deep history and task menu';
    const history = await checkHistory(page, btn, shot);
    stage = 'rapid task switches';
    for (const [name] of tasks) await txt(name).click();
    await verifyTask(2, draft);
    assert.deepEqual(await pane.evaluate(readingPosition), anchor, 'Rapid switches lost reading position');
    await verifyColumn();
    await shot('restored');
    if (theme === 'light') {
      stage = 'desktop rail to mobile drawer and back';
      await checkSidebarViewport(page, btn);
    }
    return {anchor, search, history, table, restore, draftRestored:true, rapidSwitch:true};
  } catch (error) {
    await shot('failure').catch(() => {});
    throw new Error('[' + theme + '] ' + stage + ': ' + error.message, {cause:error});
  }
}
