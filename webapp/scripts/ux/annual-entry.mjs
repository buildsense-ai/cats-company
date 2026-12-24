import assert from 'node:assert/strict'
import {openBrowser} from './browser.mjs'
const lab=await openBrowser()
try{
const {page:p,errors}=await lab.prepare({theme:'tide',tasks:20})
p.setDefaultTimeout(15000)
await p.addInitScript(()=>{
 localStorage.setItem('catsco:tide:welcome:v1:7010','done'); const f=window.fetch
 window.sales=[]
 window.fetch=async (url,opts)=>{
 const path=new URL(url,location.href).pathname
 if(path==='/api/annual-report'){
 if(opts.method==='GET')return Response.json({enabled:true})
 window.sales.push(JSON.parse(opts.body))
 return Response.json({report:{pages:[['初雪','灯塔'],['圣诞夜','回家']],gifts:{office:'一封信',tower:'星',mill:'风',station:'车票',beacon:'灯'},cards:['一','二','三','四']}})
 }
 const r=await f(url,opts)
 if(path==='/api/conversations'){
 const data=await r.json()
 data.conversations.forEach((item,i)=>{item.task_status={state:'completed',updated_at:new Date(2025,1,i+1,9).toISOString()}})
 return Response.json(data)
 }
 return r
 }
})
p.on('pageerror',e=>console.log(e.message))
await p.goto(lab.site+'/?annualQA')
const launch=p.locator('.snow-launch')
await launch.waitFor()
assert.equal(await p.evaluate(()=>window.sales.length),0)
const avatar=await p.locator('.tide-account .v3-profile-footer').boundingBox()
const icon=await launch.boundingBox()
assert.ok(icon.y+icon.height<=avatar.y)
await launch.click()
const shot=async name=>{await p.waitForTimeout(680);if(process.env.ANNUAL_SHOTS)await p.screenshot({path:process.env.ANNUAL_SHOTS+'/'+name+'.jpg'})}
const centered=async selector=>{const rect=await p.locator(selector).boundingBox();assert.ok(Math.abs(rect.x+rect.width/2-p.viewportSize().width/2)<3)}
await p.locator('.itinerary button').first().waitFor()
assert.equal(await p.getByText('初雪').count(),0)
const sales=await p.evaluate(()=>window.sales)
assert.equal(sales.length,1)
assert.deepEqual(Object.keys(sales[0]).sort(),['timeZone','topics'])
assert.equal(sales[0].topics.length,20)
await p.locator('.itinerary button').first().waitFor()
assert.equal(await p.locator('.itinerary button').count(),4)
await shot('annual-route')
await centered('.snow-post dialog')
await p.setViewportSize({width:390,height:780})
await shot('annual-small')
await centered('.snow-post dialog')
await p.locator('.snow-post .closeBook').click()
await p.getByLabel('退出小镇').click()
await launch.waitFor()
assert.deepEqual(errors,[])
console.log('Annual UX passed')
}finally{await lab.close()}
