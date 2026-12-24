import {publications} from './snow-town/year'
import React, {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react'
import './annual-entry.css'
import './snow-town/Writing.css'
import {ArrowRight, ChevronDown, Feather, Mail, MailCheck, X} from 'lucide-react'
import cover from './snow-town/letter-cover.webp'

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
  const years = [...new Set([year,new Date().getFullYear(),...tasks.filter(t=>t.at>0&&t.at<=Date.now()).map(t=>new Date(t.at).getFullYear())])].sort((a,b)=>b-a)
  // Reopen the requested year even if a different year has the latest task.
  const yearKey='snow-post:awaiting:'+owner
  const [active,setYear] = useState(()=>{
    try{
      const saved=Number(localStorage.getItem(yearKey))
      if(years.includes(saved))return saved
    }catch{/* Server state remains available through the year selector. */}
    return year
  })
  return <AnnualSeason key={owner+'-'+uid+'-'+active} {...{api,uid,owner,tasks,active,years,yearKey,setYear,back,classic}}/>
}

function valid(report){
  return Array.isArray(report?.pages)&&report.pages.length>0&&
    report.pages.every(page=>Array.isArray(page)&&page.length&&page.every(line=>typeof line==='string'&&line.trim()))
}

function failureMessage(reason,custom){
  if(reason==='access')return custom
    ?'自定义模型验证失败。请在小巴的模型设置里检查密钥和模型权限。'
    :'请检查当前小巴的模型设置和可用额度。'
  if(reason==='quota')return '模型繁忙或额度不足，请稍后再试。'
  return '这次没能收到完整的信。模型服务商可能已计费，重新写信会再次调用模型。'
}

function AnnualSeason({api,uid,owner,tasks,active,years,yearKey,setYear,back,classic}){
  const [state,set] = useState({loading:true})
  const [catalog,setCatalog]=useState(null)
  useEffect(()=>{
    if(!uid||!api?.getCloudArtifacts)return
    const ctrl=new AbortController()
    api.getCloudArtifacts(uid,'active',{signal:ctrl.signal}).then(result=>{
      if(!ctrl.signal.aborted)setCatalog(result?.artifacts)
    }).catch(()=>{})
    return ()=>ctrl.abort()
  },[api,uid])
  const published=useMemo(()=>publications(catalog,active),[catalog,active])
  const [town,enter] = useState(null)
  const dated = useMemo(()=>[...new Map(tasks.map(t=>[String(t.id),t])).values()].filter(t=>t.at>0&&t.at<=Date.now()&&new Date(t.at).getFullYear()===active)
    .map(t=>({id:t.id,at:t.at,name:t.name || '未命名任务'})),[tasks,active])

  // Acknowledgement starts read-only polling. Closing this view cancels
  // only status requests, never the model job accepted by the server.
  const writing=useRef(false)
  const pending=!!state.pending
  useEffect(()=>{
    if(!pending)return
    try{localStorage.setItem(yearKey,String(active))}catch{}
  },[pending,yearKey,active])
  useEffect(()=>{
    if(!state.loading&&!pending)return
    const ctrl=new AbortController()
    let timer,misses=0
    async function load(){
      try{
        if(!api?.getAnnualReport){set({enabled:false});return}
        const status=await api.getAnnualReport(active,ctrl.signal,uid)
        if(ctrl.signal.aborted)return
        if(status?.report&&!valid(status.report))throw Error('未收到完整的信件')
        if(!status?.report&&!status?.pending&&typeof status?.enabled!=='boolean')throw Error('未收到写信状态')
        misses=0
        set(status)
        if(pending&&status.pending)timer=setTimeout(load,6000)
      }catch{
        if(ctrl.signal.aborted)return
        if(pending&&++misses<3)timer=setTimeout(load,8000)
        else set({failed:true})
      }
    }
    if(pending)timer=setTimeout(load,4000)
    else load()
    return ()=>{ctrl.abort();clearTimeout(timer)}
  },[api,active,uid,state.loading,pending])

  const choices=Array.isArray(state.accountModels)?state.accountModels.filter(m=>m.kind==='account'&&m.name):[]
  const [choice,setChoice]=useState('')
  const model=state.enabled?state.model:choices.find(m=>m.name===choice)
  const selectModel=!state.enabled&&choices.length>0&&dated.length>0
  const canWrite=!!(dated.length&&model?.name&&api?.generateAnnualReport&&(uid||model.kind==='account'))
  function refresh(){setChoice('');set({loading:true})}
  async function write(){
    if(writing.current||!canWrite)return
    writing.current=true
    set({sending:true})
    try{
      const result=await api.generateAnnualReport(active,dated.map(t=>String(t.id)),uid,model,state.attempt)
      if(result?.pending)set({pending:true})
      else if(valid(result?.report))set(result)
      else refresh()
    }catch(error){
      // A concurrent tab may have won the claim, or the acknowledgement
      // may have been lost in transit. Reconcile without another POST.
      if(!error?.status||error.status===409||error.status>=500){refresh();return}
      const message={
        403:failureMessage('access',model.kind==='custom'),
        422:'这一年没有可用于写信的已完成任务。',
        429:'请求过于频繁，请稍后重新查收。'
      }[error.status]
      set({failed:true,message:message||'暂时无法提交写信请求，请稍后重新查收。'})
    }finally{writing.current=false}
  }
  function open(){
    try{
      if(localStorage.getItem(yearKey)===String(active))localStorage.removeItem(yearKey)
    }catch{}
    enter({key:'owner-'+owner,data:{year:active,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      tasks:dated,report:state.report,synthetic:false}})
  }
  const ready=!!state.report
  const failed=!!(state.failure||state.failed)
  const custom=model?.kind==='custom'
  const notice=state.failure?failureMessage(state.failure,custom)
    :state.failed?(state.message||'暂时无法查收来信，请稍后再试。')
    :!dated.length?'这一年还没有已完成的任务。':canWrite||selectModel?'这次先不写信。':
      (state.notice||'没有找到可用的写信模型，请检查账号额度或小巴的模型设置。')
  if(town)return <TownBoundary classic={classic||back}><Suspense fallback={<section className="snow-letter-load" role="status">正在前往雪松镇…</section>}>
    <Town invitation={()=>{enter(null);refresh()}} fixture={{...town,data:{...town.data,published,report:state.report,notice}}} reduced={window.matchMedia('(prefers-reduced-motion: reduce)').matches} leave={back}/>
  </Suspense></TownBoundary>

  const busy=state.loading||state.sending
  const heading=state.loading?'正在查收来信…':state.sending?'正在寄出邀请…':pending?'小巴正在写信'
    :ready?'小巴的信到了':failed?'暂时没收到信':<>探索自己的小镇，<br/>收一封小巴的信</>
  return <section className="snow-cover">
    <img className="snow-cover-art" src={cover} width="1536" height="1024" alt="小巴在灯下写信，窗外是初雪中的雪松镇和海边的灯塔"/>
    <button className="snow-dismiss" aria-label="关闭年报" onClick={back}><X size={19}/></button>
    <div className="snow-page">
      <div className="snow-imprint">
        {ready?<MailCheck size={18}/>:<Mail size={18}/>} 雪松镇邮局 <span>·</span>
        {years.length>1?<label>
          <select aria-label="报告年份" disabled={!!state.sending} value={active} onChange={e=>setYear(Number(e.target.value))}>
            {years.map(y=><option key={y}>{y}</option>)}
          </select><ChevronDown size={14}/>
        </label>:active}
      </div>
      <div className="snow-message" role={failed?'alert':'status'} aria-atomic="true">
        <h2 key={pending?'writing':ready?'ready':'cover'}>{heading}</h2>
        {pending?<><p>写信需要几分钟，可以先关闭页面。<br/>稍后再点头像上方的礼物，就能查收。</p>
          <div className="snow-ink" role="progressbar" aria-label="正在写信"><Feather size={24}/></div></>
          :ready?<p>信已经送到雪松镇邮局了。<br/>走完小镇的四站，就可以去拆信了。</p>
          :busy?null:failed?<p className="snow-caution">{notice}</p>
          :selectModel?<p>选一个你账号里的模型，给自己写封信。<br/>只用于这封信，不改变平时的聊天设置。</p>
          :canWrite?<p>你这一年的故事，藏在雪松镇的四个角落。<br/>沿着足迹走一圈，去邮局拆信吧。</p>
          :<p>{notice}<br/>你也可以先去小镇看看这一年的足迹。</p>}
      </div>
      {(canWrite||selectModel)&&<div className="snow-consent">
        {selectModel&&<label className="snow-model">
          <select aria-label="本次写信使用的模型" value={choice} onChange={e=>setChoice(e.target.value)}>
            <option value="">选择我的写信模型</option>
            {choices.map(m=><option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
          <ChevronDown size={16}/>
        </label>}
        <p>小巴会将最多 {Math.min(200,dated.length)} 条已完成任务的日期、标题和摘要发给你的模型，不发送聊天正文。</p>
        <p>{!selectModel&&<><b>{model.name}</b>{model.host?' · '+model.host:''} · </>}
          {custom?'用你的密钥计费':model?.billing==='credits'?'使用你账号的点数':'使用你账号的模型额度'}，仅在同意后调用。</p>
      </div>}
      <nav aria-label="年报操作">
        {busy?<button className="snow-main" disabled>请稍候…</button>
          :pending?<button className="snow-main" onClick={back}>先关闭，稍后再来</button>
          :canWrite||selectModel?<button className="snow-main" disabled={!canWrite} onClick={write}><Feather size={17}/>{state.failure?'同意，重新写信':'同意，请小巴写信'}</button>
          :<button className="snow-main" onClick={open}>进入小镇 <ArrowRight size={18}/></button>}
        <div className="snow-links">
          {(failed||(!busy&&!pending&&!ready&&!canWrite&&!selectModel&&dated.length>0))&&<button onClick={refresh}>重新查收</button>}
          {(canWrite||selectModel)&&<button onClick={open}>只逛小镇</button>}
          {classic&&!busy&&!pending&&!failed&&<button className="annual-classic" onClick={classic}>查看圣诞树年报</button>}
        </div>
      </nav>
    </div>
  </section>
}
