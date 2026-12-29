// Trusted reader. Runs only inside an opaque, network-disabled sandbox.
// Generated JavaScript is never evaluated in the DOM or on the UI thread.
(() => {
  const readerNonce=document.currentScript.nonce;
  const htmlTags=new Set('main div section article aside header footer nav h1 h2 h3 h4 h5 h6 p span b strong small i em s ul ol li pre code img time button details summary figure figcaption label br hr dl dt dd mark blockquote address sub sup u'.split(' '));
  const svgTags=new Set('svg g path line circle ellipse rect text tspan polygon polyline defs linearGradient radialGradient stop clipPath mask pattern'.split(' '));
  const svgNS='http://www.w3.org/2000/svg';
  const attrs=/^(?:id|class|type|tabindex|role|title|alt|open|lang|aria-[\w-]+|data-[\w-]+)$/i;
  const vector=/^(?:d|viewBox|points|x|y|x1|y1|x2|y2|cx|cy|dx|dy|rx|ry|r|width|height|fill|stroke|stroke-width|stroke-linecap|stroke-linejoin|stroke-dasharray|fill-rule|transform|opacity|text-anchor|font-size|offset|stop-color|stop-opacity|preserveAspectRatio|fill-opacity|stroke-opacity|gradientUnits|gradientTransform|patternUnits)$/i;
  const unsafe=/(?:@import|url\s*\(\s*['"]?(?![#])|expression\s*\(|image-set\s*\()/i;
  const safeCSS=value=>{if(unsafe.test(value))throw Error('请改用内联图形或素材编号，不使用外部资源。');return value};
  const picture=value=>typeof value==='string'&&/^data:image\/(png|jpeg|webp|gif);base64,/i.test(value)?value:'';
  function draw(raw,items,assets){
    const template=document.createElement('template');
    template.innerHTML=raw;
    let count=0;
    function build(root,depth){
      if(depth>55||++count>2700)throw Error('场景过于复杂，请减少重复图形。');
      if(root.nodeType===3)return document.createTextNode(root.nodeValue);
      if(root.nodeType!==1)return document.createDocumentFragment();
      const svg=root.namespaceURI===svgNS;
      const name=root.localName;
      if(!(svg?svgTags:htmlTags).has(name))throw Error('不支持 <'+name+'>，请改用常规元素或内联 SVG。');
      const el=svg?document.createElementNS(svgNS,name):document.createElement(name);
      for(const {name:key,value} of root.attributes){
        if(key==='style'){el.style.cssText=safeCSS(value);continue}
        if(/^on/i.test(key)||['href','src','xlink:href'].includes(key))throw Error('请移除 '+key+' 属性，使用 data-act、data-cover 或 data-asset。');
        if(!attrs.test(key)&&!(svg&&vector.test(key)))continue;
        if(key==='data-tilt'||key.startsWith('data-tilt-'))continue;
        el.setAttribute(key,svg?safeCSS(value):value);
      }
      if(name==='img'){
        const src=picture(el.dataset.asset?assets.find(a=>a.id===el.dataset.asset)?.src:items.find(a=>String(a.seq)===el.dataset.cover)?.cover);
        if(src)el.src=src;
        el.draggable=false;
      }
      if(el.matches('[data-act],[data-work],[data-ticket]')&&!el.matches('button')){
        el.tabIndex=0; el.setAttribute('role','button');
      }
      for(const child of root.childNodes)el.append(build(child,depth+1));
      return el;
    }
    const tree=document.createDocumentFragment();
    for(const child of template.content.childNodes)tree.append(build(child,0));
    return tree;
  }
  function run({page,items,assets,parts=[],check=false},port){
    const send=(type,value)=>port.postMessage({type,value});
    const root=document.getElementById('art');
    const style=document.createElement('style');
    style.textContent=safeCSS(page.css);
    document.head.append(style);
    root.append(draw(page.html,items,assets));
    if(!root.children.length)throw Error('未生成可见的展览内容。');
    const base=document.createElement('style');
    base.textContent='[data-drag]{touch-action:none}[data-act],[data-work],[data-ticket]{cursor:pointer}button{font-family:inherit}body[data-pick] #art iframe{pointer-events:none!important}body[data-pick] #art *{cursor:crosshair!important}body[data-pick] #art [data-hover]{outline:2px solid #ffb94e!important;outline-offset:-2px!important}@media(prefers-reduced-motion:reduce){*{animation-duration:.001ms!important;transition:none!important}}';
    document.head.append(base);

    for(const el of root.querySelectorAll('[data-work],[data-cover],[data-asset]')){
      for(const key of ['work','cover','asset']){
        if(el.dataset[key]===undefined)continue;
        const ok=key==='asset'?assets.some(a=>a.id===el.dataset.asset):items.some(a=>String(a.seq)===el.dataset[key]);
        if(!ok)throw Error('请更正未选中的 data-'+key+' 编号 '+el.dataset[key].slice(0,20));
      }
    }
    mountEffects(root,parts,draw,safeCSS);
    const dialog=document.querySelector('dialog');
    const ui=dialog.querySelector('div').attachShadow({mode:'open'});
    const visited=new Set();
    const pad=n=>String(n).padStart(2,'0');
    function modal(item,message){
      if(dialog.open)return;
      const isTicket=!item;
      if(item)visited.add(item.seq);
      const now=new Date();
      const date=[now.getFullYear(),pad(now.getMonth()+1),pad(now.getDate())].join('.')+'   '+pad(now.getHours())+':'+pad(now.getMinutes());
      const no=String(now.getTime()).slice(-6);
      ui.innerHTML='<style>section{position:relative;max-height:82dvh;overflow:auto;scrollbar-width:thin;padding:20px;box-sizing:border-box;background:#fff9e9;color:#213b37;font:14px/1.75 system-ui,sans-serif;text-align:left;overflow-wrap:anywhere}header{font:600 11px monospace;letter-spacing:.12em;color:#477164;margin-bottom:18px}button{border:0;cursor:pointer;border-radius:30px;background:#18483e;color:#fffdf3;padding:11px 18px;font:14px system-ui}button.close{position:absolute;right:13px;top:12px;background:transparent;color:#384944;font-size:20px;padding:4px 10px}h2{font:700 24px/1.45 serif;margin:12px 0 6px}p{margin:9px 0 19px}img{display:block;width:100%;max-height:37vh;object-fit:contain;border-radius:6px;background:#f7efd8}small{display:block;color:#676652;margin-bottom:8px}hr{border:0;border-top:1px dashed #7d8879;margin:18px 0}b{font:14px monospace}footer{display:flex;align-items:center;justify-content:space-between;gap:8px}i{display:block;height:34px;background:repeating-linear-gradient(90deg,#234137 0 1px,transparent 1px 4px,#234137 4px 7px,transparent 7px 9px,#234137 9px 11px,transparent 11px 13px);margin:24px 0 10px}article{white-space:pre-line}</style><section><button class="close" aria-label="关闭">×</button><header></header><figure style="margin:0"></figure><h2></h2><small></small><hr><article></article><p></p><footer><b></b><button></button></footer></section>';
      const find=s=>ui.querySelector(s);
      const text=(s,v)=>{find(s).textContent=v};
      const titles=items.filter(w=>visited.has(w.seq)).map(w=>w.title);
      text('header',isTicket?'QINGJIAN  /  ADMIT ONE':'QINGJIAN  /  EXHIBIT '+pad(items.indexOf(item)+1));
      text('h2',item?.title||page.title);
      text('small',isTicket?date:item.author||'晴间选送');
      if(picture(item?.cover)){const img=new Image();img.src=item.cover;img.alt=item.title;find('figure').append(img)}
      text('article',isTicket?titles.map((s,i)=>pad(i+1)+'   '+s).join('\n'):item.brief);
      const note=typeof message==='string'&&message.trim()?message.slice(0,100):'谢谢你来。';
      text('p',isTicket?note:item.instructions||'');

      text('b',isTicket?'NO. '+no:pad(visited.size)+' / '+pad(items.length));
      text('footer button',isTicket?'保存凭证':'继续逛');
      find('.close').onclick=()=>dialog.close();
      if(!isTicket)find('footer button').onclick=()=>dialog.close();
      else {
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
        const lines=(str,font)=>{
          ctx.font=font;
          const out=[''];
          for(const c of str){if(ctx.measureText(out.at(-1)+c).width>604)out.push('');out[out.length-1]+=c}
          return out;
        };
        const heading=lines(page.title,'bold 46px serif');
        const rows=titles.flatMap((t,i)=>lines(pad(i+1)+'   '+t,'27px sans-serif'));
        const end=lines(note,'28px serif');
        canvas.width=740;canvas.height=530+heading.length*63+rows.length*48+end.length*45;
        ctx.fillStyle='#173f3b';ctx.fillRect(0,0,740,canvas.height);
        ctx.fillStyle='#fff9e9';ctx.fillRect(26,26,688,canvas.height-52);
        ctx.fillStyle='#153d39';
        let y=102;
        const line=(s,size,h)=>{ctx.font=size;ctx.fillText(s,68,y);y+=h};
        line('Q I N G J I A N     /     ADMIT ONE','bold 22px monospace',95);
        heading.forEach(s=>line(s,'bold 46px serif',63));
        line(date,'24px monospace',52);
        ctx.setLineDash([8,8]);ctx.strokeStyle='#385b50';ctx.beginPath();ctx.moveTo(68,y);ctx.lineTo(667,y);ctx.stroke();y+=70;
        rows.forEach(s=>line(s,'27px sans-serif',48));
        y+=32;end.forEach(s=>line(s,'28px serif',45));
        y+=35;for(let x=68;x<665;x+=9)ctx.fillRect(x,y,2+(x%5),55);
        y+=100;line('NO. '+no,'22px monospace',0);
        ctx.save();ctx.translate(590,107);ctx.rotate(-.13);
        ctx.lineWidth=3;ctx.setLineDash([]);ctx.strokeStyle='#a34631';ctx.fillStyle='#a34631';
        ctx.strokeRect(-70,-35,140,60);ctx.font='bold 26px serif';ctx.fillText(page.title.includes('寄存')?'已 寄 存':'纪 念 票',-49,4);ctx.restore();
        const image=new Image();
        image.alt=page.title+' · '+titles.join('、')+' · '+note;
        image.src=canvas.toDataURL('image/png');
        image.style.maxHeight='min(53dvh, max(150px, 82dvh - 169px))';
        find('figure').append(image);
        for(const selector of ['h2','small','article','hr'])find(selector).remove();
        text('p','也可以长按或右键图片保存。');
        find('p').style.cssText='font-size:12px;color:#626754;margin:8px 0 12px';
        find('footer button').onclick=e=>{
          if(!e.isTrusted)return;
          const a=document.createElement('a');
          a.href=image.src;a.download='晴间-'+no+'.png';
          find('footer').append(a);a.click();a.remove();
        };
      }
      dialog.showModal();
    }
    dialog.onclick=e=>{if(e.target===dialog)dialog.close()};
    const open=n=>{const item=items.find(a=>a.seq===Number(n));if(item)modal(item);else send('error','这件作品没有加入展览。')};
    const islands=[];
    const notify=(kind,value)=>{
      if(kind==='work')open(value);
      if(kind==='ticket')modal(null,value);
      if(kind==='error')send('error',value);
    };
    for(const host of root.querySelectorAll('[data-part]')){
      const part=parts.find(p=>p.id===host.dataset.part);
      if(part?.kind==='react'){
        if(islands.length>=8)throw Error('单个页面最多可放置八个 React 组件。');
        islands.push(attachReact(host,part,readerNonce,items,notify));
      }
    }
    const mounted=Promise.all(islands);
    mounted.catch(err=>send('error',err.message));
    const workerBridge=String.raw `
    'use strict';
    function flip(...args){self.postMessage(['flip',...args])}
    function write(...args){self.postMessage(['write',...args])}
    function paint(...args){self.postMessage(['paint',...args])}
    function go(...args){self.postMessage(['go',...args])}
    function work(...args){self.postMessage(['work',...args])}
    function ticket(...args){self.postMessage(['ticket',...args])}
    `;
    const hook=`
    self.onmessage=e=>{
      const [id,info]=e.data;
      if(id===null){self.postMessage(['pong']);return}
      act(id,info);
    };
    act('init',{});
    self.postMessage(['ready']);
    `;
    const url=URL.createObjectURL(new Blob([workerBridge,page.js,'\n',hook],{type:'text/javascript'}));
    const worker=new Worker(url);
    let last=Date.now(),volume=0,alive=true;
    const stop=reason=>{
      if(!alive)return;alive=false;clearInterval(tick);worker.terminate();URL.revokeObjectURL(url);send('error',reason.slice(0,300));
    };
    const tick=setInterval(()=>{
      volume=0;
      if(document.hidden){last=Date.now();return}
      if(Date.now()-last>5500)return stop('互动程序无响应，已停止。请让小巴修复。');
      worker.postMessage([null]);
    },1400);
    document.addEventListener('visibilitychange',()=>{last=Date.now()});
    worker.onerror=e=>{e.preventDefault();stop(e.message||'互动程序无法启动')};
    worker.onmessage=async({data})=>{
      if(!alive||!Array.isArray(data))return;
      if(++volume>3000)return stop('动效太密集，已暂停。请减少更新频率。');
      const [kind,q,a,b]=data;
      if(kind==='pong'){last=Date.now();return}
      if(kind==='ready'){
        try{await mounted}catch{return}
        if(!alive)return;
        if(!check){send('ready');return}
        setTimeout(()=>{
          if(!alive)return;
          const width=document.documentElement.scrollWidth;
          const visible=Array.from(root.children).some(el=>{const r=el.getBoundingClientRect();return r.width>1&&r.height>1});
          if(!visible&&!root.querySelector('button,svg,img'))return stop('画面没有可见内容。');
          const overflow=width-innerWidth;
          if(overflow>12&&!['hidden','clip'].includes(getComputedStyle(document.body).overflowX))return stop('在 '+innerWidth+'px 宽的画布右侧溢出 '+overflow+'px，请做响应式适配。');
          send('ready');
        },290);
        return;
      }
      if(kind==='work')return open(q);
      if(kind==='ticket')return modal(null,q);
      if(typeof q!=='string'||!q||q.length>140)return;
      try{
        const nodes=q==='body'?[document.body]:q===':root'?[document.documentElement]:root.querySelectorAll(q);
        for(const el of nodes){
          if(kind==='flip'&&typeof a==='string')b===undefined?el.classList.toggle(a):el.classList.toggle(a,!!b);
          if(kind==='write')el.textContent=String(a).slice(0,1500);
          if(kind==='go')el.scrollIntoView({block:'center',behavior:'smooth'});
          if(kind==='paint'&&/^--[\w-]+$/.test(a))el.style.setProperty(a,safeCSS(String(b).slice(0,160)));
        }
      }catch{stop('请检查交互选择器 '+q)}
    };
    const post=(id,info={})=>{if(alive)worker.postMessage([id,info])};
    let picking=false,hover=null,drag=null;
    function inspect(value){
      picking=value;
      document.body.toggleAttribute('data-pick',picking);
      hover?.removeAttribute('data-hover');hover=null;
    }
    port.onmessage=e=>inspect(e.data===true);
    const actionable='[data-act],[data-work],[data-ticket]';
    function choose(el){
      const target=el.closest(actionable)||el.closest('[data-fx],[data-part]')||el;
      const label=target.getAttribute('aria-label')||target.dataset.part||target.textContent.trim().replace(/\s+/g,' ').slice(0,38)||target.id||target.getAttribute('class')||target.localName;
      inspect(false);
      const clean=target.cloneNode(true);
      clean.querySelectorAll('iframe').forEach(child=>child.remove());
      send('select',{label:String(label).slice(0,60),fragment:clean.outerHTML.replace(/src="data:[^"]+"/g,'').slice(0,460)});
    }
    root.addEventListener('click',e=>{
      if(picking){e.preventDefault();choose(e.target);return}
      const el=e.target.closest(actionable);
      if(!el)return;
      if(el.hasAttribute('data-work'))open(el.dataset.work);
      else if(el.hasAttribute('data-ticket'))modal(null,el.dataset.ticket);
      else post(el.dataset.act,{x:e.clientX/innerWidth,y:e.clientY/innerHeight,phase:'click'});
    });
    root.addEventListener('keydown',e=>{
      const el=e.target.closest(actionable);
      if(el&&el.localName!=='button'&&(e.key==='Enter'||e.key===' ')){e.preventDefault();el.click()}
    });
    function slide(e,phase){
      const r=drag.getBoundingClientRect(),clamp=n=>Math.min(1,Math.max(0,n));
      post(drag.dataset.drag,{x:clamp((e.clientX-r.x)/r.width),y:clamp((e.clientY-r.y)/r.height),phase});
    }
    root.onpointerdown=e=>{
      if(picking)return;
      drag=e.target.closest('[data-drag]');
      if(drag){drag.setPointerCapture(e.pointerId);slide(e,'start')}
    };
    root.onpointermove=e=>{
      if(picking){
        hover?.removeAttribute('data-hover');hover=e.target.closest(actionable)||e.target;hover.setAttribute('data-hover','');return;
      }
      document.documentElement.style.setProperty('--mx',e.clientX/innerWidth);
      document.documentElement.style.setProperty('--my',e.clientY/innerHeight);
      if(drag)slide(e,'move');
    };
    root.onpointerup=root.onpointercancel=e=>{if(drag)slide(e,'end');drag=null};
  }
  addEventListener('message',e=>{
    if(e.source!==parent||!e.ports[0])return;
    const port=e.ports[0];
    try{run(e.data,port)}catch(err){port.postMessage({type:'error',value:err.message})}
  },{once:true});
})();
