import {openBrowser} from './browser.mjs'
import assert from 'node:assert/strict'
const lab=await openBrowser()
try{
const p=await lab.browser.newPage()
p.setDefaultTimeout(9000)

const errors=[]
p.on('pageerror',e=>errors.push(e.message))
await p.setViewportSize({width:1260,height:825})
await p.goto('http://127.0.0.1:'+Number(process.env.ANNUAL_DEMO_PORT||4240)+'/')
const click=async name=>p.getByRole('button',{name,exact:true}).click({timeout:45000})
const shot=async name=>{
 await p.waitForTimeout(520)
 if(process.env.SKY_SHOTS)await p.screenshot({path:process.env.SKY_SHOTS+'/'+name+'.jpg'})
}
await p.locator('.snow-launch').waitFor()
await shot('workspace9')
await click('年度报告')
await shot('cover')
await click('同意，请小巴写信')
await p.getByRole('progressbar').waitFor()
await shot('writing-cover')
await p.getByRole('heading',{name:'小巴的信到了'}).waitFor()
assert.equal(await p.locator('.snow-post').count(),0)
await shot('ready-cover')
await click('进入小镇')
await p.locator('.itinerary button').first().waitFor({timeout:35000})
assert.equal(await p.getByText('今天是周五。').count(),0)
await shot('route9')
for(const [i,key] of ['sky','beacon','mill','station'].entries()){
 console.log('visiting',key)
 await p.locator('.itinerary button').nth(i).click()
 if(i===0){
   await p.locator('.snow-post footer').getByText('望远镜',{exact:true}).waitFor({timeout:45000})
   assert.equal(await p.locator('.year-stop').count(),0)
   await click('望远镜')
 }
 const card=p.locator('dialog[data-page="'+key+'"] .year-stop')
 await card.waitFor({timeout:45000})
 assert.equal(await card.locator('.year-tags li').count(),3)
 await shot(key+'9')
 for(const width of [320,530]){
  await p.setViewportSize({width,height:735})
  const box=await card.locator('..').boundingBox()
  const next=await card.locator('..').locator('.pair button').last().boundingBox()
  assert.ok(next.x>=box.x&&next.x+next.width<=box.x+box.width+1&&next.y+next.height<=box.y+box.height+1,key+' overflow')
 }
 if(i===2)assert.deepEqual(await card.locator('strong').allTextContents(),['3','18'])
 if(i===3){
  const total=await card.locator('.month-total').boundingBox()
  const graph=await card.locator('.year-line').boundingBox()
  assert.ok(total.y+total.height<=graph.y)
 }
 if(i===3)assert.equal(await card.locator('.year-months button').count(),12)
 if(i===0){
  await card.locator('..').getByText(/下一站/).click()
  await p.locator('.itinerary button').first().click()
  await click('望远镜')
  await card.waitFor()
  assert.equal(await p.getByText('拆开信封').count(),0)
 }
 if(i<3)await card.locator('..').getByText('下一站　'+(i+1)+'/4').click()
}
await p.locator('.snow-post dialog').getByText('回邮局取信').click()
await click('拆开信封')
await p.getByText('小雨，',{exact:true}).waitFor()
await click('下一页 →')
await p.getByText('所以，那天晚上你吃了什么？').waitFor()
await click('关闭')
await click('退出小镇')
await p.locator('.snow-launch').waitFor()
assert.deepEqual(errors,[])
console.log('trial OK')
}finally{await lab.close()}
