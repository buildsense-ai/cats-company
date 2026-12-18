// Equatorial coordinates (degrees, J2000). Illustrations are stylized, not image data.
export const objects = {
  M42: {parent:'Ori',name:'猎户座大星云',position:[83.82,-5.39],type:'发射星云',
    note:'腰带下方，猎人的佩剑里有一处恒星的诞生地。年轻恒星照亮了周围的气体，让这片云在黑暗中发光。'},
  M45: {parent:'Tau',name:'昴星团',position:[56.85,24.12],type:'疏散星团',
    note:'人们也叫它「七姐妹」。这里的年轻恒星来自同一片气体云。星光被途经的尘埃散射，映出薄薄的蓝色。'},
  M31: {parent:'And',name:'仙女座星系',position:[10.685,41.269],type:'旋涡星系',
    note:'这团微光来自银河系之外。我们从倾斜的方向望向它，明亮的中心和两侧逐渐变淡的星盘像一枚细长的梭子。'}
};

function illustration(id) {
  // Accumulate soft light before quantizing to 8-bit color, so faint wisps
  // don't accumulate the browser's gradient dithering pattern.
  const canvas = document.createElement('canvas');
  const size = 384;
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d');
  const pixels = c.createImageData(size,size);
  let seed = Number(id.slice(1));
  const random = () => (seed = Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
  const noise = Float32Array.from({length:128*128},random);
  const at = (x,y) => noise[(x&127) + (y&127)*128];
  function cloud(x,y) {
    let a = Math.floor(x), b = Math.floor(y);
    const u = x-a, v = y-b;
    return (at(a,b)*(1-u)+at(a+1,b)*u)*(1-v) + (at(a,b+1)*(1-u)+at(a+1,b+1)*u)*v;
  }
  for (let j=0;j<size;j++) for (let i=0;i<size;i++) {
    const x = i*2/size-1, y = j*2/size-1;
    const r = Math.hypot(x,y);
    if (r>=1) continue;
    const n = cloud(x*6,y*6)*.52+cloud(x*15,y*15)*.28+cloud(x*37,y*37)*.14+random()*.06;
    let light, red, green, blue;
    if (id==='M31') {
      const u = .85*x-.525*y, v = (.525*x+.85*y)*3;
      const d = Math.hypot(u,v);
      const arm = Math.cos(2*Math.atan2(v,u)-9*d+1.8*n);
      const nucleus = Math.exp(-10*Math.hypot(u,v*.63));
      light = 1.9*nucleus+Math.exp(-2.4*d)*(.72+.38*arm)*(.45+1.2*n);
      red = 152+135*Math.exp(-4*d);
      green = 193+46*nucleus;
      blue = 245-90*Math.exp(-4*d);
    } else if (id==='M42') {
      const edge = y+.52*Math.abs(x)-x*.18+(n-.5)*.42;
      const core = Math.exp(-r*9);
      light = core+.56*Math.exp(-3.4*Math.abs(edge)-1.5*r)*(.2+2*n);
      red = 192+64*n;
      green = 63+160*core+60*n;
      blue = 147+105*n;
    } else {
      light = Math.exp(-3*r)*n*(.7+cloud(x*24,y*7-x*10));
      red = 95;
      green = 166;
      blue = 255;
    }
    const k = (j*size+i)*4;
    pixels.data[k] = red;
    pixels.data[k+1] = green;
    pixels.data[k+2] = blue;
    pixels.data[k+3] = 255*light*Math.min(1,(1-r)*4);
  }
  c.putImageData(pixels,0,0);
  return canvas;
}

export function deepSky(horizon) {
  const entries = Object.entries(objects).map(([id,obj])=>({id,v:horizon(obj.position)}));
  let pins = [];
  return {
    preview(id) {
      const item = entries.find(entry=>entry.id===id);
      return item.image ??= illustration(id);
    },
    hit(x,y) {
      return pins.find(p=>Math.hypot(x-p.x,y-p.y)<19)?.id;
    },
    reserved() { return pins.flatMap(({x,y})=>[[x,y-38],[x,y-22],[x,y],[x,y+15]]); },
    paint(ctx,project,w,h,f,zoom,fast) {
      pins = [];
      if (zoom<2) return;
      ctx.save();
      for (const item of entries) {
        const point = project(item.v);
        if (!point) continue;
        const [x,y] = point, size = f*(item.id==='M42' ? .042 : .068);
        if (x < -size || x>w+size || y < -size || y>h+size) continue;
        item.image ??= illustration(item.id);
        ctx.globalAlpha = Math.min(.85,(zoom-2)*.24);
        ctx.drawImage(item.image,x-size/2,y-size/2,size,size);
        if (zoom<2.2) continue;
        pins.push({id:item.id,x,y});
        if (fast) continue;
        ctx.globalAlpha = .9;
        ctx.strokeStyle = '#d0eafa95';
        ctx.setLineDash([2,4]);
        ctx.beginPath();
        ctx.arc(x,y,14,0,Math.PI*2);
        ctx.stroke();
        ctx.fillStyle = '#e3f2ff';
        ctx.textAlign = 'center';
        ctx.shadowColor = '#020819';
        ctx.shadowBlur = 4;
        ctx.fillText(item.id,x,y-34);
        ctx.shadowBlur = 0;
      }
      ctx.restore();
    }
  };
}
