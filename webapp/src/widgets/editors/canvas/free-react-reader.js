// The component runs in a second opaque document. Neither the curator's
// document nor the reader evaluates user source. Only compiled JS/CSS travel.
function reactIsland(){
  const nonce=document.currentScript.nonce;
  addEventListener('message',event=>{
    if(event.source!==parent||!event.ports[0])return;
    const channel=event.ports[0];
    const send=(type,value)=>channel.postMessage({type,value});
    const {js,css,items,props,name}=event.data;
    const fail=e=>send('error',String(e?.message||e||'未能载入组件').slice(0,180));
    addEventListener('error',e=>fail(e.error||e.message));
    addEventListener('unhandledrejection',e=>fail(e.reason));
    const root=document.getElementById('app');
    const style=document.createElement('style');
    style.textContent=css;
    document.head.append(style);
    window.__mount={props,items,name,send};
    let h=0;
    const resize=()=>{
      const px=Math.ceil(Math.max(root.getBoundingClientRect().height,root.scrollHeight));
      if(px&&Math.abs(h-px)>1){h=px;send('height',px)}
    };
    new ResizeObserver(resize).observe(root);
    const script=document.createElement('script');
    script.nonce=nonce;script.textContent=js;
    document.body.append(script);
    resize();
  },{once:true});
}

function attachReact(host,part,nonce,items,forward){
  const frame=document.createElement('iframe');
  frame.setAttribute('sandbox','allow-scripts');
  frame.setAttribute('referrerpolicy','no-referrer');
  frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'");
  frame.title=part.label||part.id;
  const height=Math.max(80,Math.min(1800,Number(part.height)||320));
  frame.style.cssText='display:block;border:none;width:100%;max-width:100%;background:transparent;height:'+height+'px';
  const policy="default-src 'none';script-src 'nonce-"+nonce+"';style-src 'unsafe-inline';img-src data:; font-src data:;frame-src 'none';base-uri 'none';form-action 'none';connect-src 'none';worker-src 'none';object-src 'none'";
  const src='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;font:14px/1.5 system-ui,sans-serif}#app{display:flow-root}*{box-sizing:border-box}html{scrollbar-width:thin}</style></head><body><div id="app"></div><script nonce="'+nonce+'">('+reactIsland.toString()+')();<\/script></body></html>';
  return new Promise((resolve,reject)=>{
    const {port1,port2}=new MessageChannel();
    let ready=false,resizes=0;
    const fail=reason=>{
      clearTimeout(timer);port1.close();frame.remove();
      const message=part.id+' · '+reason;
      if(ready)forward('error',message);else reject(new Error(message));
    };
    const timer=setTimeout(()=>fail('React 组件启动超时，请检查导出和依赖。'),8000);
    port1.onmessage=({data})=>{
      if(!data||typeof data!=='object')return;
      const {type,value}=data;
      if(type==='ready'&&!ready){ready=true;clearTimeout(timer);resolve()}
      else if(type==='height'&&!part.height&&Number.isFinite(value)&&resizes++<120){
        frame.style.height=Math.max(32,Math.min(1600,value+1))+'px';
      }else if(type==='error')fail('组件运行失败。请在组件预览里检查。'+(part.preview?' '+String(value).slice(0,170):''));
      else if(type==='work'&&items.some(x=>x.seq===value))forward('work',value);
      else if(type==='ticket'&&typeof value==='string')forward('ticket',value.slice(0,90));
    };
    frame.onload=()=>{
      frame.onload=null;
      frame.contentWindow.postMessage({js:part.js,css:part.css,props:part.props||{},name:part.exportName,items:items.map(({seq,title,brief,author})=>({seq,title,brief,author}))},'*',[port2]);
    };
    frame.srcdoc=src;
    host.replaceChildren(frame);
  });
}
