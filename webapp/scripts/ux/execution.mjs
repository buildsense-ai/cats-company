import assert from 'node:assert/strict';
import {join} from 'node:path';

// Keep a real, scrollable transcript under the disclosure. A single short
// exchange cannot demonstrate jumps when the timeline follows the bottom.
export async function checkExecutionDetails({page, site, txt, btn, outputDir}) {
  await page.addInitScript(() => {
    const request = window.fetch;
    window.fetch = async (...args) => {
      const response = await request(...args);
      if (!String(args[0]?.url || args[0]).includes('/api/messages?')) return response;
      const data = await response.clone().json();
      const [user, agent] = data.messages || [];
      if (agent?.topic_id !== 'grp_1') return response;
      let seq = 1;
      const row = (type, content, metadata) => ({
        ...agent, id:1000 + seq, seq_id:seq++, type, content, metadata,
        created_at:new Date(Date.parse(agent.created_at) + seq * 2000).toISOString(),
      });
      data.messages = [];
      for (let i = 0; i < 5; i++) {
        data.messages.push({...user, id:1000 + seq, seq_id:seq++, content:'整理课程资料 ' + i});
        for (let step = 0; step < 5; step++) {
          const id = i + '-' + step;
          data.messages.push(row('tool_use', 'read_file', {id, input:{path:'课堂记录-' + step + '.md'}}),
            row('tool_result', '课堂记录\n'.repeat(40), {tool_use_id:id}));
        }
        data.messages.push({...row('text', '资料已打包。'), content_blocks:[
          {type:'file', payload:{name:'课程资料.zip', url:'/uploads/files/course.zip', size:4194304}},
          {type:'text', text:'资料已打包。'},
        ]});
      }
      return Response.json(data);
    };
  });

  await page.goto(site);
  await txt('十二月项目复盘').click();
  await page.locator('.v3-timeline').filter({hasText:'本月的复盘'}).waitFor();
  await txt('课堂活动整理').click();
  const toggle = page.locator('.v3-working-toggle').last();
  const panel = page.getByRole('region', {name:'过程详情'});
  await toggle.waitFor();
  await btn('返回上一个任务').waitFor();
  const bar = await page.locator('.v3-local-assistant-bar').boundingBox();
  const title = await page.locator('.v3-local-assistant-bar .cc-inline-task-title').boundingBox();
  assert(Math.abs(title.x + title.width / 2 - (bar.x + bar.width / 2)) < 1, 'Journey button shifted the title');
  await page.locator('.v3-timeline').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForFunction(() => {
    const el = document.querySelector('.v3-timeline');
    return el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
  });

  await toggle.evaluate(button => {
    const pane = button.closest('.v3-timeline');
    const identity = button.closest('.cc-execution-identity');
    const avatar = identity.querySelector('.v3-avatar');
    const reply = Array.from(pane.querySelectorAll('.v3-message-content')).at(-1);
    const read = () => [pane.scrollTop, ...[avatar, identity.querySelector('.v3-msg-name'), button].map(el => el.getBoundingClientRect().top)];
    const initial = read();
    const initialReply = reply.getBoundingClientRect().top;
    let frames = 0;
    let maxShift = 0;
    let frame;
    const sample = () => {
      const current = read();
      frames++;
      maxShift = Math.max(maxShift, ...current.map((n, i) => Math.abs(n - initial[i])));
      frame = requestAnimationFrame(sample);
    };
    window.replyShift = () => reply.getBoundingClientRect().top - initialReply;
    window.finishExecutionCheck = () => {
      cancelAnimationFrame(frame);
      return {frames, maxShift, collapsedShift:window.replyShift()};
    };
    sample();
  });
  await toggle.click();
  await panel.waitFor();
  assert.equal(await panel.getAttribute('popover'), null, 'Execution steps must be inline');
  await page.locator('.v3-timeline').dispatchEvent('cc:reply-layout');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const replyShift = await page.evaluate(() => window.replyShift());
  assert(replyShift >= (await panel.boundingBox()).height - 1, 'Steps overlapped the reply');
  await page.screenshot({path:join(outputDir, 'execution-bottom.png')});
  await panel.locator('.v3-wpi-tool-header').first().click();
  await panel.locator('.v3-wpi-tool-result').waitFor();
  // A layout notification from a streaming reply must not lift the avatar.
  await page.locator('.v3-timeline').dispatchEvent('cc:reply-layout');
  await page.screenshot({path:join(outputDir, 'execution-step.png')});
  await page.keyboard.press('Escape');
  await panel.waitFor({state:'hidden'});
  assert(await toggle.evaluate(el => el === document.activeElement), 'Escape lost the disclosure button');
  await toggle.click();
  await panel.waitFor();
  await toggle.click();
  await panel.waitFor({state:'hidden'});
  await toggle.click();
  await panel.waitFor();
  await page.locator('.v3-local-assistant-bar').click({position:{x:3, y:3}});
  assert(await panel.isVisible(), 'Clicking elsewhere closed inline steps');
  await toggle.click();
  await panel.waitFor({state:'hidden'});
  const result = await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    return window.finishExecutionCheck();
  });
  assert(result.maxShift <= 0.5, 'Execution disclosure moved the avatar or scroll position by ' + result.maxShift + 'px');
  assert(Math.abs(result.collapsedShift) <= 0.5, 'Reply did not return after collapsing details');
  return {...result, replyShift};
}
