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
    window.letters=[]
    window.fetch=async (input,options={})=>{
      const path=new URL(input.url||input,location.href).pathname
      if(path==='/api/annual-report'){
        window.annualMethods.push(options.method||'GET')
        if(options.method==='POST'){
          window.letters.push(JSON.parse(options.body))
          return Response.json({pending:true},{status:202})
        }
        if(window.letters.length)return Response.json({report:{pages:[['示例年报正文']]}})
        if(window.ownModels)return Response.json({enabled:false,accountModels:[
          {kind:'account',name:'deepseek-flash',revision:0},
          {kind:'account',name:'MiniMax-M3',revision:0,billing:'credits'}
        ]})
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
  await page.getByText(/没有找到可用的写信模型/).waitFor()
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
  await page.evaluate(()=>{window.ownModels=true})
  await click('返回写信封面')
  const model=page.getByLabel('本次写信使用的模型')
  const consent=page.getByRole('button',{name:'同意，请小巴写信'})
  await model.waitFor()
  assert.ok(await consent.isDisabled())
  assert.equal(await model.inputValue(),'')
  await shot('letter-picker-mobile')
  await model.selectOption({label:'MiniMax-M3'})
  await page.getByText(/使用你账号的点数/).waitFor()
  await model.selectOption({label:'deepseek-flash'})
  assert.ok(await consent.isEnabled())
  await page.setViewportSize({width:1343,height:889})
  await shot('letter-picker')
  const methods=await page.evaluate(()=>window.annualMethods)
  assert.ok(methods.length&&methods.every(m=>m==='GET'))
  await consent.click()
  await page.getByText('小巴正在写信').waitFor()
  await click('先关闭，稍后再来')
  await click('年度报告')
  await page.getByText('小巴的信到了').waitFor()
  await click('进入小镇')
  await page.locator('.snow-post footer').getByText('回邮局取信').click()
  await click('拆开信封')
  await page.getByText('示例年报正文').waitFor()
  const letters=await page.evaluate(()=>window.letters)
  assert.equal(letters.length,1)
  assert.equal(letters[0].confirmed,true)
  assert.deepEqual(letters[0].model,{kind:'account',name:'deepseek-flash',revision:0})
  assert.deepEqual(errors,[])
  console.log('Annual recap, account selection and letter retrieval passed')
}finally{await lab.close()}
