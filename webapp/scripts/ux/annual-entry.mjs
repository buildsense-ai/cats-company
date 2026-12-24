import assert from 'node:assert/strict'
import {openBrowser} from './browser.mjs'
const lab=await openBrowser()
try{
const {page:p,errors}=await lab.prepare({theme:'tide',tasks:20})
p.setDefaultTimeout(15000)
await p.addInitScript(()=>{
 localStorage.setItem('catsco:tide:welcome:v1:7010','done'); const f=window.fetch
 window.sales=JSON.parse(sessionStorage.sales||'[]')
 window.custom=!!sessionStorage.custom
 window.fetch=async (url,opts)=>{
 const target=new URL(url,location.href)
 const path=target.pathname
 if(path==='/api/annual-report'){
 if(target.searchParams.get('uid')!=='501')throw Error('Incorrect agent selection')
 if(opts.method==='GET'){
   if(sessionStorage.ready)return Response.json({report:{pages:[['初雪','灯塔'],['圣诞夜','回家']]}})
   if(sessionStorage.writing)return Response.json({pending:true})
   const last=sessionStorage.denied?{failure:'access',attempt:12345}:{}
   const model=window.custom?{kind:'custom',name:'小巴测试模型',host:'api.example.com',revision:5}
     :{kind:'catalog',name:'MiniMax M3',revision:4}
   return Response.json({enabled:true,model,...last})
 }
 if(window.denyModel){
   sessionStorage.denied=String(Number(sessionStorage.denied||0)+1)
 }else{
   window.sales.push(JSON.parse(opts.body))
   sessionStorage.sales=JSON.stringify(window.sales)
   sessionStorage.writing='true'
 }
 return Response.json({pending:true},{status:202})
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
await p.getByText('MiniMax M3').waitFor()
await p.getByRole('button',{name:'只逛小镇'}).click()
await p.locator('.itinerary button').first().waitFor()
await p.locator('.snow-post .closeBook').click()
await p.getByLabel('退出小镇').click()
await p.evaluate(()=>{window.custom=true;sessionStorage.custom='1'})
await launch.click()
await p.getByText(/api\.example\.com/).waitFor()
await p.waitForTimeout(450)
assert.equal(await p.evaluate(()=>window.sales.length),0)
const shot=async name=>{await p.waitForTimeout(320);if(process.env.ANNUAL_SHOTS)await p.screenshot({path:process.env.ANNUAL_SHOTS+'/'+name+'.jpg',quality:94})}
const click=name=>p.getByRole('button',{name,exact:true}).click()
await p.locator('.snow-cover-art').evaluate(img=>img.decode())
await shot('annual-choice')
for(const [width,height] of [[390,780],[320,568],[768,900],[840,720],[1024,660]]){
 await p.setViewportSize({width,height})
 const dialog=p.locator('.snow-annual')
 assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'horizontal overflow at '+width)
 const box=await p.locator('.snow-main').boundingBox()
 assert.ok(box.y+box.height<=height,'button off screen at '+width)
 await shot('annual-cover-'+width)
}
await p.setViewportSize({width:1343,height:889})
await p.evaluate(()=>{window.denyModel=true})
await click('同意，请小巴写信')
await p.getByText(/自定义模型验证失败/).waitFor()
await shot('annual-auth')
await p.evaluate(()=>{window.denyModel=false})
await click('重新查收')
await p.getByRole('button',{name:'同意，重新写信'}).waitFor()
assert.equal(await p.evaluate(()=>sessionStorage.denied),'1')
assert.equal(await p.evaluate(()=>window.sales.length),0)
await click('同意，重新写信')
await p.getByText('小巴正在写信').waitFor()
await p.getByText(/可以先关闭页面/).waitFor()
await shot('annual-writing')
await click('先关闭，稍后再来')
await launch.click()
await p.getByText('小巴正在写信').waitFor()
await p.reload()
await launch.click()
await p.getByText('小巴正在写信').waitFor()
await p.evaluate(()=>{sessionStorage.ready='1'})
await p.getByText('小巴的信到了').waitFor()
await shot('annual-ready')
assert.equal(await p.locator('.snow-post').count(),0)
await click('进入小镇')
await p.locator('.snow-post footer').getByText(/足迹/).click()
const centered=async selector=>{const rect=await p.locator(selector).boundingBox();assert.ok(Math.abs(rect.x+rect.width/2-p.viewportSize().width/2)<3)}
await p.locator('.itinerary button').first().waitFor()
assert.equal(await p.getByText('初雪').count(),0)
const sales=await p.evaluate(()=>window.sales)
assert.equal(sales.length,1)
assert.deepEqual(Object.keys(sales[0]).sort(),['confirmed','model','retryOf','timeZone','topics'])
assert.equal(sales[0].retryOf,12345)
assert.equal(sales[0].topics.length,20)
assert.equal(sales[0].confirmed,true)
assert.deepEqual(sales[0].model,{kind:'custom',name:'小巴测试模型',host:'api.example.com',revision:5})
await p.locator('.itinerary button').first().waitFor()
assert.equal(await p.locator('.itinerary button').count(),4)
await shot('annual-route')
await centered('.snow-post dialog')
await p.setViewportSize({width:390,height:780})
await shot('annual-small')
await centered('.snow-post dialog')
await p.locator('.snow-post .closeBook').click()
await p.getByLabel('退出小镇').click()
await p.setViewportSize({width:1343,height:889})
await launch.waitFor()
await launch.click()
await p.getByText('小巴的信到了').waitFor()
assert.equal(await p.locator('.snow-post').count(),0)
await click('进入小镇')
await p.locator('.snow-post canvas').first().waitFor()
assert.equal(await p.evaluate(()=>window.sales.length),1)
assert.deepEqual(errors,[])
console.log('Annual UX passed')
}finally{await lab.close()}
