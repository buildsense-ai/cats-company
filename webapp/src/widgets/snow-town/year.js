export const stops=['tower','beacon','mill','station']
export const labels={tower:'年度星座',beacon:'最晚的任务',mill:'创作记录',station:'每月任务'}
export function activity({tasks,timeZone}){
 const fmt=new Intl.DateTimeFormat('en-CA',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone})
 const months=Array(12).fill(0),days=new Set()
 let latest,night=0
 for(const task of tasks){
  const {month,day,hour,minute}=Object.fromEntries(fmt.formatToParts(task.at).map(x=>[x.type,x.value]))
  const rank=((Number(hour)+20)%24)*60+Number(minute)
  if(rank>=18*60)night++
  if(!latest||rank>latest.rank||rank===latest.rank&&task.at>latest.at)latest={...task,rank,time:hour+':'+minute,date:Number(month)+' 月 '+Number(day)+' 日'}
  months[Number(month)-1]++
  days.add(month+day)
 }
 const n=tasks.length,active=months.filter(Boolean).length
 const star=!n?null:night*3>=n?['天鹅座','自在','夜航 · '+night+' 次在 22 时到次日 4 时完成','18,62 63,51 101,42 140,34 185,24 M 80,10 101,42 118,81']:
 active>=9?['小熊座','坚定','北极星指引 · '+active+' 个月保持活跃','15,69 46,50 85,45 117,52 150,77 181,47 142,26 117,52']:
 n>=days.size*3?['猎户座','专注','锁定目标 · 活跃日平均完成 '+(n/days.size).toFixed(1)+' 次任务','51,12 132,22 111,42 98,47 85,52 51,12 M 85,52 61,81 143,74 111,42']:
 ['仙后座','好奇','起伏的 W · '+days.size+' 个活跃日，张弛有度','15,25 57,72 101,36 140,66 183,12']
 return {months,night,days:days.size,latest,star,tag:n>=100||days.size>=60?'劳模':n<10?'小懒虫':'行动派'}
}
export function publications(list,year){
 if(!Array.isArray(list))return null
 const ids=new Set()
 for(const row of list){
  if(!(row.publish_version>0))continue
  const date=new Date(row.created_at)
  if(!row.id||!row.created_at||!Number.isFinite(date.getTime()))return null
  if(date.getFullYear()===year)ids.add(row.id)
 }
 return ids.size
}

export function stopTags(name,{months,night,days,latest,star,tag},published){
 if(!latest)return []
 const count=months.reduce((a,b)=>a+b,0)
 const active=months.filter(Boolean).length
 const peak=Math.max(...months)
 const peaks=months.flatMap((n,i)=>n===peak?[i+1]:[])
 const hour=Number(latest.time.slice(0,2))
 switch(name){
  case 'tower':return [star[1],{天鹅座:'夜航者',小熊座:'北极星',猎户座:'追光者',仙后座:'星际漫游'}[star[0]],active===12?'四季常在':active+' 个月有足迹']
  case 'beacon':return [hour<4?'零点以后':hour>=22?'夜猫子':hour>=18?'晚风作伴':hour>=12?'午后时光':'晨间派',
   night?night+' 次深夜收尾':'22 点前收工', ['冬日','春日','夏日','秋日'][Math.floor(Number(latest.date.split(' ')[0])%12/3)]+'灯塔']
  case 'mill':return [tag,days+' 个活跃日',published>0?published>=10?'十件以上作品':published===1?'一件新作':'持续创作':'日均 '+Number((count/days).toFixed(1))+' 次']
  case 'station':return [peaks.length===1?peaks[0]+' 月最忙':peaks.length+' 个月并列高峰','单月最高 '+peak+' 次',active===12?'全年在线':'到站 '+active+' 个月']
  default:return []
 }
}
