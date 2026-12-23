import WinterMusic from './tide-music';
import SnowTree from './tide-snow';
import { Star, Clock, Gift, Mail, Sparkles, TreePine } from 'lucide-react';
import { portrait, Keywords, WorkChoice, Letter } from './tide-memories';
import { PeriodBars, yearHighlights } from './tide-highlights';
import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import './tide-year.css';

function summarize(tasks, year, now) {
  const months = Array.from({ length:12 }, () => []);
  const days = new Set();
  let count = 0;
  for (const task of tasks) {
    const date = new Date(task.at);
    if (!(task.at > 0 && task.at <= now) || date.getFullYear() !== year) continue;
    months[date.getMonth()].push(task);
    days.add(date.toDateString());
    count++;
  }
  const peak = Math.max(...months.map(m => m.length));
  return { months, days:days.size, count, peak };
}

export function TideYear({ api, uid, name, tasks, year, created, dismiss, back }) {
  const now = new Date();
  const current = now.getFullYear();
  const [active, setActive] = useState(year);
  const [month, setMonth] = useState(null);
  const scene = useRef(null);
  function saveGreeting() {
    const source=scene.current.querySelector('canvas');
    const card=document.createElement('canvas');
    card.width=source.width; card.height=source.height;
    const ctx=card.getContext('2d');
    ctx.drawImage(source,0,0);
    ctx.fillStyle='#fff3c9';
    ctx.textAlign='center';
    ctx.font=Math.min(card.height*.055,card.width*.105)+'px serif';
    ctx.fillText('圣诞快乐',card.width/2,card.height*.15);
    ctx.font=Math.min(card.height*.022,card.width*.038)+'px sans-serif';
    ctx.fillText('愿你的每一个小小心愿，都慢慢发光。',card.width/2,card.height*.9);
    ctx.fillText('晴间  ·  '+active,card.width/2,card.height*.95);
    const link=document.createElement('a');
    link.href=card.toDataURL('image/png');
    link.download='晴间圣诞树-'+active+'.png';
    link.click();
  }
  const [panel, show] = useState(null);
  const [explore,setExplore] = useState(false);
  const [visited, visit] = useState([]);
  const dismissPanel = useRef(null);
  const launcher = useRef(null);

  function pick(id) {
    if (!panel) launcher.current = document.activeElement;
    show(id);
    if (id !== 'stars') visit(prev => prev.includes(id) ? prev : [...prev,id]);
  }
  function hide() {
    show(null);
    requestAnimationFrame(() => (launcher.current?.closest?.('.qy-dock') ? launcher.current : exit.current)?.focus());
  }
  useEffect(() => {
    if (panel) dismissPanel.current?.focus();
  },[panel]);
  const [keepsakes, update] = useState({});
  const memory = keepsakes[active] || {};
  const save = key => value => update(old => ({...old,[active]:{...old[active],[key]:value}}));

  const exit = useRef(null);
  useEffect(() => { exit.current.focus(); }, []);
  const years = new Set([current, year]);
  if (created) years.add(created.getFullYear());
  for (const task of tasks) {
    if (task.at > 0 && task.at <= +now) years.add(new Date(task.at).getFullYear());
  }
  const { months, days, count, peak } = summarize(tasks, active, +now);
  const index = months[month]?.length ? month : months.findIndex(m => m.length === peak);
  const records = [...months[index]].sort((a,b) => a.at - b.at);
  const height = m => 81 - 65 * m.length / (peak || 1);
  const points = months.map((m,i) => (i + .5) * 50 + ',' + height(m)).join(' ');
  const dated = months.flat().sort((a,b) => a.at - b.at);
  const first = dated[0];
  const last = dated.at(-1);
  const dateOf = item => new Date(item.at).toLocaleDateString('zh-CN',{month:'long',day:'numeric'});
  const {words,type} = React.useMemo(()=>portrait(dated),[tasks,active]);
  const stops = [
    ['first','初见',TreePine],['rhythm','足迹',Clock],['words','印记',Sparkles],
    ['work','礼物',Gift],['mail','来信',Mail],['stars','星图',Star],
  ];
  const empty = <p>还没有这一年的完成记录。先去树下拆一份礼物吧。</p>;
  const light = visited.length;
  const free = explore || !count;
  const clues = ['点亮第一颗彩球，找找这一年的开始','往下一点，看看你的足迹','第三颗彩球里藏着你的关键词','拆开左边的红色礼物','右边的绿盒子里有一封信','点一下树顶的星星，收下圣诞贺图'];
  return <section ref={scene} className="q-year qy-winter" onKeyDown={e=>{
    if (panel && e.key==='Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
  }}>
    <SnowTree year={active} count={count} lit={visited} onPick={pick} stops={stops} free={free} panel={panel}/>
    <header className="qy-top" inert={panel ? '' : undefined}>
      <button type="button" ref={exit} onClick={()=>back()}><ChevronLeft size={16}/>陪伴日历</button>
      <WinterMusic/>
      <select aria-label="报告年份" value={active} onChange={e=>{setActive(Number(e.target.value)); setMonth(null); visit([]); setExplore(false); show(null);}}>
        {[...years].sort((a,b)=>b-a).map(y=><option value={y} key={y}>{y} 年</option>)}
      </select>
      <button type="button" aria-label="关闭" onClick={dismiss}><X size={18}/></button>
    </header>
    <div className="qy-title">
      <small>晴间　·　圣诞年度回忆</small>
      <h2>{light===5 ? '圣诞快乐，'+(name||'朋友') : (name || '你')+'的圣诞树'}</h2>
    </div>
    <nav className="qy-dock" inert={panel ? '' : undefined} aria-label="探索圣诞树">
      <div aria-live="polite">{free && light<5 ? '拖动旋转 · 点彩球或礼物探索' : clues[light]}</div>
      {stops.map(([id,label,Icon],i)=><button type="button" key={id} onClick={()=>pick(id)}
        data-next={!free && i===light || undefined} disabled={!free && i>light}
        data-lit={visited.includes(id) || undefined} aria-expanded={panel===id}>
        <Icon size={20} strokeWidth={1.6}/>{label}
      </button>)}
    </nav>
    {!panel && !free && light<5 && <button type="button" className="qy-free" onClick={()=>setExplore(true)}>自由探索</button>}
    {panel && <div className="qy-shade" onClick={e=>{if(e.target===e.currentTarget)hide();}}>
      <section className="qy-drawer" role="region" aria-label={stops.find(s=>s[0]===panel)[1]}>
        <header><span>{active} · {stops.find(s=>s[0]===panel)[1]}</span>
          <button type="button" ref={dismissPanel} onClick={hide} aria-label="回到圣诞树"><X size={18}/></button>
        </header>
        {panel==='first' && (first ? <>
          <h2>还记得 {dateOf(first)} 吗？</h2>
          <p>这一年，第一条完成记录是「{first.name || '未命名任务'}」。</p>
          <button type="button" onClick={()=>back(new Date(first.at))}>回到这一天 <ChevronRight size={14}/></button>
          {last!==first && <><h3>{dateOf(last)} · 最近完成</h3><button type="button" onClick={()=>back(new Date(last.at))}>{last.name || '未命名任务'} ↗</button></>}
        </> : empty)}
        {panel==='rhythm' && <>
          <h2>有 {days} 天，留下了你的足迹</h2>
          <p>这一年，你完成了 {count} 个任务。</p>
          {yearHighlights(dated).map(([tone,label,title,note,item,counts])=>
            <article key={tone}><small>{label}</small><h3>{title}</h3><p>{note}</p>
              {counts && <PeriodBars counts={counts}/>}
              {item && <button type="button" onClick={()=>back(new Date(item.at))}>回到这一天 ↗</button>}
            </article>)}
        </>}
        {panel==='words' && <>
          {type && <><small>年度创作人格 · 根据任务标题</small><h2>你是「{type.label}」</h2>
            <p>{type.matches.length} 个任务，都在{type.detail}。比如「{type.matches[0].name}」。</p></>}
          <h3>反复提起的词</h3>
          {words.length ? <Keywords words={words} back={back}/> : <p>今年的任务标题还没有重复出现的关键词。</p>}
        </>}
        {panel==='work' && <><h2>今年，哪件作品最让你得意？</h2>
          {uid && api?.getCloudArtifacts ? <WorkChoice api={api} uid={uid} year={active}
            save={work => save('work')(work && {id:work.id,title:work.title})} chosen={memory.work}/> : <p>选好工作台助手后，就能挑选代表作了。</p>}
        </>}
        {panel==='mail' && <><h2>给{name || '你'}的圣诞来信</h2>
          {first ? <Letter api={api} uid={uid} tasks={dated} letter={memory.letter} save={save('letter')}/> :
            <p>今年的树上还有很多空位。等你有了第一个想法，我们就从那里开始。圣诞快乐！</p>}
        </>}
        {panel==='stars' && <>
          {light===5 && <button className="qy-save" type="button" onClick={saveGreeting}>保存圣诞贺图 · 不含个人信息</button>}
      <div key={active} className="qy-story" aria-live="polite">
        <span>晴间 · 年度报告</span>
        <h2>{count ? <>这一年，你完成了 <em>{count}</em> 个任务</> : '这一年还没有完成记录'}</h2>
        {count > 0 && <p>有 {days} 天留下了完成记录 · 点亮了 {months.filter(m => m.length).length} 个月份</p>}
        <div className="qy-chart">
          <svg viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
            <polyline points={points} pathLength="1" fill="none" stroke="#f9e6ba" strokeLinecap="round" strokeWidth="1.2" vectorEffect="non-scaling-stroke"/>
          </svg>
          {months.map((m,i) => <button type="button" key={i} disabled={!m.length}
            aria-label={i+1+' 月完成 '+m.length+' 个任务'} aria-pressed={i === index && !!m.length}
            onClick={() => setMonth(i)}>
            <i style={{top:height(m)+'px'}}/>{i+1}月
          </button>)}
        </div>
      </div>
    <div className="qy-log" key={active*12+index} aria-live="polite">
      {records.length ? <>
        <strong>{index+1} 月 · 完成 {records.length} 个任务</strong>
        {records.length === peak && <small>本年完成最多的月份{months.filter(m => m.length === peak).length > 1 && '之一'}</small>}
        <div className="qy-list">
          {records.map(task => <button type="button" key={task.id} onClick={() => back(new Date(task.at))}>
            <time>{new Date(task.at).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})}</time>
            <span>{task.name || '未命名任务'}</span><ChevronRight size={15}/>
          </button>)}
        </div>
      </> : <p>有了带日期的完成记录，对应月份的星星就会亮起来。</p>}
    </div>
        {memory.work && <p>你的年度代表作 · {memory.work.title}</p>}
        </>}
        {!free && panel !== 'stars' && <button className="qy-next" type="button" onClick={hide}>回到树下 · {clues[light]}</button>}
        <footer>仅统计当前列表中有日期的已完成任务，按状态更新时间归入月份。</footer>
      </section>
    </div>}
  </section>;
}
