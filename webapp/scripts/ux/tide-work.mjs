import {openBrowser} from './browser.mjs';
import assert from 'node:assert/strict';
const lab = await openBrowser();
try {
  const {page,errors} = await lab.prepare({theme:'tide',tasks:12});
  await page.route(lab.site + '/api/admin/relay/local/usage-admin', route =>
    route.fulfill({contentType:'text/html', body:'<h1>Usage fixture</h1>'}));
  await page.addInitScript(() => {
    const fetcher = window.fetch;
    window.fetch = async (...args) => {
      const r = await fetcher(...args);
      if (new URL(args[0]?.url || args[0], location.href).pathname === '/api/admin/relay/access') {
        return Response.json({allowed:true});
      }
      if (!String(args[0]?.url || args[0]).includes('/api/messages?')) return r;
      const data = await r.clone().json();
      const [q,a] = data.messages || [];
      if (!a || a.topic_id !== 'grp_1') return r;
      const row = (seq,type,content,metadata) => ({...a,id:100+seq,seq_id:seq,type,content,metadata,
        created_at:new Date(Date.parse(a.created_at)+seq*1000).toISOString()});
      data.messages = [q,row(2,'tool_use','read_file',{id:'a',input:{path:'课堂记录.md'}}),
        row(3,'tool_result','已读取',{tool_use_id:'a'}),
        row(4,'tool_use','write_file',{id:'b',input:{path:'活动总结.md'}}),
        row(5,'tool_result','写入失败',{tool_use_id:'b',is_error:true}),
        row(6,'tool_use','write_file',{id:'retry',input:{path:'课堂活动总结.md'}}),
        row(7,'tool_result','写入成功',{tool_use_id:'retry'}),
        {...row(8,'text',a.content),content_blocks:[
          {type:'text',text:a.content},
          {type:'file',payload:{name:'课堂活动总结.md',url:'/demo-artifacts/teaching-summary.md',size:2500}},
          {type:'file',payload:{name:'课堂活动源文件与课程安排.zip',url:'/uploads/lesson.zip',size:37298}},
        ]}];
      return Response.json(data);
    };
  });
  const capture = async name => {
    if (process.env.TIDE_WORK_SHOTS) await page.screenshot({path:process.env.TIDE_WORK_SHOTS + '/qw-' + name + '.png'});
  };
  await page.goto(lab.site);
  const el = s => page.locator(s).first();
  const checkUsage = async () => {
    await page.getByRole('button', {name:'模型用量', exact:true}).click();
    await page.frameLocator('iframe[title="模型用量管理"]').getByText('Usage fixture').waitFor();
    await page.getByRole('button', {name:'关闭模型用量管理'}).click();
    await el('.v3-relay-admin-panel').waitFor({state:'detached'});
  };
  await checkUsage();
  await el('.cc-history-item').click();
  await el('.qw-open').waitFor();
  await page.waitForTimeout(800);
  assert.equal(await el('.qw-failed').innerText(),'1 项出错');
  await el('.v3-working-toggle').click();
  await el('.v3-working-steps-toggle[aria-expanded="false"]').click();
  await el('[data-tool-state="error"] .v3-wpi-tool-header').click();
  await el('.v3-wpi-tool-result').waitFor();
  await el('[data-tool-state="error"] .v3-wpi-tool-header').click();
  await page.waitForTimeout(450);
  await capture('chat');
  await el('.qw-open').click();
  await page.waitForTimeout(420);
  assert.equal(await page.locator('.qw-list article').count(),2);
  await capture('results');
  const search = el('.qw-drawer input');
  await search.fill('课堂活动总结');
  assert.equal(await page.locator('.qw-list article').count(),1);
  await search.fill('');
  await page.getByRole('button',{name:'其他',exact:true}).click();
  assert.equal(await page.locator('.qw-list article').count(),1);
  await page.getByRole('button',{name:'全部',exact:true}).first().click();
  await el('.qw-list [aria-label^="定位原消息"]').click();
  await el('.qw-drawer').waitFor({state:'detached'});
  await el('.qw-open').click();
  await el('.qw-list article button').click();
  await el('.v3-file-preview-panel').waitFor();
  console.log('Preview opened');
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await el('.qw-open').waitFor();
  await checkUsage();
  await el('.qw-open').click();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await capture('mobile');
  await page.keyboard.press('Escape');
  await el('.qw-drawer').waitFor({state:'detached'});
  await page.setViewportSize({width:1343,height:889});
  await page.locator('.cc-history-item').nth(1).click();
  await el('.qw-open').click();
  await el('.qw-empty').waitFor();
  await page.keyboard.press('Escape');
  await el('.qw-drawer').waitFor({state:'detached'});
  await page.addInitScript(() => localStorage.setItem('catsco_tide_scene','night'));
  await page.reload();
  await el('.cc-history-item').click();
  await el('.qw-open').click();
  await el('.qw-list article').waitFor();
  await page.waitForTimeout(420);
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.tide),'night');
  await capture('night');
  assert.deepEqual(errors,[]);
  const normal = await lab.prepare({theme:'light',tasks:12});
  await normal.page.goto(lab.site);
  await normal.page.locator('.cc-history-item').first().click();
  await normal.page.locator('.v3-message').first().waitFor();
  assert.equal(await normal.page.locator('.qw-open').count(),0);
  assert.deepEqual(normal.errors,[]);
  console.log('Tide workspace checks passed');
} finally {await lab.close();}
