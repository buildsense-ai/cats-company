// Run after npm run build. Only the local fixture is used, with external requests blocked.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { openBrowser } from './browser.mjs';

// Exercise real editing, including the intermediate text Chromium inserts for an IME.
// Count large style updates instead of depending on the speed of the CI machine.
export async function checkTideTyping({page, site}) {
  await page.goto(site);
  await page.locator('.tide-sky').waitFor({state:'attached'});
  const task = page.locator('.cc-history-item').filter({hasText:'下季度提案'}).first();
  await task.waitFor();
  const sidebarSize = await page.locator('.v3-sidebar *').count();
  assert.ok(sidebarSize > 500, 'Expected a populated recent task list');
  const client = await page.context().newCDPSession(page);
  const input = page.locator('textarea.v3-composer-input').first();
  const updates = [];
  client.on('Tracing.dataCollected', ({value}) => {
    for (const event of value) {
      if (event.name === 'UpdateLayoutTree' && Number.isFinite(event.args?.elementCount)) {
        updates.push(event.args.elementCount);
      }
    }
  });
  async function type(label) {
    await input.fill('想做');
    await input.press('End');
    updates.length = 0;
    await client.send('Tracing.start', {categories:'devtools.timeline'});
    try {
      await page.keyboard.type('abc');
      for (const text of ['x', 'xi', 'xia', 'xiab', 'xiaba']) {
        await client.send('Input.imeSetComposition', {text, selectionStart:text.length, selectionEnd:text.length});
      }
      await client.send('Input.insertText', {text:'小巴'});
    } finally {
      const done = new Promise(resolve => client.once('Tracing.tracingComplete', resolve));
      await client.send('Tracing.end');
      await done;
    }
    assert.equal(await input.inputValue(), '想做abc小巴');
    assert.ok(updates.length, label + ': missing style measurements');
    const largeUpdates = updates.filter(size => size >= sidebarSize).length;
    assert.ok(largeUpdates < 3, label + ': repeated page-wide style recalculation while typing');
  }
  try {
    await type('新建任务');
    await task.click();
    await page.locator('.v3-timeline table').first().waitFor();
    await type('已有对话');
  } finally {
    await client.detach();
  }
}

export async function checkTideConversation({page, site}) {
  let channel;
  await page.routeWebSocket(url => url.pathname === '/v0/channels', socket => { channel = socket; });
  await page.goto(site);
  await page.evaluate(() => {
    window.firstTurnGate = Promise.resolve();
    window.sentTurns = [];
    const deliver = window.fetch;
    window.fetch = (url, options) => {
      if (String(url).includes('/api/messages/send')) window.sentTurns.push(JSON.parse(options.body));
      return deliver(url, options);
    };
  });
  const input = page.locator('textarea.v3-composer-input').last();
  const brand = page.locator('.tide-brand');
  await brand.locator('> svg.tide-cat').waitFor();
  assert.equal((await brand.innerText()).trim(), 'CatsCo');
  await input.fill('想写给自己。');
  await page.waitForFunction(() => {
    const cat = document.querySelector('.tide-device .tide-cat');
    return cat && getComputedStyle(cat).transform !== 'none';
  });
  assert.equal(await page.evaluate(() => window.sentTurns.length), 0);
  await input.press('Enter');
  await page.locator('.tide-aside').waitFor();
  assert.equal(await brand.locator('> svg.tide-cat').count(), 0);
  const first = await page.evaluate(() => window.sentTurns[0]);
  assert.equal(first.metadata.conversation_style, 'tide-v1');
  assert.equal(first.client_msg_id, first.metadata.client_msg_id);
  channel.send(JSON.stringify({data:{
    topic:first.topic_id, from:'usr501', from_uid:501, from_name:'小巴', seq:2, type:'text',
    role:'assistant', ts:new Date().toISOString(), content:'那今天呢？\n\n有没有一小会儿，你想把它留下来？',
  }}));
  await page.locator('.tide-chat-parts > p').nth(1).waitFor();
  assert.equal(await page.locator('.tide-aside, .tide-wait-label').count(), 0);
  assert.equal(await page.locator('.v3-message.is-agent').count(), 1);
  await page.emulateMedia({reducedMotion:'reduce'});
  await input.fill('傍晚的风。');
  assert.equal(await page.locator('.tide-device .tide-cat').last().evaluate(cat => getComputedStyle(cat).transform), 'none');
  await input.press('Enter');
  await page.waitForFunction(() => window.sentTurns.length === 2);
  const second = await page.evaluate(() => window.sentTurns[1]);
  assert.equal(second.topic_id, first.topic_id);
  assert.equal(second.metadata.conversation_style, 'tide-v1');
  await page.locator('.cc-history-item').filter({hasText:'下季度提案'}).first().click();
  await page.locator('.v3-timeline table').first().waitFor();
  assert.equal(await page.locator('.tide-aside, .tide-wait-label').count(), 0);
}

export async function checkGalleryHandoff({page, errors, btn, site}) {
  // Serve the production entry point at the standalone gallery's public URL.
  await page.route(site + '/qingjian/gallery', route => route.continue({url:site + '/'}));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('fixtureLoggedIn')) {
      sessionStorage.removeItem('oc_user');
      sessionStorage.removeItem('oc_token');
    }
  });
  await page.goto(site + '/qingjian/gallery');
  await page.getByRole('link', {name:/登录投稿/}).waitFor();
  await btn('全部造物').click();
  await btn('课堂日历').click();
  await page.getByRole('dialog', {name:'课堂日历'}).getByRole('button', {name:'我也要做'}).click();
  await page.waitForURL(url => url.pathname === '/login');
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('qingjian.creation-reference'))?.seq), 1);
  // Resume with the fixture account in the same tab, without submitting credentials.
  await page.evaluate(() => sessionStorage.setItem('fixtureLoggedIn', '1'));
  await page.goto(site + '/');

  const selector = '.cc-empty-task textarea.v3-composer-input';
  const field = page.locator(selector);
  await page.waitForFunction(sel => document.querySelector(sel)?.value.endsWith('我的想法是：'), selector);
  const draft = await field.inputValue();
  assert.ok(draft.includes(site + '/demo-artifacts/lesson.html'));
  assert.ok(draft.includes(site + '/git/lesson.git') && draft.includes('abc1234'));
  assert.ok(draft.endsWith('我的想法是：'));
  assert.equal(await page.evaluate(() => sessionStorage.getItem('qingjian.creation-reference')), null);
  assert.equal(await page.evaluate(() => window.auditCalls.some(call => call.p === '/api/messages/send')), false);
  // A transient match before the old composer unmounts must not count as success.
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), draft);
  assert.equal(await page.evaluate(() => window.auditCalls.some(call => call.p === '/qingjian-review/api/open')), false);
  assert.deepEqual(errors, []);
  console.log('Standalone gallery draft survives login and reload');
}

export async function checkTideMotion({page, errors, btn, site}) {
  page.setDefaultTimeout(4000);
  await page.goto(site);
  const first = selector => page.locator(selector).first();
  const greeting = first('.tide-greeting h1 button');
  const original = await greeting.innerText();
  await page.evaluate(() => {
    window.started = [];
    document.addEventListener('animationstart', event => window.started.push(event.animationName));
  });
  const checkAnimation = async (trigger, name) => {
    await page.evaluate(() => { window.started = []; });
    await trigger.click();
    await page.waitForFunction(key => window.started.includes(key), name);
  };
  await checkAnimation(greeting, 'q-greet');
  assert.notEqual(await greeting.innerText(), original);
  await checkAnimation(greeting, 'q-greet');
  assert.equal(await greeting.innerText(), original);
  const toggle = first('.cc-project-item');
  const rows = first('.q-folder-rows');
  const folding = async (button, panel) => {
    await button.click();
    await panel.waitFor();
    await panel.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
    const height = await panel.evaluate(el => el.offsetHeight);
    assert.ok(height > 0);
    await button.click();
    await panel.evaluate((el, full) => {
      const animation = el.getAnimations()[0];
      if (!animation) throw Error('No exit animation');
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration / 2;
      if (el.offsetHeight <= 0 || el.offsetHeight >= full) throw Error('Expected partial height during exit');
      animation.play();
    }, height);
    await panel.waitFor({ state:'detached' });
  };
  await folding(toggle, rows);
  await folding(page.locator('.cc-project-item').nth(1), rows);
  await folding(first('.tide-recent > button'), first('.tide-recent .q-fold'));
  await toggle.click();
  await toggle.click();
  await toggle.click();
  await rows.waitFor();
  await rows.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  assert.equal(await rows.locator('.cc-project-task-item').count(), 3);
  await page.emulateMedia({ reducedMotion:'reduce' });
  await toggle.click();
  assert.equal(await rows.count(), 0);
  await greeting.click();
  assert.equal(await first('.q-greeting-line').evaluate(el => el.getAnimations().length), 0);
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await first('.q-days').click();
  await checkAnimation(btn('上个月'), 'q-page-turn');
  await page.keyboard.press('Escape');
  await first('.q-calendar').waitFor({ state:'detached' });
  await btn('新建项目').click();
  await page.keyboard.press('Escape');
  await first('[role=dialog][aria-label="新建项目"]').waitFor({ state:'detached' });
  await first('.tide-model .v3-model-status-button').click();
  await first('.q-model-options').click();
  await first('.v3-model-reasoning-item[role=menuitem]').waitFor();
  await page.keyboard.press('Escape');
  await first('.q-model-panel').waitFor({state:'detached'});
  await btn('造物库').click();
  await btn('常设展').waitFor();
  assert.equal(await page.getByRole('button',{name:'展厅',exact:true}).count(), 0);
  await checkAnimation(btn('全部造物'), 'q-page-turn');
  await checkAnimation(btn('学习'), 'q-page-turn');
  assert.equal(await page.locator('.qc-piece').count(), 1);
  await btn('收藏 课堂日历').click();
  assert.equal(await btn('收藏 课堂日历').getAttribute('aria-pressed'), 'true');
  await btn('课堂日历').click();
  const detail = page.getByRole('dialog', {name:'课堂日历'});
  const like = detail.getByRole('button', {name:'喜欢', exact:true});
  await like.click();
  await detail.locator('.qp-names').getByText('夏小雨').waitFor();
  await detail.getByRole('button', {name:'已喜欢', exact:true}).click();
  await like.waitFor();
  assert.equal(await detail.locator('.qp-names').count(), 0);
  await detail.getByRole('button', {name:'关闭'}).click();
  await detail.waitFor({state:'detached'});
  assert.equal(await btn('收藏 课堂日历').getAttribute('aria-pressed'), 'true');
  await btn('我也要做').click();
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(
    field => field.value.includes('/demo-artifacts/lesson.html') && field.value.endsWith('我的想法是：')));
  await btn('个人仓库').click();
  await checkAnimation(btn('图片'), 'q-page-turn');
  await checkAnimation(btn('文件'), 'q-page-turn');
  await btn('新建文件夹').click();
  await page.getByLabel('文件夹名称').fill('笔记');
  await btn('创建').click();
  await first('.q-rename').click();
  await page.getByLabel('文件夹名称').fill('旅行笔记');
  await btn('保存').click();
  await first('.q-folder button').click();
  await btn('查看全部内容').click();
  assert.deepEqual(errors, []);
  console.log('Tide motion and navigation checks passed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lab = await openBrowser();
  try {
    const session = await lab.prepare({theme:'tide', tasks:520});
    await checkTideMotion({...session, site:lab.site});
  } finally {
    await lab.close();
  }
}
