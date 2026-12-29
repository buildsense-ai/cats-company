import React,{useRef} from 'react';
import {ArrowUpRight,ArrowUp,Ellipsis,Plus} from 'lucide-react';
import {Thumb,number} from './collection';
import {currentExhibit,sections} from './exhibition';

export function Venue({show:s,phone,children}){
  const e=currentExhibit(s);
  const style={'--sheet':s.paper,'--type':s.ink,'--accent':e.accent};
  return <div className={'paper'+(phone?' phone':'')} style={style}>
    <div className={'venue layout-'+e.layout+' texture-'+e.material+' motion-'+e.motion}>
      {children}
    </div>
  </div>;
}

// A small printed mark for each visual language. No third-party artwork or scripts.
export function Mark({layout}){
  if(!layout||layout==='grid')return null;
  return <svg className={'imprint '+layout} viewBox="0 0 100 100" fill="none" aria-hidden="true">
    {layout==='gallery'?Array.from({length:10},(_,i)=>
      <ellipse key={i} cx="50" cy="50" rx={47-i*2.6} ry="22" transform={'rotate('+(i*8-42)+' 50 50)'} stroke="currentColor" strokeWidth=".85"/>):
    layout==='archive'?<>
      {Array.from({length:29},(_,i)=><rect key={i} x={4+3.2*i} y="28" width={i%3===0?2.3:i%4===0?.5:1} height={i%5===0?46:40} fill="currentColor"/>)}
      <path d="M4 20H96M4 80H96" stroke="currentColor"/>
    </>:<>
      <path fill="currentColor" d="M52 0 60 29 84 10 76 37 100 36 78 54 99 68 69 69 76 97 54 76 36 100 35 72 5 82 26 57 0 47 30 39 14 12 42 27Z"/>
      <path d="M36 48v-8m18 8v-8M32 57q15 16 33-2" stroke="var(--sheet)" strokeWidth="4" strokeLinecap="round"/>
    </>}
  </svg>;
}

export function Exhibition({show:s,rows,list,open,disabled,tools}){
  const e=currentExhibit(s);
  const groups=sections(rows,e);
  const chaptered=groups.some(g=>g.heading);
  const stops=useRef(new Map());
  const index=groups.filter(g=>g.heading);
  function navigate(id){
    const node=id?stops.current.get(id):list.current?.closest('.venue');
    node?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  const textBlock=(key,value)=>value?.trim()&&(tools?
    <button className={'curator-copy '+key} onClick={()=>tools.copy(key)}>{value}</button>:
    <p className={'curator-copy '+key}>{value}</p>);
  return <div className="walking">
    <div className="line work-top" ref={list}>
      <h2>{e.story?.trim()?'策展手记':'参展作品'} <small>{number(rows.length)} 件</small></h2>
      {tools&&<button className="add" disabled={tools.full} onClick={tools.add}><Plus size={17}/>添加作品</button>}
    </div>
    {textBlock('story',e.story)}
    {!tools&&index.length>1&&<nav className="chapter-map" aria-label="展览目录">{index.map(({heading,items},n)=>
      <button key={items[0].item.seq} onClick={()=>navigate(items[0].item.seq)}><i>{number(n+1)}</i>{heading}<ArrowUpRight size={14}/></button>)}</nav>}
    {groups.map(({heading,items},group)=><section className="chapter" key={items[0].item.seq}
      ref={node=>{const id=items[0].item.seq;if(node)stops.current.set(id,node);else stops.current.delete(id)}}>
      {heading&&<h3 className="chapter-heading"><i>{number(group+(groups[0].heading?1:0))}</i>{heading}</h3>}
      <div className={'cards'+(chaptered?' divided':'')}>
        {items.map(({item,index})=>{
          const {seq,title,author,brief}=item;
          const feature=e.features[seq];
          return <article key={seq} className={[tools?.drop===index?'over':'',tools?.picked===seq?'marked':'',feature?'featured':''].join(' ')}
            {...tools?.drag(index)}>
            <button className="card-open" disabled={disabled} onClick={()=>open(item)}>
              <Thumb id={seq}/>
              <span className="caption">
                {e.layout!=='grid'&&<span className="serial">{number(index+1)} <ArrowUpRight size={16}/></span>}
                <b>{title}</b><span className="author">{author}</span>
                <span className="note">{s.notes[seq]||brief}</span>
              </span>
            </button>
            {tools&&<button className="dots" aria-label={'编辑'+title} onClick={()=>tools.manual(seq)}><Ellipsis size={17}/></button>}
          </article>;
        })}
      </div>
    </section>)}
    {!rows.length&&<button className="empty" disabled={!tools?.count} onClick={tools?.add}>{!tools?'尚未选入作品':!tools.count?'请先在投稿审核中加入策展候选':'从策展候选选择第一件作品'}</button>}
    {textBlock('closing',e.closing)}
    {!tools&&chaptered&&<button className="back-venue" onClick={()=>navigate(null)}><ArrowUp size={15}/>回到展览封面</button>}
  </div>;
}
