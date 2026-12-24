import {serve} from './browser.mjs'
import {fileURLToPath} from 'node:url'

// Isolated workbench demo. No account, model or network requests.
function annualDemo(){
 localStorage.setItem('catsco:tide:welcome:v1:7010','done')
 const request=window.fetch
 const dates=[[11,20,16],[11,18,15],[11,15,14],[11,11,10],[11,8,17],[11,5,18],[10,23,13],[10,9,0],[9,14,8],[9,3,19],[8,20,13],[8,13,12],[8,1,15],[6,8,10],[4,3,15],[3,10,13],[1,2,20],[0,6,9]]

 window.fetch=async(input,options={})=>{
   const url=new URL(input.url||input,location.href)
   if(url.origin===location.origin){
    if(url.pathname==='/api/annual-report'){
     const key='demo:letter:'+url.searchParams.get('year')
     let due=Number(localStorage.getItem(key)),report
     if(options.method==='POST'&&!due){
       due=Date.now()+3300
       localStorage.setItem(key,String(due))
     }
     if(due>Date.now())return Response.json({pending:true},{status:options.method==='POST'?202:200})
     if(due){
      report={pages:[['小雨，','圣诞快乐。你还记得那张分组表吗？每一组的人数、分工都有了，你最后又添了一列，叫「交给谁」。','后来整理周会纪要，你也问过相似的话。大家说了那么多，散会以后，谁先接着做？','我以前以为你就是喜欢把表做得整齐。后来才发现，你总是替下一个拿到这张表的人，多想了一步。'],['还有件事。十二月的复盘和下季度的提案之间，夹着一个叫「周五晚餐」的任务。我挺喜欢它待在那里的。','希望明年，你也常常给自己留出这么一格。哪怕这格里只有一道想吃的菜。','所以，那天晚上你吃了什么？','小巴']]}
     }
     return Response.json(report?{report}:{enabled:true,model:{kind:'catalog',name:'演示模型（离线）',revision:1}})
    }
    if(url.pathname==='/api/agents/501/artifacts'&&url.searchParams.get('status')==='active'){
     return Response.json({artifacts:['课堂分组表','项目日历','周会笔记'].map((title,i)=>({title,id:'demo-'+i,publish_version:1,created_at:new Date(2026,3+i*2,10).toISOString()}))})
    }
    if(url.pathname==='/api/conversations'){
     const data=await (await request(input,options)).json()
     data.conversations.forEach((item,i)=>{
      const [month,day,hour]=dates[i%dates.length]
      item.task_status={state:'completed',updated_at:new Date(2026,month,day,hour,i===7?37:12).toISOString()}
     })
     return Response.json(data)
    }
   }
   return request(input,options)
 }
}
const port=Number(process.env.ANNUAL_DEMO_PORT||4240)
await serve(fileURLToPath(new URL('../../build/',import.meta.url)),port,'('+annualDemo.toString()+')();')
console.log('Annual workbench demo ready on http://127.0.0.1:'+port+'/')
