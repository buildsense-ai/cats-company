import reactReader from './free-react-reader.js?raw';
import effectsModule from './free-effects.js?raw';
import runtime from './free-runtime.js?raw';

import {libraryScripts} from './free-libraries';
import {usedParts} from './free-parts';
const effects=effectsModule.replace('export function mountEffects','function mountEffects');
export function readerDocument(page){
  const nonce=crypto.randomUUID().replaceAll('-','');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-'+nonce+'\'; worker-src blob:; frame-src about:; style-src \'unsafe-inline\'; img-src data:; font-src data:; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;min-height:100%;scrollbar-width:none}#art{display:contents}button{font:inherit;color:inherit}dialog{padding:0;border:0;border-radius:16px;width:min(400px,90vw);max-height:90dvh;overflow:hidden;background:#fff9e9;box-shadow:0 16px 72px #04162366}dialog::backdrop{background:#051928a8;backdrop-filter:blur(5px)}dialog[open]{animation:appear .28s ease-out}@keyframes appear{from{translate:0 12px;opacity:0}}</style>'+
    libraryScripts(page?.html,nonce)+'<body><div id="art"></div><dialog><div></div></dialog><script nonce="'+nonce+'">'+reactReader+'\n'+effects+'\n'+runtime+'<\/script></body></html>';
}

export function exhibitionFile(bundle){
  const safe=value=>JSON.stringify(value).replaceAll('<','\\u003c');
  // Export the current scene only, never the rest of a curator's image tray.
  const template=document.createElement('template');
  template.innerHTML=bundle.page.html;
  const used=new Set(Array.from(template.content.querySelectorAll('img[data-asset]'),img=>img.dataset.asset));
  const assets=bundle.assets.filter(a=>used.has(a.id)).map(({id,src})=>({id,src}));
  const {title,css,html,js}=bundle.page;
  const data={page:{title,css,html,js},assets,parts:usedParts(html,bundle.parts),items:bundle.items.map(({seq,title,brief,instructions,author,cover})=>({seq,title,brief,instructions,author,cover}))};
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}p{position:fixed;bottom:12px;background:white;color:#803920}</style>'+
    '<iframe title="互动展览" sandbox="allow-scripts allow-downloads" referrerpolicy="no-referrer"></iframe><p hidden></p><script>'+
    'const frame=document.querySelector("iframe"),data='+safe(data)+';document.title=data.page.title;'+
    'frame.onload=()=>{const link=new MessageChannel();link.port1.onmessage=({data})=>{if(data.type==="error"){const p=document.querySelector("p");p.textContent=data.value;p.hidden=false}};frame.contentWindow.postMessage(data,"*",[link.port2])};frame.srcdoc='+safe(readerDocument(bundle.page))+';<\/script></html>';
}
