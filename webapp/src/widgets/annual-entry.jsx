import {publications} from './snow-town/year'
import React, {lazy, Suspense, useEffect, useMemo, useState} from 'react'
import './annual-entry.css'
import './snow-town/Writing.css'
import {Feather,MailCheck,MailWarning} from 'lucide-react'

function Writing({ready,year}){
 return <section className="snow-letter-load" role="status">
  <small>雪松镇邮局　·　{year}</small>
  <div className="letter-pen">{ready?<MailCheck/>:<Feather/>}</div>
  <h2>{ready?'信已封好':'小巴正在写信'}</h2>
  <div className="letter-bar" data-ready={ready} role="progressbar" aria-label="写信进度"><i/></div>
  <p>{ready?'正在前往雪松镇…':'写好就出发，请保持页面打开。'}</p>
 </section>
}

const Town = lazy(() => import('./snow-town/Post.jsx'))
class TownBoundary extends React.Component {
  state = {failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  render(){
    return this.state.failed ? <section className="snow-entry"><p>小镇没有加载成功。</p>
      <button onClick={this.props.classic}>返回</button></section> : this.props.children
  }
}

export function AnnualEntry({api,uid,owner,tasks,year,back,classic}){
  const [active,setYear] = useState(year)
  const years = [...new Set([year,new Date().getFullYear(),...tasks.filter(t=>t.at>0&&t.at<=Date.now()).map(t=>new Date(t.at).getFullYear())])].sort((a,b)=>b-a)
  return <AnnualSeason key={active} {...{api,uid,owner,tasks,active,years,setYear,back,classic}}/>
}

function AnnualSeason({api,uid,owner,tasks,active,years,setYear,back,classic}){
  const [state,set] = useState({loading:true})
  const [catalog,setCatalog]=useState(null)
  useEffect(()=>{
    if(!uid||!api?.getCloudArtifacts)return
    const ctrl=new AbortController()
    setCatalog(null)
    api.getCloudArtifacts(uid,'active',{signal:ctrl.signal}).then(result=>{
      if(!ctrl.signal.aborted)setCatalog(result?.artifacts)
    }).catch(()=>{})
    return ()=>ctrl.abort()
  },[api,uid])
  const published=useMemo(()=>publications(catalog,active),[catalog,active])
  const [town,enter] = useState(null)
  const [retry,check] = useState(0)
  const dated = useMemo(()=>[...new Map(tasks.map(t=>[String(t.id),t])).values()].filter(t=>t.at>0&&t.at<=Date.now()&&new Date(t.at).getFullYear()===active)
    .map(t=>({id:t.id,at:t.at,name:t.name || '未命名任务'})),[tasks,active])
  const topics=JSON.stringify(dated.map(t=>String(t.id)))
  useEffect(()=>{
    const ctrl=new AbortController()
    let timer, requested=false
    async function load(){
      try{

        if(!api?.getAnnualReport){set({offline:true});return}
        let status=await api.getAnnualReport(active,ctrl.signal)
        if(ctrl.signal.aborted)return
        if(!requested && !status?.report && status?.enabled && !status.pending && topics!=='[]'){
          requested=true
          set({pending:true})
          status=await api.generateAnnualReport(active,JSON.parse(topics))
        }
        if(ctrl.signal.aborted)return
        if(status?.report&&!status.report.pages?.some(page=>Array.isArray(page)&&page.some(p=>typeof p==='string'&&p.trim())))throw Error('未收到完整的信件，请稍后再试。')
        set(status||{offline:true})
        if(status?.pending)timer=setTimeout(load,8000)
       }catch(error){if(!ctrl.signal.aborted)set({failed:true})}
    }
    load()
    return ()=>{ctrl.abort();clearTimeout(timer)}
  },[api,active,retry,topics])
  function open(){
    enter({key:'owner-'+owner,data:{year:active,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      tasks:dated,report:state.report,synthetic:false}})
  }
  useEffect(()=>{
    if(!state.report)return
    const timer=setTimeout(open,window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:680)
    return ()=>clearTimeout(timer)
  },[state.report])
  if(town)return <TownBoundary classic={classic||back}><Suspense fallback={<Writing ready year={active}/>}>
    <Town fixture={{...town,data:{...town.data,published,report:state.report}}} reduced={window.matchMedia('(prefers-reduced-motion: reduce)').matches} leave={back}/>
  </Suspense></TownBoundary>
  if(state.loading||state.pending||state.report)return <Writing ready={!!state.report} year={active}/>
  return <section className="snow-letter-load snow-letter-error" role="alert">
    <MailWarning size={36}/>
    <h2>{state.failed?'这封信还没写完':!dated.length?'这一年暂无完成记录':'写信服务暂未开放'}</h2>
    <p>{(state.failed?'请稍后重新查收。':'可以先逛逛小镇。')}</p>
    {classic&&<button className="annual-classic" onClick={classic}>查看圣诞树年报</button>}
    <nav><button onClick={back}>返回</button>
    {years.length>1&&<select aria-label="报告年份" value={active} onChange={e=>setYear(Number(e.target.value))}>{years.map(y=><option key={y}>{y}</option>)}</select>}
    {state.failed?<button onClick={()=>{set({loading:true});check(n=>n+1)}}>重新查收</button>:<button onClick={open}>进入小镇</button>}</nav>
  </section>
}
