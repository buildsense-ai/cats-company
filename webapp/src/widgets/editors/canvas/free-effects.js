// Runs inside the reader. Third-party code gets actual nodes here, never in the editor.
export function mountEffects(root,parts,draw,safeCSS){
  const calm=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nodes=[...root.querySelectorAll('[data-fx]')];
  const effect=id=>nodes.filter(el=>el.dataset.fx.split(/\s+/).includes(id));
  if(nodes.length>90)throw Error('单页组件过多，请减少重复效果。');
  const supported=['tilt','ink','enter','confetti','gallery'];
  for(const el of nodes){
    if(!(el instanceof HTMLElement)||el.matches('img,br,hr'))throw Error('请把 data-fx 放在普通 HTML 容器或按钮上。');
    for(const name of el.dataset.fx.trim().split(/\s+/)){
      if(!supported.includes(name))throw Error('未接入该组件 '+name.slice(0,36)+'，请用已有组件。');
    }
  }
  const slots=root.querySelectorAll('[data-part]');
  if(slots.length>18)throw Error('本地片段重复太多次。');
  for(const host of slots){
    const part=parts.find(p=>p.id===host.dataset.part);
    if(!part||!host.matches('div,span,section,article'))throw Error('请检查本地片段编号并用 div 放置片段。');
    if(part.kind==='react')continue;
    const shadow=host.attachShadow({mode:'open'});
    const style=document.createElement('style');
    style.textContent=':host{display:block;isolation:isolate;contain:paint}svg{max-width:100%}\n'+safeCSS(part.css);
    shadow.append(style,draw(part.html,[],[]));
  }
  for(const el of effect('gallery')){
    const pages=[...el.children];
    if(pages.length<2||pages.length>24)throw Error('画廊需要 2 至 24 个直接子元素，每张一项。');
    const viewport=document.createElement('div'),track=document.createElement('div');
    const nav=document.createElement('div');
    viewport.style.cssText='display:block;width:100%;min-width:0;overflow:hidden;position:relative';
    track.style.cssText='display:flex;align-items:stretch;user-select:none;-webkit-user-select:none;touch-action:pan-y pinch-zoom;position:relative;gap:0;margin:0;padding:0';
    el.style.display='block';el.style.minWidth='0';el.style.maxWidth='100%';
    for(const p of pages){
      const slide=document.createElement('div');
      slide.style.cssText='display:grid;flex:0 0 100%;min-width:0;place-items:center;padding:4px;box-sizing:border-box';
      slide.append(p);track.append(slide);
    }
    nav.style.cssText='display:flex;align-items:center;justify-content:center;gap:16px;padding:9px 0;font:13px system-ui;letter-spacing:.08em;color:inherit';
    el.replaceChildren(viewport,nav);viewport.append(track);
    const api=window.EmblaCarousel(viewport,{duration:calm?0:23,loop:false,watchDrag:()=>!document.body.hasAttribute('data-pick')});
    const count=document.createElement('span');
    count.setAttribute('aria-live','polite');
    const control=(title,glyph,fn)=>{
      const button=document.createElement('button');
      button.type='button';button.setAttribute('aria-label',title);
      button.textContent=glyph;
      button.style.cssText='position:static;width:36px;height:36px;line-height:1;cursor:pointer;border:1px solid currentColor;border-radius:50%;background:transparent;padding:0;color:inherit;font-size:18px';
      button.addEventListener('click',()=>{if(!document.body.hasAttribute('data-pick'))fn()});
      return button;
    };
    const left=control('上一张','←',()=>api.scrollPrev()),right=control('下一张','→',()=>api.scrollNext());
    nav.append(left,count,right);
    const sync=()=>{
      left.disabled=!api.canScrollPrev();right.disabled=!api.canScrollNext();
      left.style.opacity=left.disabled?'.35':'1';right.style.opacity=right.disabled?'.35':'1';
      count.textContent=(api.selectedScrollSnap()+1)+' / '+pages.length;
    };
    api.on('select',sync);api.on('reInit',sync);sync();
  }
  const outline=new ResizeObserver(entries=>{
    for(const {target:el} of entries){
      const w=Math.min(el.clientWidth,2048),h=Math.min(el.clientHeight,2048);
      if(w<6||h<6)continue;
      const svg=el.querySelector(':scope > svg[data-outline]');
      if(!svg)continue;
      svg.setAttribute('viewBox','0 0 '+w+' '+h);
      svg.replaceChildren(window.rough.svg(svg).rectangle(3,3,w-6,h-6,{roughness:1.35,seed:5,stroke:'currentColor',strokeWidth:1.3}));
    }
  });
  for(const el of effect('ink')){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    if(getComputedStyle(el).position==='static')el.style.position='relative';
    svg.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none;max-width:none';
    svg.setAttribute('data-outline','');svg.setAttribute('aria-hidden','true');
    el.append(svg);outline.observe(el);
  }
  if(calm)return;
  for(const el of effect('tilt'))window.VanillaTilt.init(el,{max:10,scale:1.025,speed:450,gyroscope:false});
  for(const [i,el] of effect('enter').entries()){
    const tilt=el.dataset.fx.split(/\s+/).includes('tilt');
    window.anime({targets:el,opacity:[0,1],...(!tilt&&getComputedStyle(el).transform==='none'?{translateY:[14,0]}:{}),delay:Math.min(i,9)*70,duration:720,easing:'easeOutCubic'});
  }
  let last=-1000;
  for(const el of effect('confetti')){
    el.addEventListener('click',()=>{
      if(document.body.hasAttribute('data-pick')||performance.now()-last<500)return;
      last=performance.now();
      const r=el.getBoundingClientRect();
      const options={disableForReducedMotion:true,particleCount:68,ticks:135,spread:72,origin:{x:(r.x+r.width/2)/innerWidth,y:r.y/innerHeight},colors:['#ed8059','#f6c662','#88c5ac','#7ca8cc','#fdf1ca']};
      // A dialog is in the top layer, above even the highest normal canvas.
      setTimeout(()=>{
        const dialog=document.querySelector('dialog[open]');
        if(!dialog||!HTMLElement.prototype.showPopover){window.confetti(options);return}
        const canvas=document.createElement('canvas');
        canvas.popover='manual';
        canvas.style.cssText='position:fixed;inset:0;width:100vw;height:100dvh;pointer-events:none;border:none;margin:0;padding:0;background:transparent';
        dialog.append(canvas);
        try{
          canvas.showPopover();
          const burst=window.confetti.create(canvas,{resize:true,useWorker:false});
          Promise.resolve(burst({...options,origin:{x:.5,y:.65}})).finally(()=>canvas.remove());
        }catch{canvas.remove();window.confetti(options)}
      },90);
    });
  }
}
