import {objects} from './tide-deep-sky';
// Sky guide. Positions and magnitudes come from the same catalogue as the canvas.
const tales = {
  Ori: ['猎户座', '希腊神话中的猎人俄里翁佩剑而立。找一找腰带上并排的三颗星，再往下看，剑鞘中藏着一团正在孕育新星的星云。'],
  CMa: ['大犬座', '在一种希腊传说里，大犬跟随猎人俄里翁追逐野兔。沿着猎户的腰带向东南延伸，会遇见明亮的天狼星。'],
  Tau: ['金牛座', '相传宙斯化作一头温顺的白牛，载着欧罗巴渡海来到克里特岛。橙红的毕宿五就像公牛的一只眼睛。'],
  Gem: ['双子座', '希腊神话里的波吕丢刻斯愿与兄弟卡斯托耳分享永生。夜空里，北河二和北河三并肩而立，标出了两人的头部。'],
  Cas: ['仙后座', '王后卡西俄佩娅夸耀美貌，惹怒了海中仙女。她的王座在北天转动，有时像 W，有时又倒转成 M。'],
  Cep: ['仙王座', '海怪袭来，国王刻甫斯面临献出女儿的抉择。如今他的星座仍守在仙后身旁，轮廓像一座尖顶小屋。'],
  And: ['仙女座', '为了平息海怪带来的灾难，公主安德洛墨达被锁在海边的岩石上。直到一位从空中经过的英雄看见了她。'],
  Per: ['英仙座', '珀耳修斯带着美杜莎的头颅归来，途中救下了仙女座的公主。传说中怪物的眼睛，对应着时明时暗的大陵五。'],
  Cet: ['鲸鱼座', '古希腊故事里的刻托斯是威胁公主的海怪。它在星图上横跨一大片天空，与英仙座遥遥相望。'],
};
const names = new Map([[68.98,'毕宿五'],[78.63,'参宿七'],[79.17,'五车二'],[88.79,'参宿四'],
  [101.29,'天狼星'],[113.65,'北河二'],[114.83,'南河三'],[116.33,'北河三'],[152.09,'轩辕十四'],
  [85.19,'参宿一'],[84.05,'参宿二'],[83,'参宿三'],[81.28,'参宿五']]);

// Plot the atlas on the tangent plane at the same bearing as the main camera.
function chart({lines,az,alt}) {
  const a = az*Math.PI/180, e = alt*Math.PI/180;
  const nodes = new Map();
  const paths = lines.map(line=>line.map(([x,y,z])=>{
    const u = x*Math.cos(a)-y*Math.sin(a);
    const v = (x*Math.sin(a)+y*Math.cos(a))*Math.sin(e)-z*Math.cos(e);
    const key = [u,v].join(',');
    if (!nodes.has(key)) nodes.set(key,{u,v,weight:0});
    const node = nodes.get(key);
    node.weight++;
    return node;
  }));
  const dots = [...nodes.values()];
  const scale = 46/Math.max(.001,...dots.map(p=>Math.hypot(p.u,p.v)));
  const pos = p => [60+p.u*scale,60+p.v*scale];
  const strokes = paths.map(line=>'<polyline pathLength="1" points="'+line.map(pos).join(' ')+'"/>').join('');
  const stars = dots.map((p,i)=>{
    const [x,y] = pos(p);
    const r = p.weight>1 || !i ? 2 : 1.3;
    return `<g transform="translate(${x} ${y})" style="--delay:${Math.min(i*32,480)}ms">
      <circle r="${r*2.6}" opacity=".12"/><circle r="${r}"/></g>`;
  }).join('');
  return `<svg viewBox="0 0 120 120" aria-hidden="true">
    <g fill="none" stroke="#ffdfa3" stroke-width=".95">${strokes}</g>
    <g fill="#ffedca">${stars}</g></svg>`;
}

function direction(az) {
  return ['北','东北','东','东南','南','西南','西','西北'][Math.round(az/45)%8];
}

function note(target, targets) {
  const r = Math.PI/180;
  const neighbors = [...targets.values()].filter(other=>other.lines && other !== target);
  function distance(other) {
    const cosine = Math.sin(target.alt*r)*Math.sin(other.alt*r) +
      Math.cos(target.alt*r)*Math.cos(other.alt*r)*Math.cos((target.az-other.az)*r);
    return Math.acos(Math.max(-1,Math.min(1,cosine)))/r;
  }
  neighbors.sort((a,b)=>distance(a)-distance(b));
  const near = neighbors[0];
  const height = target.alt>70 ? '靠近天顶' : target.alt<20 ? '贴近地平线' : '位于半空';
  const below = target.lines.flat().some(v=>v[2]<0);
  return '朝'+direction(target.az)+'看，'+target.name+height+'。'+
    (near ? '以'+near.name+'为参照，两个星座的可见部分中心相距约 '+Math.round(distance(near))+'°。' : '')+
    (below ? '部分星点在地平线下。' : '');
}

function skyIndex(panel, targets, ids, deep, visit) {
  const trigger = panel.querySelector('.sky-index-open');
  const dialog = document.createElement('dialog');
  dialog.className = 'sky-index';
  dialog.setAttribute('aria-label','寻星目录');
  dialog.innerHTML = `<div class="index-body">
    <header><h3>寻星</h3><span>北纬 31° · 模拟星空</span><button aria-label="关闭目录">×</button></header>
    <label><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="6"/><path d="M13 13l5 5"/></svg>
      <input aria-label="搜索星座或深空天体" placeholder="试试「猎户座」或「M42」" autocomplete="off" maxlength="40">
      <button aria-label="清空搜索" hidden>×</button></label>
    <div class="index-tabs"><button>全部</button><button>星座传说</button><button>深空</button><button>最近</button></div>
    <div class="index-grid"></div><p role="status" hidden></p>
  </div>`;
  panel.append(dialog);
  const input = dialog.querySelector('input'), clear = dialog.querySelector('label button');
  const grid = dialog.querySelector('.index-grid'), status = dialog.querySelector('p');
  const tabs = [...dialog.querySelectorAll('.index-tabs button')];
  let recent = [], group = 0;
  const thumbnails = new Map();
  function tile(id) {
    if (thumbnails.has(id)) return thumbnails.get(id);
    const target = targets.get(id);
    const button = document.createElement('button');
    button.dataset.target = id;
    button.innerHTML = '<span class="index-art" aria-hidden="true"></span><span><strong></strong><small></small></span>';
    const art = button.firstChild;
    if (objects[id]) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      canvas.getContext('2d').drawImage(deep.preview(id),0,0,128,128);
      art.append(canvas);
    } else art.innerHTML = chart(target);
    button.querySelector('strong').textContent = target.name;
    button.querySelector('small').textContent = id+' · '+direction(target.az)+' '+Math.round(target.alt)+'° 仰角';
    button.onclick = () => { dialog.close(); visit(id); };
    thumbnails.set(id,button);
    return button;
  }
  function render() {
    const q = input.value.toLowerCase().replace(/\s/g,'');
    const results = (group===3 ? recent : ids).filter(id=>{
      if ((group===1 && !tales[id]) || (group===2 && !objects[id])) return false;
      return (targets.get(id).name+id+(objects[id]?.type || '')).toLowerCase().includes(q);
    });
    tabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(group===i)));
    clear.hidden = !input.value;
    status.hidden = !!results.length;
    status.textContent = !q && group===3 ? '选中星座后，可以在这里回看。' : '这里没有匹配的目标，试试其他名称或分类。';
    grid.replaceChildren(...results.map(id=>{
      const button = tile(id);
      button.setAttribute('aria-current',String(id===trigger.value));
      return button;
    }));
    grid.scrollTop = 0;
  }
  trigger.onclick = () => {
    input.value = '';
    group = 0;
    render();
    dialog.showModal();
    trigger.setAttribute('aria-expanded','true');
    if (matchMedia('(pointer:fine)').matches) input.focus();
  };
  dialog.querySelector('header button').onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target===dialog) dialog.close(); };
  dialog.onclose = () => trigger.setAttribute('aria-expanded',String(dialog.open));
  tabs.forEach((tab,i)=>{tab.onclick = ()=>{ group=i; render(); };});
  clear.onclick = () => { input.value=''; render(); input.focus(); };
  input.oninput = render;
  input.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key==='Enter') { e.preventDefault(); grid.firstChild?.click(); }
    if (e.key==='ArrowDown') { e.preventDefault(); grid.firstChild?.focus(); }
  };
  grid.onkeydown = event => {
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const delta = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[event.key];
    if (!delta) return;
    event.preventDefault();
    const i = [...grid.children].indexOf(event.target)+delta;
    if (i<0) input.focus(); else grid.children[i]?.focus();
  };
  return id => {
    if (dialog.open) dialog.close();
    trigger.value = id;
    trigger.querySelector('span').textContent = targets.get(id)?.name || '寻星';
    if (id) recent = [id,...recent.filter(key=>key!==id)].slice(0,12);
  };
}

export function skyGuide(root, figures, catalogue, horizon, focus, select, deep, reframe) {
  const panel = document.createElement('div');
  panel.className = 'sky-guide';
  panel.innerHTML = `<div class="sky-tools"><button class="sky-index-open" aria-haspopup="dialog" aria-expanded="false" aria-label="打开寻星目录">✧ <span>寻星</span><svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" fill="none"><path d="M3 10l5-5 5 5"/></svg></button>
    <button aria-label="缩小">−</button><output></output><button aria-label="放大">+</button></div>
    <aside hidden aria-label="寻星笔记">
      <div class="note-bar">
        <span class="note-kicker">✧　寻星笔记</span>
        <button aria-label="上一个目标" class="note-prev">‹</button>
        <button aria-label="下一个目标" class="note-next">›</button>
        <button aria-label="收起笔记" class="note-fold" aria-expanded="true">
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 7l6 6 6-6"/></svg>
        </button>
        <button aria-label="关闭星座卡" class="note-close">×</button>
      </div>
      <div class="note-wrap"><div>
        <div class="note-page">
          <div class="note-head">
            <div><small></small><h3 aria-live="polite"></h3><div class="note-coords"></div></div>
            <div class="note-chart" aria-hidden="true"></div>
          </div>
          <p></p>
        </div>
        <div class="note-actions">
          <button class="note-focus"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="10" cy="10" r="6"/><path d="M10 1v5m0 8v5M1 10h5m8 0h5"/></svg><span></span></button>
          <button class="deep-link" hidden></button>
        </div>
      </div></div>
    </aside>`;
  root.append(panel);
  const menu = panel.querySelector('.sky-index-open'), card = panel.querySelector('aside');
  const [,minus,plus] = panel.querySelectorAll('.sky-tools button');
  const find = selector => card.querySelector(selector);
  const close = find('.note-close'), explore = find('.deep-link'), center = find('.note-focus');
  const fold = find('.note-fold'), wrap = find('.note-wrap'), page = find('.note-page');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let exit, flip, step = 1;
  function collapse(value) {
    card.classList.toggle('folded',value);
    fold.setAttribute('aria-expanded',String(!value));
    fold.setAttribute('aria-label',value ? '展开笔记' : '收起笔记');
    wrap.inert = value;
    reframe(!value);
    find('.note-kicker').textContent = '✧　'+(value ? targets.get(menu.value)?.name : '寻星笔记');
  }
  fold.onclick = () => collapse(!card.classList.contains('folded'));
  function turn(delta) {
    step = delta;
    visit(ids[(ids.indexOf(menu.value)+delta+ids.length)%ids.length]);
  }
  find('.note-prev').onclick = ()=>turn(-1);
  find('.note-next').onclick = ()=>turn(1);
  const targets = new Map();
  for (const [id, name, lines] of figures) {
    const visible = lines.flat().filter(v => v[2] > 0);
    if (visible.length < 2) continue;
    const [x,y,z] = [0,1,2].map(i => visible.reduce((n,v) => n+v[i],0));
    const az = (Math.atan2(x,y)*180/Math.PI+360)%360;
    const alt = Math.atan2(z,Math.hypot(x,y))*180/Math.PI;
    targets.set(id,{az,alt,lines,name:tales[id]?.[0] || name});
  }
  for (const [id,obj] of Object.entries(objects)) {
    const [x,y,z] = horizon(obj.position);
    if (z<=0) continue;
    targets.set(id,{name:obj.name,az:(Math.atan2(x,y)*180/Math.PI+360)%360,
      alt:Math.asin(z)*180/Math.PI});
  }
  const ids = [...new Set([...Object.keys(tales),...Object.keys(objects),...targets.keys()])].filter(id=>targets.has(id));
  function visit(id) {
    select(id);
    center.click();
  }
  const updateIndex = skyIndex(panel,targets,ids,deep,visit);
  close.onclick = () => select('');
  center.onclick = () => focus(targets.get(menu.value),objects[menu.value] ? 12 : 2.6);
  explore.onclick = () => { select(explore.dataset.id); center.click(); };
  const labels = catalogue.filter(([ra,,m]) => m<3 && names.has(+ra.toFixed(2))).map(star =>
    [horizon(star), names.get(+star[0].toFixed(2)),star[2]]);
  return {
    panel, minus, plus,
    show(id) {
      const target = targets.get(id);
      updateIndex(target ? id : '');
      exit?.cancel();
      flip?.cancel();
      if (!target) {
        reframe(false);
        if (card.contains(document.activeElement)) menu.focus({preventScroll:true});
        if (motion.matches || card.hidden || !card.animate) card.hidden = true;
        else {
          card.inert = true;
          exit = card.animate([{opacity:1},{opacity:0,transform:'translateY(8px)'}],{duration:160,easing:'ease-in'});
          exit.onfinish = () => { card.hidden = true; };
        }
        return;
      }
      const opening = card.hidden;
      card.hidden = false;
      card.inert = false;
      card.scrollTop = 0;
      collapse(false);
      if (!motion.matches && page.animate) {
        const from = opening ? 'translateY(12px) scale(.98)' : 'translateX('+step*12+'px)';
        flip = (opening ? card : page).animate([{opacity:0,transform:from},{opacity:1,transform:'none'}],
          {duration:opening?320:250,easing:'cubic-bezier(.2,.8,.3,1)'});
      }
      step = 1;
      const obj = objects[id];
      const link = obj?.parent || Object.keys(objects).find(k=>objects[k].parent===id);
      explore.hidden = !targets.has(link);
      explore.dataset.id = link || '';
      explore.textContent = explore.hidden ? '' : (obj ? '返回' : '探索') + targets.get(link).name + ' ↗';
      find('.note-focus span').textContent = obj ? '定位' : '聚焦';
      find('h3').textContent = target.name;
      find('small').textContent = id + '　·　' + (obj ? obj.type+'示意' : tales[id] ? '希腊传说' : '星座');
      find('.note-coords').textContent = direction(target.az)+' '+Math.round(target.az)%360+'°　仰角 '+Math.round(target.alt)+'°';
      find('p').textContent = obj?.note || tales[id]?.[1] || note(target,targets);
      const art = find('.note-chart');
      if (obj) art.replaceChildren(deep.preview(id));
      else art.innerHTML = chart(target);
    },
    annotate(ctx, zoom, project, used, w, h) {
      const value = zoom.toFixed(1)+'×';
      const out = panel.querySelector('output');
      if (out.textContent !== value) out.textContent = value;
      if (minus.disabled !== (zoom <= .8)) minus.disabled = zoom <= .8;
      if (plus.disabled !== (zoom >= 14)) plus.disabled = zoom >= 14;
      if (zoom <= 1.45) return;
      ctx.save();
      ctx.textAlign = 'left';
      ctx.fillStyle = '#f3dfb9';
      ctx.globalAlpha = Math.min(1,(zoom-1.45)*1.7);
      for (const [v, name] of labels) {
        const point = project(v);
        if (!point) continue;
        const [x,y] = point;
        if (x<0 || y<22 || x>w-80 || y>h-24 || used.some(([a,b]) => Math.abs(a-x-30)<70 && Math.abs(b-y)<30)) continue;
        used.push([x+30,y]);
        ctx.fillText(name,x+11,y-4);
      }
      ctx.restore();
    }
  };
}
