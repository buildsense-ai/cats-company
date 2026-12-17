import { previewStorage } from './tide-storage';
import React, { useRef, useState } from 'react';
import { AlignLeft, Aperture, ArrowUpRight, Check, Compass, Feather, ListChecks, Orbit, Palette, Plus, Search, X } from 'lucide-react';

const catalog = [
  ['排版手记','将长文整理成层次清楚的阅读版。','折枝','写作',AlignLeft,'#ecd2aa','保留原文语气，为长文划分段落、提取小标题，并给出一版适合手机阅读的排版。','一篇长文 → 分节阅读稿'],
  ['色彩采集','从一张图片提取一组配色。','林由','设计',Palette,'#b5d6cf','从我提供的图片中提取五种主色，标注 HEX 色值，分别推荐背景、正文和强调色。','一张参考图 → 五色配色表'],
  ['星空导览','整理夜空中的星座和观测方向。','阿松','探索',Orbit,'#bccde4','先向我确认城市和观测时间，再列出当晚可能看到的星座、方位与辨认特征。','城市与时间 → 观星清单'],
  ['镜头笔记','把一段小故事拆成可以拍摄的镜头。','折枝','设计',Aperture,'#edc1ac','将故事拆为六个分镜，逐一说明景别、画面、时长和转场。','故事 → 分镜脚本'],
  ['散步地图','为一个空闲的下午设计步行路线。','小屿','探索',Compass,'#c8d4a8','询问出发地、空闲时长与步行偏好，规划一条慢走路线，标明需要核实的开放时间。','起点和时长 → 散步路线'],
  ['信件润色','留下自己的语气，把想说的写得更清楚。','林由','写作',Feather,'#dfc6cd','在不改变原意的前提下润色信件，保留我习惯的用词，给出简短和完整两版。','信件草稿 → 双版本回信'],
];
const own = ['每周回顾','把本周的工作笔记整理成一页摘要。','仅自己可见','整理',ListChecks,'#d0c4df','按完成事项、待解决的问题、下周计划整理本周笔记，不补写没有记录的成果。','工作笔记 → 一页周报'];
const key = 'catsco.tide.lab.added';
function read() {
  try { const a = JSON.parse(previewStorage.getItem(key)); return Array.isArray(a) ? a : []; }
  catch { return []; }
}
function Stamp({item}) {
  const Icon = item[4];
  return <span aria-hidden="true" className="ts-stamp" style={{'--paper':item[5]}}><Icon size={29} strokeWidth={1.3}/></span>;
}
export default function LabSkills({mineFirst,onIdea,embedded}) {
  const [mine, choose] = useState(mineFirst);
  const [added, update] = useState(read);
  const [query, search] = useState('');
  const [category, filter] = useState('全部');
  const [item, select] = useState(own);
  const [message, tell] = useState('');
  const [example, edit] = useState('');
  const versionsKey = key + '.instructions';
  const [versions,persist] = useState(()=>{
    try { return JSON.parse(previewStorage.getItem(versionsKey)) || {}; } catch { return {}; }
  });
  const history = versions[item[0]] || [];
  function saveVersion() {
    const next = {...versions,[item[0]]:[example.trim(),...history].slice(0,10)};
    try {
      previewStorage.setItem(versionsKey,JSON.stringify(next));
      persist(next);tell('已保存到我的技能，仅在本机生效。');
      if (item !== own && !added.includes(item[0])) change(item);
    } catch { tell('本机空间不足，未能保存。'); }
  }
  const dialog = useRef(null);
  const personal = [own,...catalog.filter(s => added.includes(s[0]))];
  const list = (mine ? personal : catalog).filter(s => (category === '全部' || s[3] === category)
    && s.slice(0,4).join(' ').includes(query.trim()));
  function change(s) {
    const name = s[0], saved = added.includes(name);
    const next = saved ? added.filter(n=>n!==name) : [...added,name];
    try {
      previewStorage.setItem(key, JSON.stringify(next));
      update(next);
      if(saved && mine) filter("全部");
      tell('「'+name+'」'+(saved?'已从我的技能移除，个人版本仍保留':'已添加到我的技能'));
      if (saved && mine) dialog.current.close();
    } catch { tell('本机空间不足，修改未保存。'); }
  }
  function action(s) {
    const saved = added.includes(s[0]);
    return s !== own && <button className="ts-add" aria-label={(saved ? mine?'移除':'已添加':'添加')+s[0]}
      disabled={saved && !mine} onClick={()=>change(s)}>{saved ? mine?'移除':<><Check size={14}/>已添加</>:<><Plus size={14}/>添加</>}</button>;
  }
  function reset() { search(''); filter('全部'); tell(''); }
  return <section className="ts">
    <div className="ts-intro">{embedded ? <p>仅自己可见 · {personal.length} 项技能</p> : <div><small>SKILL LIBRARY　 /　 {mine?'个人收藏':'公开目录'}</small>
      <h1>{mine?'我的技能':'技能库'}</h1><p>{mine?'私有技能只对自己可见。移除收藏不会影响原作者。':'挑一个技能，看看它能帮你完成哪一步。'}</p></div>}
      <label className="ts-search"><Search size={17}/><input data-cc-input-feedback="off" type="search" aria-label="搜索技能" placeholder="搜索技能或作者" value={query} onChange={e=>search(e.target.value)}/></label>
    </div>
    {!embedded && <div className="ts-bar">{['公开技能','我的技能'].map((name,i)=><button key={name} aria-pressed={mine===!!i}
      onClick={()=>{choose(!!i);reset();}}>{name} <sup>{i?personal.length:catalog.length}</sup></button>)}</div>}
    <div className="ts-filters">{[...new Set(['全部',...(mine?personal:catalog).map(s=>s[3])])].map(c=>
      <button key={c} aria-pressed={category===c} onClick={()=>filter(c)}>{c}</button>)}<small role="status">{message}</small></div>
    <div className="ts-list">{list.map(s=><article key={s[0]}>
      <button className="ts-open" onClick={()=>{select(s);edit(mine && versions[s[0]]?.[0] || s[6]);tell('');dialog.current.showModal();}}>
        <Stamp item={s}/><span><b>{s[0]} <ArrowUpRight size={14}/></b><span>{s[1]}</span><small>{s[3]}　 /　 {s[2]}{mine && versions[s[0]]?.length ? " · 已自定义" : ""}</small></span>
      </button>{action(s)}
    </article>)}</div>
    {!list.length && <p>没有匹配的技能。 <button className="tl-pill" onClick={reset}>清除筛选</button></p>}
    <dialog ref={dialog} aria-label="技能详情" onClick={e=>{if(e.target===dialog.current)dialog.current.close();}}>
      <div><button className="ts-close" aria-label="关闭详情" onClick={()=>dialog.current.close()}><X size={19}/></button>
      <Stamp item={item}/><h2>{item[0]}</h2><small>{item[3]}　 /　 {item[2]}</small><p>{item[7]}</p>
      <label>带到工作台的指令<textarea maxLength={4000} rows={4} value={example} onChange={e=>edit(e.target.value)}/></label>
      {history.length>0 && <details className="ts-history"><summary>我的指令版本 · 保留最近 10 次</summary>
        {history.map((text,i)=><button key={i} onClick={()=>edit(text)}>{i===0?'当前':'前 '+i+' 版'}　{text}</button>)}
        <button onClick={()=>edit(item[6])}>恢复原始指令</button>
      </details>}
      <p>保存个人版本不会改动原作者的技能。去工作台只填入草稿，不自动发送或安装。</p>
      <div className="tl-actions"><button disabled={!example.trim() || example.trim()===(history[0]||item[6])} onClick={saveVersion}>保存个人版本</button><button className="primary" disabled={!example.trim()} onClick={()=>{dialog.current.close();onIdea(example.trim());}}>去工作台 <ArrowUpRight size={15}/></button></div>
      <small role="status">{message}</small></div>
    </dialog>
  </section>;
}
