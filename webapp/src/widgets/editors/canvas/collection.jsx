import React,{createContext,useContext,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {art,designs} from '../art';
import plane from '../again/p1-01.webp';
import singer from '../again/p1-03.webp';
import styles from './canvas.css?inline';
import venueStyles from './exhibition.css?inline';

const library=createContext(null);
export const useCollection=()=>useContext(library);
const presets=[
  {id:'hen',label:'摄影师',src:designs[0].cover,cut:true},
  {id:'shop',label:'夜间小店',src:designs[1].cover},
  {id:'jump',label:'跳台',src:designs[2].cover},
  {id:'plane',label:'飞行员',src:plane,cut:true},
  {id:'singer',label:'歌唱家',src:singer,cut:true},
];
export function CanvasScope({entries,children,live=false}){
  const host=useRef(null);
  const [root,attach]=useState(null);
  useLayoutEffect(()=>{attach(host.current.shadowRoot||host.current.attachShadow({mode:'open'}))},[]);
  const value=useMemo(()=>{
    const data=entries.map(item=>({...item,cover:art(item)?.cover}));
    const lookup=Object.fromEntries(data.map(item=>[item.seq,item]));
    const items=data.map(item=>({id:item.seq,label:item.title,src:item.cover,cut:item.cover===designs[0].cover}));
    const pictures=[...items.filter(p=>p.src),...presets];
    const index=new Map(pictures.map(p=>[p.id,p]));
    return {data,lookup,items,pictures,picture:id=>index.get(id)||presets[0]};
  },[entries]);
  return <div className={live?'canvas-live':'canvas-admin'} ref={host}>
    {root&&createPortal(<library.Provider value={value}><style>{styles}{venueStyles}</style>{children}</library.Provider>,root)}
  </div>;
}
export function Thumb({id}){
  const item=useCollection().lookup[id];
  return <span className={item?.cover===designs[0].cover?'thumb contain':'thumb'}>{item?.cover?<img src={item.cover} alt=""/>:item?.title.slice(0,1)}</span>;
}
export const number=n=>String(n).padStart(2,'0');
