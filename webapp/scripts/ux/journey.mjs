import {join} from 'node:path';
import assert from 'node:assert/strict';

// Hold the acknowledgement until the optimistic layout has settled. Inspect
// every painted state across activation, including any transient banners.
export async function checkFirstTurn({page, site}) {
  let channel;
  await page.routeWebSocket(url => url.origin === site.replace('http:', 'ws:') && url.pathname === '/v0/channels',
    socket => { channel = socket; });
  await page.goto(site);
  const input = page.locator('.cc-empty-task textarea[name=message]');
  await input.fill('整理今天的待办事项');
  await page.locator('.cc-empty-task .v3-send:enabled').waitFor();
  await page.evaluate(() => {
    window.firstTurnGate = new Promise(resolve => { window.ackFirstTurn = resolve; });
    const query = selector => document.querySelector(selector);
    window.firstFrames = [];
    const sample = () => {
      const rect = query('.v3-message.is-self .v3-message-bubble')?.getBoundingClientRect();
      const box = query('.v3-composer-box')?.getBoundingClientRect();
      window.firstFrames.push({
        top:box?.top, height:box?.height, x:rect?.x, y:rect?.y,
        loading:Boolean(query('.cc-history-loading, .cc-empty-task .v3-attachment-notice')),
        peerTyping:Boolean(query('.v3-peer-typing')),
      });
      window.firstFrameId = requestAnimationFrame(sample);
    };
    sample();
  });
  await input.press('Enter');
  await page.locator('.cc-first-turn .v3-message.is-self').waitFor();
  // Keep the request pending past the old delayed status animation.
  await page.waitForFunction(() => window.auditCalls.some(call =>
    call.p === '/api/messages/send' && performance.now() - call.start >= 600));
  assert.equal(await page.locator('.cc-first-turn').getAttribute('aria-busy'), 'true');
  assert.equal(await page.locator('.cc-first-turn').getByText(/发送中/).count(), 0);
  assert.equal(await page.locator('.v3-working-label').count(), 0);
  await page.evaluate(() => {
    window.firstRosterGate = new Promise(resolve => { window.releaseRoster = resolve; });
    window.ackFirstTurn();
  });
  await page.locator('.v3-working-label').filter({hasText:'正在思考'}).waitFor();
  // The selected Agent can signal activity before the member list is available.
  const history = await page.waitForFunction(() => window.auditCalls.find(c => c.p.startsWith('/api/messages?') && c.end)?.p);
  const topic = new URL(await history.jsonValue(), site).searchParams.get('topic_id');
  assert(topic && channel, 'New task or local WebSocket missing');
  channel.send(JSON.stringify({info:{topic, from:'usr501', what:'kp'}}));
  const frames = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    cancelAnimationFrame(window.firstFrameId);
    window.releaseRoster();
    return window.firstFrames;
  });
  const final = frames.at(-1);
  const start = frames.findIndex(frame => frame.y != null);
  assert(start > 0 && final.top > frames[0].top, 'First message or docked composer missing');
  for (const [index, frame] of frames.entries()) {
    assert(!frame.peerTyping, 'Agent activity displayed as peer typing');
    assert(!frame.loading && frame.height <= Math.max(frames[0].height, final.height) + 1, 'Transient loading or composer resize');
    if (index < start) continue;
    assert(Math.abs(frame.height - final.height) <= 1, 'Composer resized after first message');
    assert(Math.abs(frame.x - final.x) <= 1 && Math.abs(frame.y - final.y) <= 6, 'First message disappeared or jumped');
    assert(frame.top >= frames[index - 1].top - 1, 'Composer moved backwards');
  }
  assert.equal(await page.locator('.v3-message.is-self').count(), 1);
  assert.equal(await page.locator('.v3-working-label').filter({hasText:'正在思考'}).count(), 1);
  return {frames:frames.length};
}

export async function checkFirstSendFailure({page, site}) {
  await page.goto(site);
  const input = page.locator('.cc-empty-task textarea[name=message]');
  const text = '帮我把今天的待办按优先级排一下。';
  await input.fill(text);
  await page.locator('.cc-empty-task .v3-send:enabled').waitFor();
  await page.evaluate(() => {
    window.firstTurnGate = Promise.resolve();
    window.problems['/api/messages/send'] = 503;
  });
  await input.press('Enter');
  const warning = page.getByRole('button', {name:'发送遇到问题，查看操作'});
  const menu = page.getByRole('menu', {name:'消息发送操作'});
  await warning.waitFor();
  await page.locator('.cc-first-turn .cc-message-anchor').evaluate(row =>
    Promise.all(row.getAnimations().map(animation => animation.finished)));
  assert.equal(await menu.count(), 0);
  const bubble = page.locator('.cc-first-turn .v3-message-bubble');
  const initial = await bubble.boundingBox();
  const icon = await warning.boundingBox();
  assert(Math.abs(icon.x + icon.width - initial.x) <= 1, 'Failure action detached from message');
  await warning.click();
  await menu.waitFor();
  assert.deepEqual(await bubble.boundingBox(), initial);
  assert((await menu.boundingBox()).y > initial.y + initial.height, 'Failure menu covers message');
  const retry = menu.getByRole('menuitem', {name:'重新发送'});
  const edit = menu.getByRole('menuitem', {name:'编辑消息'});
  const left = await retry.boundingBox();
  const right = await edit.boundingBox();
  assert(left.y === right.y && left.x + left.width <= right.x, 'Failure actions should share a row');
  await page.keyboard.press('ArrowRight');
  assert(await edit.evaluate(button => button === document.activeElement));
  await page.keyboard.press('Escape');
  assert(await warning.evaluate(button => button === document.activeElement));
  await warning.click();
  await page.evaluate(() => { delete window.problems['/api/messages/send']; });
  await retry.click();
  await page.locator('.v3-working-label').filter({hasText:'正在思考'}).waitFor();
  assert.equal(await page.locator('.v3-message.is-self').count(), 1);
  assert.equal(await warning.count(), 0);
  const calls = await page.evaluate(() => window.auditCalls.map(call => call.p));
  assert.equal(calls.filter(path => path === '/api/groups/create').length, 1);
  assert.equal(calls.filter(path => path === '/api/messages/send').length, 2);
  return {retried:true};
}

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
  await btn('返回上一个任务').click();
  const title = page.locator('.cc-inline-task-title');
  await title.filter({hasText:'课堂活动整理'}).waitFor();
  const forward = btn('前进到下一个任务');
  const right = await forward.boundingBox();
  const name = await title.boundingBox();
  assert(right.x >= name.x + name.width, 'Forward button must follow the task title');
  await forward.click();
  await title.filter({hasText:'十二月项目复盘'}).waitFor();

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
