import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Curator} from '../../src/widgets/editors/canvas/curator';
import {FreeStudio} from '../../src/widgets/editors/canvas/free-studio';
import {api} from './runtime';
import sample from 'local:sample';

const entries = [
  ['pun-game', '猜个谐音', '把看见的东西连起来读。'],
  ['scratch-shop', '夜间小店', '擦掉门上的雾，看看今天卖什么。'],
  ['normal-detour', '绕个弯', '从跳台出发，试试另一条路。'],
].map(([slug,title,brief],i)=>({
  seq:i+1,slug,title,brief,author:'晴间示例',category:'互动',
  instructions:brief,candidate:true,state:'approved',
}));

const mode = new URLSearchParams(location.search).get('studio');
const storageKey = 'qingjian-curator-local-v1';
const initial = {rev:0,draft:{title:'再来一次',subtitle:'三件可以动手玩的作品',order:[1,2,3]},live:null};
const studio = {
  local:true,
  initial:mode==='draft'||mode==='react'?mode:null,
  render:(key,show,leave)=><FreeStudio show={show} onClose={()=>{
    history.replaceState(null,'',location.pathname);
    leave();
  }} studio={{
    key:storageKey+'-'+key,seed:key==='react'?[sample]:[],
    compilePart:api.compilePart,
    generate:(p,q,signal,progress)=>api.previewBotPrompt(null,p,q,signal,progress),
  }}/>
};

function LocalEditor(){
  const [board,set]=useState(()=>JSON.parse(localStorage.getItem(storageKey))||initial);
  const [buffer,update]=useState(null);
  function run(op,draft){
    if(op!=='draft')return false;
    const next={draft,rev:board.rev+1,live:null};
    try{localStorage.setItem(storageKey,JSON.stringify(next))}
    catch{alert('本机存储不可用，此次仅在当前页面保留。')}
    set(next);
    return true;
  }
  return <Curator studio={studio} board={board} entries={entries} busy={false}
    run={run} details={item=>alert(item.instructions)} buffer={buffer} update={update}/>;
}
createRoot(document.getElementById('root')).render(<LocalEditor/>);
