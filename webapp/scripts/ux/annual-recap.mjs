import assert from 'node:assert/strict'
import {openBrowser} from './browser.mjs'

// Exercise the common rollout state: statistics available, no synced model.
const lab=await openBrowser()
try {
  const {page,errors}=await lab.prepare({theme:'tide',tasks:14})
  page.setDefaultTimeout(30000)
  await page.addInitScript(()=>{
    localStorage.setItem('catsco:tide:welcome:v1:7010','done')
    const fetchFixture=window.fetch
    window.annualMethods=[]
    window.fetch=async (input,options={})=>{
      const path=new URL(input.url||input,location.href).pathname
      if(path==='/api/annual-report'){
        window.annualMethods.push(options.method||'GET')
        return Response.json({enabled:false,pending:false})
      }
      const response=await fetchFixture(input,options)
      if(path!=='/api/conversations')return response
      const data=await response.json()
      data.conversations.forEach(item=>{
        item.task_status={state:'completed',updated_at:new Date(Date.now()-86400000).toISOString()}
      })
      return Response.json(data)
    }
  })
  await page.goto(lab.site+'/?annualQA')
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const shot=async name=>{
    if(!process.env.SKY_SHOTS)return
    await page.waitForTimeout(550)
    await page.screenshot({path:process.env.SKY_SHOTS+'/'+name+'.jpg',quality:90})
  }
  await click('年度报告')
  await page.getByText(/请先为当前小巴设置/).waitFor()
  await shot('no-letter')
  await click('进入小镇')
  await page.locator('.itinerary button').first().waitFor()
  assert.doesNotMatch(await page.locator('.snow-post').innerText(),/拆信|取信|读信/)
  for(const k of ['tower','beacon','mill','station']){
    await page.locator('[data-stop="'+k+'"]').click()
    if(k==='tower')await click('望远镜')
    await page.locator('.year-stop').waitFor()
    if(k!=='station')await page.locator('dialog[open] .pair button').filter({hasText:'下一站'}).click()
  }
  await page.locator('.snow-post dialog[open]').getByText('回邮局看足迹').click()
  const recap=page.locator('dialog[data-page="recap"]')
  await recap.waitFor()
  assert.equal(await recap.locator('.itinerary button').count(),4)
  assert.doesNotMatch(await recap.innerText(),/信还没到|写信进度|拆信|取信/)
  await shot('recap')
  await page.setViewportSize({width:390,height:760})
  await shot('recap-mobile')
  for(const k of ['tower','beacon','mill','station']){
    await recap.locator('[data-stop="'+k+'"]').click()
    await page.locator('.year-stop').waitFor()
    await page.locator('dialog[open] .pair').getByText('回看四站').click()
    await recap.waitFor()
  }
  await click('继续逛逛')
  await page.locator('.snow-post footer').getByText('回看四站').click()
  await recap.waitFor()
  await recap.getByText('退出小镇').click()
  await page.locator('.snow-launch').waitFor()
  const methods=await page.evaluate(()=>window.annualMethods)
  assert.ok(methods.length&&methods.every(m=>m==='GET'))
  assert.deepEqual(errors,[])
  console.log('Annual recap without a model passed')
}finally{await lab.close()}
