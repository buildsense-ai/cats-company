import {openBrowser} from './browser.mjs';
import assert from 'node:assert/strict';
const lab = await openBrowser();
try {
  const {page:p,errors}=await lab.prepare({theme:'tide',tasks:12});
  const l=s=>p.locator(s).first();
  p.on('pageerror',e=>console.log(e.message));
  await p.addInitScript(()=>localStorage.setItem('catsco_tide_scene','night'));
  await p.goto(lab.site);
  await l('#expandSky').click();
  await l('.v3-sidebar').waitFor({state:'hidden'});
  const open = l('.sky-index-open');
  const search = l('.sky-index input');
  async function visit(id) {
    await open.click();
    await search.fill(id);
    await l('.sky-index [data-target="'+id+'"]').click();
  }
  await open.click();
  assert.equal(await search.evaluate(input=>getComputedStyle(input).backgroundColor),'rgba(0, 0, 0, 0)');
  await search.fill('没有这个目标');
  assert.equal(await p.locator('.index-grid button').count(),0);
  await search.fill('猎户座');
  await search.press('Enter');
  assert.equal(await open.getAttribute('value'),'Ori');
  await p.waitForTimeout(920);
  const shot=async name=>{if(process.env.TIDE_WORK_SHOTS)await p.screenshot({path:process.env.TIDE_WORK_SHOTS+'qw-'+name+'.png'});};
  await shot('sky');
  assert.match(await l('.sky-guide aside').innerText(),/俄里翁/);
  assert.ok(await p.locator('.note-chart polyline').count());
  await l('.note-fold').click();
  assert.equal(await l('.note-fold').getAttribute('aria-expanded'),'false');
  await l('.note-fold').click();
  await l('.note-next').click();
  assert.notEqual(await open.getAttribute('value'),'Ori');
  await l('.note-prev').click();
  assert.equal(await open.getAttribute('value'),'Ori');
  await p.waitForTimeout(680);
  for(let i=0;i<5;i++)await p.keyboard.press('+');
  await p.waitForTimeout(400);
  await shot('near');
  assert.equal(await l('.sky-guide output').innerText(),'14.0×');
  for (const [parent,id] of [['Ori','M42'],['Tau','M45'],['And','M31']]) {
    await visit(parent);
    await l('.sky-guide .deep-link').click();
    await p.waitForTimeout(860);
    assert.equal(await open.getAttribute('value'),id);
    assert.equal(await p.locator('.note-chart canvas').count(),1);
    assert.equal(await l('.sky-guide output').innerText(),'12.0×');
    if(process.env.TIDE_WORK_SHOTS) {
      const {width,height}=p.viewportSize();
      await p.screenshot({path:process.env.TIDE_WORK_SHOTS+'qw-'+id+'.png',
        clip:{x:width/2-200,y:height*.48-160,width:400,height:320}});
    }
    await l('.sky-guide .deep-link').click();
    assert.equal(await open.getAttribute('value'),parent);
  }
  await p.keyboard.press('Escape');
  await l('#bearing').click();
  await p.waitForTimeout(750);
  await p.mouse.move(550,310);
  await p.mouse.down();
  const start=Date.now();
  await p.mouse.move(810,410,{steps:32});
  console.log('32 drag steps',Date.now()-start);
  await p.mouse.up();
  await l('#expandSky').click();
  await l('.v3-sidebar').waitFor({state:'visible'});
  await l('.tide-organize').click();
  await l('.tide-review').waitFor();
  await shot('review');
  assert.equal(await l('.tide-review select').inputValue(),'1');
  await p.locator('.tide-review select').nth(1).selectOption('2');
  await l('.tr-bar button:nth-child(2)').click();
  assert.equal(await p.locator('.tide-review select').count(),2);
  await l('.tr-bar button:last-child').click();
  assert.equal(await p.locator('.tide-review .has-target').count(),1);
  await l('.tide-review footer button:last-child').click();
  await l('.tide-review').waitFor({state:'hidden'});
  await p.waitForTimeout(650);
  await shot('moved');
  assert.equal(await p.locator('.cc-project-task-item').filter({hasText:'课堂活动整理'}).count(),1);
  assert.equal(await l('.cc-project-count').innerText(),'4');
  await p.addInitScript(()=>{
    localStorage.setItem('catsco.tide.model-tasks.v1.7010','1');
    const fetcher = window.fetch;
    window.fetch = async (input,options) => {
      if (!String(input?.url || input).includes('/api/bots/definition/prompt-preview')) return fetcher(input,options);
      const {tasks} = JSON.parse(JSON.parse(options.body).question);
      return Response.json({answer:JSON.stringify({matches:tasks.map(([,text])=>text.includes('备课材料') ? 1 : null)})});
    };
  });
  await p.reload();
  await l('.tide-organize').click();
  await l('.tide-review').waitFor();
  assert.match(await l('.tide-review p').innerText(),/模型建议 1 项/);
  assert.equal(await l('.tide-review select').inputValue(),'2');
  await p.keyboard.press('Escape');
  await l('.tide-review').waitFor({state:'hidden'});
  console.log(errors);
  assert.deepEqual(errors,[]);
} finally {await lab.close();}
