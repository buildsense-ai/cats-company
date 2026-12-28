import {deepSky} from './tide-deep-sky';
import { skyGuide } from './tide-sky-guide';
import './tide-atmosphere.css';
export function mountSky(app, host, box, scene, {
  paused,
  amount,
  speed,
  interact,
  egg,
  atlasData,
  onLetter
}) {
  const {
    catalogue = [],
    atlas = [],
    deg = Math.PI / 180
  } = atlasData || {};
  const shell = app.closest('.v3-app');
  function setObserving(active) {
    app.classList.toggle('observing', active);
    shell?.toggleAttribute('data-tide-observing', active);
  }
  const $ = q => q === '.composer' ? box : host.querySelector(q);
  const reduce = paused ? {
    matches: true,
    addEventListener() {},
    removeEventListener() {}
  } : matchMedia('(prefers-reduced-motion: reduce)');
  const drifts = new Float32Array(140);
  let updateTone = () => {}, refreshFX = () => {},
    stopWeather = () => {};
  function atmosphere() {
    return scene === 9 ? '' : '<div class="land" aria-hidden="true"><canvas id="wash"></canvas><canvas id="drops"></canvas></div>';
  }
  const growth = [0, 1, 0, 0, 1, 0],
    species = ['雏菊', '铃兰', '苜蓿', '虞美人', '薰衣草', '洋甘菊'];
  function sprig(i) {
    let stage = growth[i],
      h = [23, 33, 20, 24, 31, 19][i] + stage * 6,
      delta = [-5, 9, 2, -6, 3, 6][i],
      x = 26 + delta,
      y = 65 - h;
    let a = ['#779b5f', '#5c8973', '#829e57', '#658874', '#688478', '#a7af55'][i],
      b = ['#b4c77a', '#8db294', '#a7bc60', '#94b48c', '#acbd9a', '#ccca75'][i];
    let stem = (d, clr = a, w = 1.6) => '<path fill="none" stroke="' + clr + '" stroke-width="' + w + '" stroke-linecap="round" d="' + d + '"/>';
    let dot = (x, y, r, color) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + color + '"/>';
    let leaf = (x, y, angle, len, width, clr) => '<g transform="translate(' + x + ' ' + y + ') rotate(' + angle + ') scale(' + width + ' ' + len + ')"><path d="M0 0Q-1.13 -.38 0 -1Q1.06 -.54 0 0" fill="' + clr + '"/>' + stem('M0 0Q-.1 -.4 0 -.86', '#ffffff70', .06) + '</g>';
    let s = stem('M26 66 Q' + (24 - delta * .45) + ' ' + (y + 9) + ' ' + x + ' ' + y);
    for (let k = 0; k < 3 + stage; k++) {
      let t = (k + 1) / (4 + stage),
        dir = k % 2 ? -1 : 1;
      let cx = 26 - 2 * (2 + delta * .45) * t * (1 - t) + delta * t * t,
        cy = 65 * (1 - t) ** 2 + 2 * (y + 9) * t * (1 - t) + y * t * t;
      s += leaf(cx, cy, dir * (48 + 13 * Math.sin(i + k)), (i === 1 ? 24 : 16) - k * 1.5, i === 4 ? 4 : 8 - k * .72, dir < 0 ? a : b);
    }
    if (stage === 0) s += leaf(x, y + 3, delta * 3, 10, 6, b);else if (i === 1) {
      s += stem('M' + x + ' ' + y + 'q6 -6 11 1');
      for (let k = 0; k < stage + 1; k++) s += '<path fill="#fffdf1" stroke="#acbfa0" stroke-width=".8" transform="translate(' + (x + 10 - 7 * k) + ' ' + (y + k * 5) + ')" d="M-4 6Q-2-4 2 0L5 5Q2 4 1 7L-1 5Z"/>';
    } else if (i === 4) {
      for (let k = 0; k < 3 + stage * 2; k++) s += dot(x + (k % 2 ? 2 : -1), y + 9 - k * 3, 3.1, k % 2 ? '#8c80af' : '#b5a8d4');
    } else if (stage === 1) s += dot(x, y, 4, i === 3 ? '#df765b' : '#f2bd4e');else {
      let n = [10, 0, 4, 5, 0, 12][i];
      for (let j = 0; j < n; j++) s += '<ellipse transform="translate(' + x + ' ' + y + ') rotate(' + 360 * j / n + ')" cy="-6" rx="' + (n < 6 ? 5.5 : 2.7) + '" ry="5.8" fill="' + (i === 3 ? '#ee8768' : i === 2 ? '#90b35c' : i === 5 ? '#ffe294' : '#fffefa') + '" stroke="#88744530" stroke-width=".6"/>';
      s += dot(x, y, 3.9, i === 3 ? '#844a33' : '#eeac39');
    }
    return '<svg width="52" height="66" viewBox="0 0 52 66" aria-hidden="true">' + s + '</svg>';
  }
  function planting(box) {
    let holder = document.createElement('div');
    holder.className = 'nursery';
    box.append(holder);
    growth.forEach((stage, i) => {
      let el = document.createElement('button');
      el.type = 'button';
      el.className = 'sprig';
      el.style.left = [6, 13, 20, 77, 85, 93][i] + '%';
      el.style.setProperty('--delay', -i * .72 + 's');
      const update = () => {
        el.innerHTML = sprig(i);
        el.title = species[i] + ' · ' + ['点击长大', '点击开花', '点击重新发芽'][growth[i]];
        el.setAttribute('aria-label', el.title);
      };
      el.onclick = () => {
        growth[i] = (growth[i] + 1) % 3;
        update();
        if (!reduce.matches) {
          el.firstChild.animate([{
            transform: 'scale(.76) rotate(-7deg)'
          }, {
            transform: 'scale(1.13) rotate(4deg)'
          }, {
            transform: 'scale(1)'
          }], {
            duration: 540
          });
          for (let j = 0; j < 6; j++) {
            let mote = document.createElement('i');
            el.append(mote);
            mote.animate([{
              opacity: 1,
              transform: 'translate(0,0)'
            }, {
              opacity: 0,
              transform: 'translate(' + (j * 10 - 23) + 'px,' + (-16 - Math.random() * 28) + 'px)'
            }], {
              duration: 680
            }).onfinish = () => mote.remove();
          }
        }
      };
      update();
      holder.append(el);
    });
  }
  function detail(box) {
    box.querySelectorAll('.nursery,.inside,.mistpane,.rainglass').forEach(el => el.remove());
    if (interact === false) return;
    if (scene === 0) planting(box);
    if (scene === 1) {
      let div = document.createElement('div');
      div.className = 'inside';
      box.prepend(div);
      for (let i = 0; i < 4; i++) {
        let el = document.createElement('canvas');
        el.width = 420;
        el.height = 190;
        el.getContext('2d').drawImage(cloudSprite(3), 0, 0, 420, 190);
        el.style.cssText = 'top:' + [-8, 29, 46, 6][i] + 'px;animation-duration:' + (37 + i * 8) + 's;animation-delay:-' + [7, 23, 43, 37][i] + 's;width:' + [128, 180, 118, 155][i] + 'px';
        div.append(el);
      }
    }
    if (scene === 3) {
      let f = document.createElement('div');
      f.className = 'mistpane';
      box.append(f);
    }
    if (scene === 4 || scene === 5) {
      let pane = document.createElement('div');
      pane.className = 'rainglass';
      box.prepend(pane);
      let seed = 517;
      const rnd = () => (seed = Math.imul(seed, 16807) >>> 0) / 4294967296;
      for (let j = 0; j < (scene === 5 ? 52 : 29); j++) {
        let d = document.createElement('i'),
          s = 2 + rnd() ** 2 * (scene === 5 ? 9 : 6);
        d.style.cssText = 'left:' + rnd() * 98 + '%;top:' + (1 + rnd() ** 3 * 9) + 'px;width:' + s + 'px;height:' + s * .86 + 'px;animation-delay:-' + rnd() * 7 + 's';
        pane.append(d);
      }
    }
  }
  function sparkle(c, w, h, t) {
    c.save();
    for (let i = 0; i < 55; i++) {
      let phase = (t * .7 + i * 3.727) % 6.283,
        a = Math.pow(.5 + .5 * Math.sin(phase), 5),
        rad = 1 + a * (2 + i % 5);
      c.globalAlpha = .18 + .78 * a;
      c.fillStyle = i % 3 ? '#e5f6ff' : '#ffedc7';
      c.shadowBlur = 5;
      c.shadowColor = '#c9eaff';
      c.save();
      c.translate((i * .618 + .08) % 1 * w, (i * i * .419 + .037) % 1 * h);
      c.beginPath();
      c.moveTo(0, -rad);
      for (let k = 0; k < 4; k++) {
        c.quadraticCurveTo(0, 0, rad, 0);
        c.rotate(Math.PI / 2);
      }
      c.fill();
      c.restore();
    }
    c.restore();
  }
  function rainGlass(r, b, t) {
    if (!interact || scene !== 5) return;
    for (let i = 0; i < 4; i++) {
      let u = (t * .27 + i * .417) % 1,
        x = [13, 24, b - 24, b - 13][i];
      if (b < 460 && i % 3) continue;
      let len = 11 + Math.min(1, Math.max(0, (u - .44) * 2.4)) ** 2 * 65;
      r.save();
      r.translate(x, 50);
      r.globalAlpha = Math.min(1, (1 - u) * 7);
      let rad = 2 + Math.min(1, u * 3) * 3;
      if (u < .44) {
        for (let side of [-1, 1]) {
          r.beginPath();
          r.ellipse(side * (1 - u / .44) * 9, 4, 2, 2.4, 0, 0, 7);
          r.fillStyle = '#9ab8ca99';
          r.fill();
          r.strokeStyle = '#ffffffa8';
          r.stroke();
        }
      }
      r.fillStyle = '#9bbacd66';
      r.beginPath();
      r.moveTo(-1, 0);
      r.quadraticCurveTo(-1, len, -rad, len);
      r.bezierCurveTo(-rad, len + 10, rad, len + 10, rad, len);
      r.quadraticCurveTo(1, len, 1, 0);
      r.fill();
      r.strokeStyle = '#ffffffcb';
      r.lineWidth = 1.2;
      r.beginPath();
      r.moveTo(-.7, 1);
      r.lineTo(-1, len);
      r.lineTo(-2, len + 2);
      r.stroke();
      r.restore();
    }
  }
  function paint(c, w, h) {
    const colors = [['#9acbdc', '#e6f3f4', '#fff6e4'], ['#9dc5dd', '#e0eff5', '#fffaf2'], ['#8f9eae', '#bccbd5', '#e8e8e4'], ['#b9c4c8', '#e5e6e3', '#e5e7e9'], ['#9bbdce', '#e8f3fa', '#eef1f3'], ['#728eab', '#c8e1ef', '#e1e7ef'], ['#92bade', '#c4ddee', '#edf7fd'], ['#c5c6df', '#f4d3ce', '#fff0d6'], ['#0b142c', '#1b2c4d', '#364966']][scene];
    const g = c.createLinearGradient(0, 0, 0, h);
    colors.forEach((a, i) => g.addColorStop(i / 2, a));
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    function glow(x, y, r, color) {
      let f = c.createRadialGradient(x, y, 0, x, y, r);
      f.addColorStop(0, color);
      f.addColorStop(1, color.slice(0, 7) + '00');
      c.fillStyle = f;
      c.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    let rand = 452;
    const rnd = () => (rand = Math.imul(rand, 16807) >>> 0) / 4294967296;
    if (scene === 8) {
      return;
    }
    if ([0, 1, 7].includes(scene)) {
      let sunset = scene === 7,
        x = w * (sunset ? .21 : .79),
        y = h * (sunset ? .245 : .21),
        r = Math.min(w * .042, h * .032);
      c.save();
      c.globalAlpha = scene === 1 ? .3 : .84;
      glow(x, y, r * 10, sunset ? '#ffbe9266' : '#ffecb7ae');
      for (let i = 0; i < 4; i++) {
        c.save();
        c.translate(x, y);
        c.rotate(sunset ? -.8 : .8);
        let f = c.createLinearGradient(-100, 0, 100, 0);
        f.addColorStop(0, '#fff0');
        f.addColorStop(.5, '#ffffff63');
        f.addColorStop(1, '#fff0');
        c.translate((i - 1.5) * 123, 0);
        c.fillStyle = f;
        c.fillRect(-100, -h, 200, h * 2);
        c.restore();
      }
      glow(x, y, r * 3.7, '#fffdec');
      c.fillStyle = '#fffff4';
      c.shadowBlur = 19;
      c.shadowColor = '#fffbd6';
      c.beginPath();
      c.arc(x, y, r, 0, 7);
      c.fill();
      c.restore();
    }
    if (scene === 0) {
      for (let [x, y, d] of [[-.05, .12, .43], [.61, .26, .48], [.19, .62, .42], [.78, .69, .36]]) {
        c.save();
        c.globalAlpha = .72;
        c.drawImage(cloudSprite(1), w * x, h * y, w * d, w * d * .22);
        c.restore();
      }
    }
    glow(w * .5, h * .44, Math.max(w * .35, h * .38), '#fffdf7bd');
  }
  const spriteCache = {};
  function cloudSprite(n) {
    if (spriteCache[n]) return spriteCache[n];
    const tile = document.createElement('canvas');
    tile.width = 560;
    tile.height = 240;
    const k = tile.getContext('2d'),
      dark = n === 2;
    let g = k.createLinearGradient(0, 30, 0, 196);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(.55, dark ? '#c4ced8' : '#f9fcff');
    g.addColorStop(1, dark ? '#79899e' : '#dce6ee');
    k.fillStyle = g;
    k.filter = 'blur(' + (n === 3 ? 5 : 14) + 'px)';
    for (let [x, y, r, s] of [[275, 154, 230, 42], [139, 130, 74, 44], [218, 113, 74, 65], [302, 108, 94, 79], [391, 132, 73, 52], [455, 148, 43, 27]]) {
      k.beginPath();
      k.ellipse(x, y, r, s, 0, 0, 7);
      k.fill();
    }
    return spriteCache[n] = tile;
  }
  function drawScene(c, r, w, h, b, t) {
    const cloudy = scene === 1 || scene === 2;
    if (cloudy) {
      let thick = scene === 2;
      for (let i = 0; i < (thick ? 13 : 7); i++) {
        let width = Math.min(w * (thick ? .86 : .57), thick ? 785 : 545) * (.65 + .17 * (i % 4)),
          x = ((.13 + i * .387) * (w + width) + t * (5 + i % 4 * 2)) % (w + width) - width;
        let y = (i * 37 + 11) % 89 / 100 * h - width * .22;
        c.save();
        c.globalAlpha = thick ? .74 : .81;
        c.drawImage(cloudSprite(thick ? 2 : 1), x, y, width, width * .43);
        c.restore();
      }
    }
    if (scene === 3) {
      for (let i = 0; i < 7; i++) {
        let x = (i * .24 * w + t * 7) % (w * 1.8) - w * .45;
        c.globalAlpha = .39;
        c.drawImage(cloudSprite(1), x, h * (.12 + i * .118), w * .65, 145);
      }
      c.globalAlpha = 1;
    }
  }
  let az = 165,
    alt = 42,
    zoom = 1,
    selected = '',
    fullSky = false,
    linesOn = true;
  function horizon([ra, dec]) {
    const h = (90 - ra) * deg,
      l = 31 * deg,
      d = dec * deg,
      k = Math.cos(d);
    return [-k * Math.sin(h), Math.sin(d) * Math.cos(l) - k * Math.cos(h) * Math.sin(l), Math.sin(d) * Math.sin(l) + k * Math.cos(h) * Math.cos(l)];
  }
  const points = catalogue.map(s => [...horizon(s), s[2], s[3]]).filter(v => v[2] > 0);
  const simplified = {寶:'宝',鷹:'鹰',壇:'坛',獵:'猎',馬:'马',鯨:'鲸',圓:'圆',規:'规',鴿:'鸽',髮:'发',烏:'乌',鴉:'鸦',鵝:'鹅',劍:'剑',魚:'鱼',龍:'龙',爐:'炉',雙:'双',鶴:'鹤',時:'时',鐘:'钟',長:'长',蠍:'蝎',獅:'狮',貓:'猫',顯:'显',鏡:'镜',蒼:'苍',蠅:'蝇',極:'极',戶:'户',飛:'飞',鳳:'凤',繪:'绘',羅:'罗',盤:'盘',網:'网',儀:'仪',遠:'远',鵑:'鹃',處:'处'};
  const figures = atlas.map(([id,n,ls]) => [id, [...n].map(c=>simplified[c] || c).join(''), ls.map(l=>l.map(horizon))]);
  function starsUI() {
    return '<div class="celestial"><canvas class="sphere" tabindex="0" aria-label="星空，拖动或用方向键转向，滚轮缩放"></canvas><div class="observatory"><small>北纬 31°　·　模拟星空</small><button id="bearing" title="重置方向与仰角"></button></div><div class="skypanel"><button id="paths">星座线</button><button id="expandSky">观星</button></div><div class="skyhint">拖动转向　·　点选星座　·　滚轮或双指缩放</div></div>';
  }
  let baseView = null;
  const paintSets = [['#ffce79', '#fa9251', '#ffefd0'], ['#95f1de', '#56c1d4', '#ddfff3'], ['#ffbdba', '#e88684', '#ffe7d6']];
  const boatVars = n => paintSets[n].map((v, i) => '--lamp' + i + ':' + v).join(';');
  function skiff() {
    return '<span class="waterline"><span class="wake"></span><span class="floating"><svg aria-hidden="true" viewBox="0 0 140 100"><path fill="#081521" stroke="#678795" stroke-width="1" d="M12 77 Q62 85 129 74 L115 88 Q71 96 27 89Z"/><path fill="#263744" d="M18 79 Q68 85 122 76 L114 80 L32 85Z"/><path fill="#122433" stroke="#7598a2" d="M36 79 L42 69 H58 L66 81Z"/><path stroke="#bfd2d5" fill="none" stroke-width="1.25" d="M74 80V5 M74 12L19 76 M74 17L120 74"/><path d="M71 15Q38 44 31 67 Q58 66 71 72Z" fill="var(--lamp2)" opacity=".9"/><path d="M71 16Q52 52 55 68L71 72Z" fill="var(--lamp0)" opacity=".55"/><path d="M78 21Q102 43 112 66Q92 64 78 72Z" fill="#a1c2d1"/><path d="M78 21Q92 50 89 67L78 72Z" fill="#f4f1da" opacity=".65"/><path fill="var(--lamp1)" d="M74 5q-9 -4 -21 1l9 3 -7 4 19 -1Z"/><path d="M41 73H56 M78 78H87" stroke="var(--lamp0)" stroke-width="5" stroke-dasharray="6 2"/><circle cx="73" cy="8" r="1.8" fill="#fffbd3"/><path stroke="#b0c3bf" stroke-width=".8" opacity=".6" d="M7 91H111 M31 94H135"/></svg><span class="lantern"></span></span><span class="glints">' + Array.from({
      length: 16
    }, (_, i) => '<i style="--n:' + i + ';left:' + (32 + 8 * Math.sin(i * 3.5)) + '%;width:' + (31 + 15 * Math.cos(i * 5)) + '%;opacity:' + (.92 - i * .05) + '"></i>').join('') + '</span></span>';
  }
  function telescope() {
    const el = $('.sphere'),
      root = $('.celestial'),
      bearing = $('#bearing'),
      toggle = $('#expandSky'),
      paths = $('#paths');
    function layer(cls) {
      let n = document.createElement('canvas');
      n.className = cls;
      el.before(n);
      return n.getContext('2d');
    }
    const sail = document.createElement('button');
    sail.className = 'sail';
    sail.innerHTML = skiff();
    sail.style.cssText = boatVars(0);
    sail.title = '海上来信';
    sail.setAttribute('aria-label', '打开帆船上的海上来信');
    root.append(sail);
    sail.hidden = true;
    sail.onclick = () => {
      vx = vy = 0;
      reset = null;
      onLetter();
    };
    const sky = layer('firmament'),
      map = layer('skylines'),
      fx = el.getContext('2d');
    const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'],
      tracks = new Map(),
      touches = new Map();
    let w = 0,
      h = 0,
      d = 1,
      f = 1,
      anim = 0,
      sleep = 0,
      dirty = true,
      last = 0,
      prev = 0,
      drag = null,
      pinch = 0,
      vx = 0,
      vy = 0,
      hover = '',
      pulse = null,
      stars = [],
      shapes = [],
      project,
      reset = null;
    const clamp = (v, a, b) => Math.max(a, Math.min(v, b)),
      smooth = n => n * n * (3 - 2 * n);
    let fast = false, refine;
    function movingView() {
      if (!fullSky) return;
      if (!fast) { fast = true; adjustResolution(); }
      clearTimeout(refine);
      refine = setTimeout(() => { fast = false; adjustResolution(); invalidate(); }, 150);
    }
    function choose(id) {
      selected = id;
      hover = '';
      guide.show(fullSky ? id : '');
      highlight();
    }
    function fly({az:to,alt:elevation}, scale=2.6) {
      vx = vy = 0;
      reset = {az,alt,z:zoom,dx:(to-az+540)%360-180,elevation,scale,t:performance.now()};
      queue();
    }
    const deep = deepSky(horizon);
    // Keep the focal point in the unobstructed sky above the mobile note.
    let noteOpen = false, centerY = 0, framing = null;
    function reframe(open) {
      noteOpen = open;
      const portraitNote = open && w <= 840 && (h > 540 || w < 560);
      const to = portraitNote ? Math.max(h*.24, (h-326)/2) : h*.48;
      if (to === framing?.to) return;
      if (!fullSky || reduce.matches || Math.abs(centerY-to)<1) {
        framing = null;
        centerY = to;
      } else framing = {from:centerY,to,t:performance.now()};
      invalidate();
    }
    const guide = skyGuide(root, figures, catalogue, horizon, fly, choose, deep, reframe);
    function scaleBy(factor, x=w*.5, y=centerY) {
      reset = null;
      vx = vy = 0;
      const next = clamp(zoom*factor,.8,fullSky ? 14 : 3.8);
      if (fullSky) {
        const delta = a => (Math.atan(a/f)-Math.atan(a*zoom/(f*next)))/deg;
        az += delta(x-w*.5)/Math.max(.22,Math.cos(alt*deg));
        alt -= delta(y-centerY);
      }
      zoom = next;
      movingView();
      invalidate();
    }
    guide.plus.onclick = () => scaleBy(1.5);
    guide.minus.onclick = () => scaleBy(1/1.5);
    function invalidate() {
      dirty = true;
      queue();
    }
    function queue() {
      clearTimeout(sleep);
      if (!anim) anim = requestAnimationFrame(draw);
    }
    function resize() {
      let a = root.clientWidth,
        b = root.clientHeight;
      if (!a || !b || a === w && b === h) return;
      w = a;
      h = b;
      centerY = h*.48;
      framing = null;
      reframe(noteOpen);
      adjustResolution();
    }
    function adjustResolution() {
      d = fast ? Math.min(1, 960/Math.max(w,h)) : Math.min(1.6, devicePixelRatio, 2400 / Math.max(w, h));
      for (let c of [sky, map, fx]) {
        c.canvas.width = Math.round(w * d);
        c.canvas.height = Math.round(h * d);
        c.setTransform(d, 0, 0, d, 0, 0);
        // Resolving a canvas font can force layout. Set it once per backing-store resize.
        c.font = '12px sans-serif';
      }
      invalidate();
    }
    function glow(c, x, y, r, col) {
      let g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, col);
      g.addColorStop(1, col.slice(0, 7) + '00');
      c.fillStyle = g;
      c.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    let seed = 5612;
    const rnd = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
    const haze = Array.from({
      length: 1150
    }, (_, j) => {
      let a = rnd() * Math.PI * 2,
        b = (rnd() + rnd() + rnd() - 1.5) * .25;
      const u = Math.cos(a) * Math.cos(b),
        v = Math.sin(a) * Math.cos(b),
        z = Math.sin(b);
      const eq = [-.05488 * u + .49411 * v - .86767 * z, -.87344 * u - .44483 * v - .19808 * z, -.48384 * u + .74698 * v + .45598 * z];
      return [horizon([Math.atan2(eq[1], eq[0]) / deg, Math.asin(eq[2]) / deg]), .012 + .112 * rnd(), j % 4];
    });
    const cloud = document.createElement('canvas');
    cloud.width = cloud.height = 96;
    let paint = cloud.getContext('2d'),
      g = paint.createRadialGradient(48, 48, 0, 48, 48, 48);
    g.addColorStop(0, '#b7d8fa');
    g.addColorStop(.23, '#90bcec96');
    g.addColorStop(.65, '#8ea5de24');
    g.addColorStop(1, '#84b6d000');
    paint.fillStyle = g;
    paint.fillRect(0, 0, 96, 96);
    const dust = Array.from({
      length: 12500
    }, () => {
      let [v] = haze[Math.floor(rnd() * haze.length)],
        b = rnd() < .78 ? .1 : .55;
      let a = v.map(n => n + b * (rnd() - .5));
      let l = Math.hypot(...a);
      return [a.map(n => n / l), rnd() * .77 + .38, rnd() * .36 + .12];
    });
    const grain = Array.from({length:26000},()=>[
      horizonVector(360*rnd(),Math.asin(rnd())/deg), .5+rnd(), .1+.36*rnd()
    ]);
    function landscape(y0) {
      let size = Math.min(4 * h, f),
        g = sky.createLinearGradient(0, y0 - size * 1.55, 0, y0);
      for (let [n, c] of [[0, '#020916'], [.45, '#051326'], [.78, '#0c2943'], [.93, '#18516a'], [.985, '#487b88'], [1, '#73959a']]) g.addColorStop(n, c);
      sky.fillStyle = g;
      sky.fillRect(0, 0, w, h);
      // Fixed directions for decorative grain. Only resolve it when looking closely.
      if (zoom > 2 && !fast) {
        sky.fillStyle = '#c5dff6';
        for (const [v,r,a] of grain) {
          const point = project(v);
          if (!point || point[0]<0 || point[0]>w || point[1]<0 || point[1]>h) continue;
          sky.globalAlpha = a * clamp((zoom-2)*.2,0,1);
          sky.fillRect(point[0],point[1],r,r);
        }
        sky.globalAlpha = 1;
      }
      sky.save();
      sky.globalCompositeOperation = 'lighter';
      for (let i = 0; i < haze.length; i += fast ? 5 : 1) {
        const [v,r,k] = haze[i];
        let a = project(v);
        if (!a) continue;
        let R = Math.min(f*r, .38*Math.max(w,h));
        if (a[0] < -R || a[0] > w + R || a[1] < -R || a[1] > h + R) continue;
        sky.globalAlpha = (fast ? 4 : 1) * (k === 1 ? .024 : .015);
        sky.drawImage(cloud, a[0] - R, a[1] - R, R * 2, R * 2);
      }
      sky.restore();
      sky.fillStyle = '#d9ecff';
      for (let i = 0; i < dust.length; i += fast ? 6 : 1) {
        const [v,r,k] = dust[i];
        let a = project(v);
        if (!a || a[0] < 0 || a[0] > w || a[1] < 0 || a[1] > h) continue;
        sky.globalAlpha = k * clamp(v[2] * 4, 0, 1);
        sky.fillRect(a[0], a[1], r, r);
      }
      sky.globalAlpha = 1;
      if (y0 >= h) return;
      let sea = sky.createLinearGradient(0, y0, 0, y0 + Math.max(100, f * .27));
      sea.addColorStop(0, '#183847');
      sea.addColorStop(.3, '#0a2436');
      sea.addColorStop(1, '#030e1c');
      sky.fillStyle = sea;
      sky.fillRect(0, y0, w, h - y0);
      let seed = 701,
        noise = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
      for (let j = 0; j < (fast ? 320 : 1560); j++) {
        let x = noise() * w,
          z = noise() ** 2 * h * .52;
        sky.fillStyle = j % 2 ? '#9ad8f00c' : '#030e1928';
        sky.fillRect(x, y0 + z, noise() * (6 + z * .26), .4 + z * .006);
      }
      for (let j = 0; j < 140; j++) {
        const angle = j * 2.57 + noise() * 1.2;
        let a = project(horizonVector(angle, 0));
        if (!a || a[0] < 0 || a[0] > w || Math.sin(angle * .21) < .3) continue;
        const x = a[0],
          r = noise() * 1.3;
        glow(sky, x, y0 - 1, 3 + r * 4, '#ffca7747');
        sky.fillStyle = '#ffe0a0cb';
        sky.fillRect(x, y0 - 2, 1.3 * r, 1.3);
        for (let i = 0; i < 9; i++) {
          sky.fillStyle = '#f6cf861d';
          sky.fillRect(x - 1 + noise() * 4, y0 + 3 + noise() * 25, 1 + noise() * 3, .7);
        }
      }
      sky.textAlign = 'center';
      sky.fillStyle = '#d7e8e9ac';
      dirs.forEach((dir, j) => {
        let a = project(horizonVector(j * 45, 0));
        if (a && a[0] > 20 && a[0] < w - 20 && y0 < h - 40) {
          sky.fillRect(a[0], y0 + 6, 1, 6);
          sky.fillText(dir, a[0], y0 + 29);
        }
      });
    }
    function horizonVector(a, e) {
      return [Math.sin(a * deg) * Math.cos(e * deg), Math.cos(a * deg) * Math.cos(e * deg), Math.sin(e * deg)];
    }
    function rebuild() {
      dirty = false;
      stars = [];
      shapes = [];
      sky.clearRect(0, 0, w, h);
      map.clearRect(0, 0, w, h);
      const A = az * deg,
        E = alt * deg,
        s = Math.sin(A),
        k = Math.cos(A),
        u = Math.sin(E),
        v = Math.cos(E);
      f = (fullSky ? Math.min(h * .62, Math.max(w * .74, h * .49)) : Math.min(w * 1.06, h * 1.02)) * zoom;
      project = ([x, y, z]) => {
        let north = x * s + y * k,
          depth = north * v + z * u;
        if (depth < (fullSky ? .09 : -.16) || z < 0) return null;
        let q = f / (fullSky ? depth : 1 + depth);
        return [w * .5 + (x * k - y * s) * q, centerY - (z * v - north * u) * q];
      };
      let boat = null;
      if (fullSky) {
        let water = centerY + Math.tan(E) * f;
        landscape(water);
        deep.paint(sky,project,w,h,f,zoom,fast);
        let p = project(horizonVector(150, 0)),
          size = clamp(f * .147, 57, 144),
          bottom = water + size * .67;
        if (p && p[0] > -size * .5 && p[0] < w + size * .5 && bottom < h + size * .72) {
          boat = [size,p[0]-size*.5,bottom-size*.714];
        }
      }
      for (let p of points) {
        let b = project(p);
        if (!b || b[0] < -12 || b[0] > w + 12 || b[1] < -12 || b[1] > h + 12) continue;
        let m = p[3];
        if (!fullSky && m > 4.85) continue;
        let r = Math.max(fullSky && zoom > 4 ? .78 : .43, 2.16 - m * .32) * (fullSky ? .95 + .22*Math.log2(Math.max(1,zoom)) : .83),
          col = p[4] > 1 ? '#ffdbad' : p[4] < .1 ? '#cae2ff' : '#fffbef';
        sky.globalAlpha = clamp(1.33 - m * .15, .3, 1) * clamp(p[2] * 6, .2, 1);
        sky.fillStyle = col;
        if (m < 3.7) stars.push([b, r, col, p[0] * 71 + p[1] * 29]);
        if (m < 2 || (fullSky && zoom > 4 && !fast)) {
          glow(sky, ...b, r * 5, col + '50');
          sky.fillStyle = col;
        }
        sky.beginPath();
        sky.arc(...b, r * .84, 0, 7);
        sky.fill();
      }
      sky.globalAlpha = 1;
      map.lineWidth = .92;
      map.lineCap = 'round';
      map.strokeStyle = '#b1d9f039';
      const used = fullSky ? deep.reserved() : [];
      for (let [id, name, ls] of figures) {
        let seg = [],
          len = 0,
          sumX = 0,
          sumY = 0,
          n = 0;
        map.beginPath();
        for (let line of ls) {
          let a = null;
          for (let star of line) {
            let b = project(star);
            if (a && b && Math.max(a[0], b[0]) >= 0 && Math.min(a[0], b[0]) <= w && Math.max(a[1], b[1]) >= 0 && Math.min(a[1], b[1]) <= h) {
              let l = Math.hypot(a[0] - b[0], a[1] - b[1]);
              if (l > .01) {
                seg.push([a, b, l]);
                len += l;
                map.moveTo(...a);
                map.lineTo(...b);
              }
            }
            if (b && b[0] > 5 && b[0] < w - 5 && b[1] > 5 && b[1] < h - 5) {
              sumX += b[0];
              sumY += b[1];
              n++;
            }
            a = b;
          }
        }
        if (!seg.length) continue;
        let x = n ? sumX / n : w / 2,
          y = n ? sumY / n + 18 : h / 2;
        const label = (!fullSky || y < centerY + Math.tan(E) * f - 24) && n >= 4 && x > 35 && x < w - 35 && y > 86 && y < h - 90 && !used.some(p => Math.abs(x - p[0]) < 75 && Math.abs(y - p[1]) < 33);
        shapes.push({
          id,
          name,
          seg,
          len,
          x,
          y,
          label
        });
        if (fullSky) {
          map.stroke();
          if (label) {
            used.push([x, y]);
            map.textAlign = 'center';
            map.fillStyle = '#d2e6f88a';
            map.fillText(name, x, y);
          }
        }
      }
      if (fullSky) {
        guide.annotate(map, zoom, project, used, w, h);
        if (zoom > 4 && !fast && linesOn) {
          map.fillStyle = '#b3d4eb';
          map.textAlign = 'left';
          map.globalAlpha = Math.min(.85,(zoom-4)*.4);
          for (const star of points) {
            const b = project(star);
            if (!b || b[0]<0 || b[0]>w-72 || b[1]<60 || b[1]>h-90) continue;
            if (used.some(([x,y]) => Math.abs(x-b[0]-30)<64 && Math.abs(y-b[1]-17)<16)) continue;
            used.push([b[0]+30,b[1]+17]);
            map.fillText(star[3].toFixed(2)+' 等',b[0]+11,b[1]+17);
          }
          map.globalAlpha = 1;
        }
      }
      if (sail.hidden !== !boat) sail.hidden = !boat;
      if (boat) {
        sail.style.width = boat[0]+'px';
        sail.style.transform = 'translate3d('+boat[1]+'px,'+boat[2]+'px,0)';
      }
      const caption = dirs[Math.round(az / 45) % 8] + ' ' + Math.floor(az) + '° · 仰角 ' + Math.round(alt) + '°';
      if (bearing.textContent !== caption) bearing.textContent = caption;
    }
    function draw(t) {
      anim = 0;
      if (!el.isConnected || !w || !h) return;
      let dt = clamp(t - prev, 0, 40);
      prev = t;
      if (reset) {
        let k = reduce.matches ? 1 : clamp((t - reset.t) / 570, 0, 1),
          m = smooth(k);
        az = reset.az + reset.dx * m;
        alt = reset.alt + (reset.elevation - reset.alt) * m;
        zoom = reset.z + (reset.scale - reset.z) * m;
        dirty = true;
        if (k >= 1) reset = null;
      }
      let moving = !drag && !reduce.matches && Math.abs(vx) + Math.abs(vy) > .004;
      if (moving) {
        az += vx * dt;
        alt += vy * dt;
        vx *= Math.exp(-dt / 160);
        vy *= Math.exp(-dt / 160);
        dirty = true;
      }
      alt = clamp(alt, 3, 89);
      az = (az % 360 + 360) % 360;
      if (framing) {
        const k = clamp((t-framing.t)/330,0,1);
        centerY = framing.from+(framing.to-framing.from)*smooth(k);
        dirty = true;
        if (k===1) framing = null;
      }
      if (moving || reset || framing) movingView();
      if (dirty) rebuild();
      fx.clearRect(0, 0, w, h);
      if (!reduce.matches && !fast) for (let [[x, y], r, col, phase] of stars) {
        let q = .5 + .5 * Math.sin(t * .002 + phase);
        fx.globalAlpha = .16 + q * .56;
        if (r > 1.3) glow(fx, x, y, r * (4 + q * 2), col + '8a');
        fx.fillStyle = col;
        fx.beginPath();
        fx.arc(x, y, r * (.7 + .48 * q), 0, 7);
        fx.fill();
      }
      fx.globalAlpha = 1;
      let playing = false;
      for (let [id, o] of tracks) {
        let a = reduce.matches ? 1 : clamp((t - o.start) / 460, 0, 1),
          b = o.end === null ? 1 : reduce.matches ? 0 : 1 - clamp((t - o.end) / 270, 0, 1);
        if (!b) {
          tracks.delete(id);
          continue;
        }
        if (a < 1 || b < 1) playing = true;
        const shape = shapes.find(s => s.id === id);
        if (!shape) continue;
        let left = shape.len * smooth(a);
        fx.save();
        fx.strokeStyle = id === selected ? '#ffe0a1' : '#bdeaff';
        fx.shadowColor = fx.strokeStyle;
        fx.shadowBlur = fast ? 0 : 6;
        fx.lineWidth = 1.45;
        fx.lineCap = 'round';
        fx.globalAlpha = (fullSky ? clamp(1.14-zoom*.095,.27,.95) : .95) * b;
        fx.beginPath();
        for (let [p, q, l] of shape.seg) {
          if (left <= 0) break;
          let n = Math.min(1, left / l);
          fx.moveTo(...p);
          fx.lineTo(p[0] + (q[0] - p[0]) * n, p[1] + (q[1] - p[1]) * n);
          left -= l;
        }
        fx.stroke();
        fx.shadowBlur = 0;
        fx.textAlign = 'center';
        fx.fillStyle = fx.strokeStyle;
        if (!fullSky || zoom < 4 && shape.label) fx.fillText(shape.name, clamp(shape.x, 36, w - 36), clamp(shape.y, 70, h - 85));
        fx.restore();
      }
      if (pulse) {
        let u = clamp((t - pulse.t) / 640, 0, 1);
        fx.strokeStyle = 'rgba(255,229,170,' + (1 - u) + ')';
        fx.beginPath();
        fx.arc(pulse.x, pulse.y, 4 + 28 * u, 0, 7);
        fx.stroke();
        playing = true;
        if (u >= 1) pulse = null;
      }
      if (playing || moving || reset || framing) queue();else if (!reduce.matches) sleep = setTimeout(queue, 80);
    }
    function highlight() {
      let t = performance.now();
      for (let [key, o] of tracks) if (key !== hover && key !== selected && o.end === null) o.end = t;
      for (let key of [hover, selected]) if (key) {
        let o = tracks.get(key);
        if (o) o.end = null;else tracks.set(key, {
          start: t,
          end: null
        });
      }
      queue();
    }
    function pick(x, y, best) {
      const object = fullSky && deep.hit(x,y);
      if (object) return object;
      let key = '';
      for (let {
        id,
        seg,
        label,
        x: lx,
        y: ly
      } of shapes) {
        if (fullSky && linesOn && label && Math.abs(lx - x) < 20 && Math.abs(ly - y) < 8) return id;
        for (let [a, b, l] of seg) {
          let dx = b[0] - a[0],
            dy = b[1] - a[1],
            k = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (l * l), 0, 1),
            r = Math.hypot(x - a[0] - k * dx, y - a[1] - k * dy);
          if (r < best) {
            best = r;
            key = id;
          }
        }
      }
      return key;
    }
    function setLines() {
      paths.setAttribute('aria-pressed', linesOn);
      map.canvas.style.opacity = fullSky && linesOn ? '1' : '0';
    }
    function update() {
      setObserving(fullSky);
      if (fullSky) el.focus();
      toggle.textContent = fullSky ? '返回工作室' : '观星';
      setLines();
      resize();
      invalidate();
    }
    function enter() {
      reset = null;
      vx = vy = 0;
      selected = hover = '';
      guide.show('');
      tracks.clear();
      pulse = null;
      if (!fullSky) {
        baseView = {
          az,
          alt,
          zoom
        };
        alt = 30;
        zoom = 1;
        fullSky = true;
      } else {
        fullSky = false;
        if (baseView) {
          az = baseView.az;
          alt = baseView.alt;
          zoom = baseView.zoom;
          baseView = null;
        }
      }
      update();
    }
    toggle.onclick = enter;
    paths.onclick = () => {
      linesOn = !linesOn;
      choose('');
      setLines();
    };
    bearing.onclick = () => {
      choose('');
      fly({az:165,alt:30},1);
    };
    const distance = () => {
      const [a, b] = touches.values();
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    el.onpointerdown = e => {
      if (e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY
      });
      reset = null;
      vx = vy = 0;
      if (touches.size === 2) {
        pinch = distance();
        drag = null;
        return;
      }
      drag = [e.clientX, e.clientY, 0];
      last = performance.now();
      prev = last;
    };
    el.onpointerleave = () => {
      hover = '';
      highlight();
    };
    el.onpointermove = e => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY
      });
      if (touches.size >= 2) {
        let n = distance();
        const [a,b] = touches.values();
        const rect = el.getBoundingClientRect();
        scaleBy(n / Math.max(1, pinch),(a.x+b.x)/2-rect.left,(a.y+b.y)/2-rect.top);
        pinch = n;
        invalidate();
        return;
      }
      if (!drag) {
        if (e.pointerType === 'touch') return;
        let r = el.getBoundingClientRect(),
          id = pick(e.clientX - r.left, e.clientY - r.top, 15);
        if (id !== hover) {
          hover = id;
          highlight();
        }
        return;
      }
      let dx = e.clientX - drag[0],
        dy = e.clientY - drag[1],
        now = performance.now(),
        dt = Math.max(10, now - last),
        speed = fullSky ? 1 / (f * deg) : 100 / (zoom * Math.min(w, h));
      if (hover) {
        hover = '';
        highlight();
      }
      movingView();
      az -= dx * speed;
      alt += dy * speed;
      vx = clamp(-dx * speed / dt, -.2, .2);
      vy = clamp(dy * speed / dt, -.15, .15);
      drag = [e.clientX, e.clientY, drag[2] + Math.hypot(dx, dy)];
      last = now;
      invalidate();
    };
    el.onpointerup = e => {
      touches.delete(e.pointerId);
      if (!drag) return;
      if (performance.now() - last > 80) vx = vy = 0;
      if (drag[2] < 6) {
        vx = vy = 0;
        let r = el.getBoundingClientRect(),
          x = e.clientX - r.left,
          y = e.clientY - r.top,
          key = pick(x, y, 23);
        choose(selected === key ? '' : key);
        if (!reduce.matches) {
          pulse = {
            x,
            y,
            t: performance.now()
          };
          if (!key) {
            let z = document.createElement('div');
            z.className = 'shower';
            z.innerHTML = '<i style="left:' + x + 'px;top:' + y + 'px;animation-iteration-count:1"></i>';
            root.append(z);
            setTimeout(() => z.remove(), 1600);
          }
        }
      }
      drag = null;
      queue();
    };
    el.onpointercancel = e => {
      touches.delete(e.pointerId);
      drag = null;
      vx = vy = 0;
    };
    el.onwheel = e => {
      e.preventDefault();
      reset = null;
      const rect = el.getBoundingClientRect();
      scaleBy(Math.exp(-clamp(e.deltaY*(e.deltaMode ? 16 : 1),-400,400)*.0015),e.clientX-rect.left,e.clientY-rect.top);
    };
    function keydown(e) {
      if (document.querySelector('dialog[open]') || !fullSky && document.activeElement !== el) return;
      if (fullSky && e.key === 'Escape') {
        e.preventDefault();
        if (selected) return choose('');
        enter();
        toggle.focus();
        return;
      }
      if (e.target.tagName === 'SELECT' || e.metaKey || e.ctrlKey) return;
      if (fullSky && ['+','=','-'].includes(e.key)) {
        e.preventDefault();
        return scaleBy(e.key === '-' ? 1/1.5 : 1.5);
      }
      let a = {
        ArrowLeft: [-6, 0],
        ArrowRight: [6, 0],
        ArrowUp: [0, 6],
        ArrowDown: [0, -6]
      }[e.key];
      if (a) {
        e.preventDefault();
        reset = null;
        vx = vy = 0;
        az += a[0]/zoom;
        alt += a[1]/zoom;
        invalidate();
      }
    }
    document.addEventListener('keydown', keydown);
    const ro = new ResizeObserver(resize);
    ro.observe(root);
    update();
    return () => {
      document.removeEventListener('keydown', keydown);
      ro.disconnect();
      clearTimeout(sleep);
      cancelAnimationFrame(anim);
      clearTimeout(refine);
      guide.panel.remove();
      sky.canvas.remove();
      map.canvas.remove();
      sail.remove();
    };
  }
  const gpuCanvas = document.createElement('canvas'),
    shaderPrograms = {},
    textures = [];
  let gl,
    stopFX = () => {},
    stopSphere = () => {};
  function fxProgram(kind) {
    if (shaderPrograms[kind]) return shaderPrograms[kind];
    const p = gl.createProgram();
    for (let [type, src] of [[gl.VERTEX_SHADER, "precision mediump float;\n\nattribute vec2 a_position;\n\nvoid main() {\n   gl_Position = vec4(a_position,0.0,1.0);\n}\n"], [gl.FRAGMENT_SHADER, kind === 'glass' ? "precision mediump float;\n\n// textures\nuniform sampler2D u_waterMap;\nuniform sampler2D u_textureShine;\nuniform sampler2D u_textureFg;\nuniform sampler2D u_textureBg;\n\n// the texCoords passed in from the vertex shader.\nvarying vec2 v_texCoord;\nuniform vec2 u_resolution;\nuniform vec2 u_parallax;\nuniform float u_parallaxFg;\nuniform float u_parallaxBg;\nuniform float u_textureRatio;\nuniform bool u_renderShine;\nuniform bool u_renderShadow;\nuniform float u_minRefraction;\nuniform float u_refractionDelta;\nuniform float u_brightness;\nuniform float u_alphaMultiply;\nuniform float u_alphaSubtract;\n\n// alpha-blends two colors\nvec4 blend(vec4 bg,vec4 fg){\n  vec3 bgm=bg.rgb*bg.a;\n  vec3 fgm=fg.rgb*fg.a;\n  float ia=1.0-fg.a;\n  float a=(fg.a + bg.a * ia);\n  vec3 rgb;\n  if(a!=0.0){\n    rgb=(fgm + bgm * ia) / a;\n  }else{\n    rgb=vec3(0.0,0.0,0.0);\n  }\n  return vec4(rgb,a);\n}\n\nvec2 pixel(){\n  return vec2(1.0,1.0)/u_resolution;\n}\n\nvec2 parallax(float v){\n  return u_parallax*pixel()*v;\n}\n\nvec2 texCoord(){\n  return vec2(gl_FragCoord.x, u_resolution.y-gl_FragCoord.y)/u_resolution;\n}\n\n// scales the bg up and proportionally to fill the container\nvec2 scaledTexCoord(){\n  float ratio=u_resolution.x/u_resolution.y;\n  vec2 scale=vec2(1.0,1.0);\n  vec2 offset=vec2(0.0,0.0);\n  float ratioDelta=ratio-u_textureRatio;\n  if(ratioDelta>=0.0){\n    scale.y=(1.0+ratioDelta);\n    offset.y=ratioDelta/2.0;\n  }else{\n    scale.x=(1.0-ratioDelta);\n    offset.x=-ratioDelta/2.0;\n  }\n  return (texCoord()+offset)/scale;\n}\n\n// get color from fg\nvec4 fgColor(float x, float y){\n  float p2=u_parallaxFg*2.0;\n  vec2 scale=vec2(\n    (u_resolution.x+p2)/u_resolution.x,\n    (u_resolution.y+p2)/u_resolution.y\n  );\n\n  vec2 scaledTexCoord=texCoord()/scale;\n  vec2 offset=vec2(\n    (1.0-(1.0/scale.x))/2.0,\n    (1.0-(1.0/scale.y))/2.0\n  );\n\n  return texture2D(u_waterMap,\n    (scaledTexCoord+offset)+(pixel()*vec2(x,y))+parallax(u_parallaxFg)\n  );\n}\n\nvoid main() {\n  vec4 bg=texture2D(u_textureBg,scaledTexCoord()+parallax(u_parallaxBg));\n\n  vec4 cur = fgColor(0.0,0.0);\n\n  float d=cur.b; // \"thickness\"\n  float x=cur.g;\n  float y=cur.r;\n\n  float a=clamp(cur.a*u_alphaMultiply-u_alphaSubtract, 0.0,1.0);\n\n  vec2 refraction = (vec2(x,y)-0.5)*2.0;\n  vec2 refractionParallax=parallax(u_parallaxBg-u_parallaxFg);\n  vec2 refractionPos = scaledTexCoord()\n    + (pixel()*refraction*(u_minRefraction+(d*u_refractionDelta)))\n    + refractionParallax;\n\n  vec4 tex=texture2D(u_textureFg,refractionPos);\n\n  if(u_renderShine){\n    float maxShine=490.0;\n    float minShine=maxShine*0.18;\n    vec2 shinePos=vec2(0.5,0.5) + ((1.0/512.0)*refraction)* -(minShine+((maxShine-minShine)*d));\n    vec4 shine=texture2D(u_textureShine,shinePos);\n    tex=blend(tex,shine);\n  }\n\n  vec4 fg=vec4(tex.rgb*u_brightness,a);\n\n  if(u_renderShadow){\n    float borderAlpha = fgColor(0.,0.-(d*6.0)).a;\n    borderAlpha=borderAlpha*u_alphaMultiply-(u_alphaSubtract+0.5);\n    borderAlpha=clamp(borderAlpha,0.,1.);\n    borderAlpha*=0.2;\n    vec4 border=vec4(0.,0.,0.,borderAlpha);\n    fg=blend(border,fg);\n  }\n\n  gl_FragColor = vec4(mix(bg.rgb,fg.rgb,0.88),fg.a);\n}\n" : "precision highp float;\n//\n// Description : Array and textureless GLSL 2D simplex noise function.\n//      Author : Ian McEwan, Ashima Arts.\n//  Maintainer : stegu\n//     Lastmod : 20110822 (ijm)\n//     License : Copyright (C) 2011 Ashima Arts. All rights reserved.\n//               Distributed under the MIT License. See LICENSE file.\n//               https://github.com/ashima/webgl-noise\n//               https://github.com/stegu/webgl-noise\n// \n\nvec3 mod289(vec3 x) {\n  return x - floor(x * (1.0 / 289.0)) * 289.0;\n}\n\nvec2 mod289(vec2 x) {\n  return x - floor(x * (1.0 / 289.0)) * 289.0;\n}\n\nvec3 permute(vec3 x) {\n  return mod289(((x*34.0)+10.0)*x);\n}\n\nfloat snoise(vec2 v)\n  {\n  const vec4 C = vec4(0.211324865405187,  // (3.0-sqrt(3.0))/6.0\n                      0.366025403784439,  // 0.5*(sqrt(3.0)-1.0)\n                     -0.577350269189626,  // -1.0 + 2.0 * C.x\n                      0.024390243902439); // 1.0 / 41.0\n// First corner\n  vec2 i  = floor(v + dot(v, C.yy) );\n  vec2 x0 = v -   i + dot(i, C.xx);\n\n// Other corners\n  vec2 i1;\n  //i1.x = step( x0.y, x0.x ); // x0.x > x0.y ? 1.0 : 0.0\n  //i1.y = 1.0 - i1.x;\n  i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);\n  // x0 = x0 - 0.0 + 0.0 * C.xx ;\n  // x1 = x0 - i1 + 1.0 * C.xx ;\n  // x2 = x0 - 1.0 + 2.0 * C.xx ;\n  vec4 x12 = x0.xyxy + C.xxzz;\n  x12.xy -= i1;\n\n// Permutations\n  i = mod289(i); // Avoid truncation effects in permutation\n  vec3 p = permute( permute( i.y + vec3(0.0, i1.y, 1.0 ))\n\t\t+ i.x + vec3(0.0, i1.x, 1.0 ));\n\n  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);\n  m = m*m ;\n  m = m*m ;\n\n// Gradients: 41 points uniformly over a line, mapped onto a diamond.\n// The ring size 17*17 = 289 is close to a multiple of 41 (41*7 = 287)\n\n  vec3 x = 2.0 * fract(p * C.www) - 1.0;\n  vec3 h = abs(x) - 0.5;\n  vec3 ox = floor(x + 0.5);\n  vec3 a0 = x - ox;\n\n// Normalise gradients implicitly by scaling m\n// Approximation of: m *= inversesqrt( a0*a0 + h*h );\n  m *= 1.79284291400159 - 0.85373472095314 * ( a0*a0 + h*h );\n\n// Compute final noise value at P\n  vec3 g;\n  g.x  = a0.x  * x0.x  + h.x  * x0.y;\n  g.yz = a0.yz * x12.xz + h.yz * x12.yw;\n  return 130.0 * dot(m, g);\n}\n\nuniform vec2 u_resolution;\nuniform vec3 aim,pole;\nuniform float time,mode,strength;\nvoid main(){\n vec2 uv=gl_FragCoord.xy/u_resolution;\n vec2 p=uv*vec2(2.6,3.8);\n float t=time*.037;\n float n=snoise(p+vec2(t,0.));\n n+=.48*snoise(p*2.13-vec2(t*.73,.5));\n n+=.21*snoise(p*4.75+vec2(t*.8,n*.31));\n n+=.09*snoise(p*9.+vec2(t*.5,0.));\n float f=smoothstep(-.6,1.6,n);\n vec3 col=vec3(1.);\n float alpha=f*.18;\n if(mode==8.){\n vec2 screen=(uv-vec2(.5,.52))*u_resolution/(min(u_resolution.x*1.06,u_resolution.y*1.02)*aim.z);\n float ca=cos(aim.x),sa=sin(aim.x),ch=cos(aim.y),sh=sin(aim.y),r2=dot(screen,screen);\n vec3 view=((1.-r2)*vec3(sa*ch,ca*ch,sh)+2.*screen.x*vec3(ca,-sa,0.)+2.*screen.y*vec3(-sa*sh,-ca*sh,ch))/(1.+r2);\n n=snoise(view.xy*5.+view.z*2.)+.49*snoise(view.zy*13.+view.x*4.)+.22*snoise(view.xz*32.+view.y*6.);\n f=smoothstep(-1.1,1.5,n);\n float band=exp(-pow(abs(dot(view,pole)+n*.038)*5.2,2.))*smoothstep(-.04,.04,view.z);\n col=mix(vec3(.26,.55,.9),vec3(.87,.62,.87),f);\n alpha=band*f*.52;\n }else if(mode==0.||mode==7.){\n vec2 delta=uv-(mode==0.?vec2(.79,.79):vec2(.21,.755));\n float angle=atan(delta.y,delta.x);\n float rays=snoise(vec2(sin(angle)*6.,cos(angle)*6.+t*.4));\n alpha=(.5+.4*rays)*exp(-length(delta)*2.9)*.63+f*.09;\n col=vec3(1.,.99,.93);\n }else if(mode==3.||mode==2.){alpha=f*.62;}\n gl_FragColor=vec4(col,alpha*min(1.,strength*2.8));\n}\n\r\n"]]) {
      let shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(p, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
    return shaderPrograms[kind] = p;
  }
  function startFX() {
    stopFX();
    stopSphere();
    const land = $('.land'),
      box = $('.composer');
    if (!land || !box) return;
    if ($('.sphere')) stopSphere = telescope();
    if (scene === 8) land.insertAdjacentHTML('beforeend', '<div class="lunar"><div class="moonlight"></div></div>');
    if (egg === 'meteor') land.insertAdjacentHTML('beforeend', '<div class="shower">' + Array.from({
      length: 7
    }, (_, j) => '<i style="left:' + (22 + j * 11) + '%;top:' + (5 + j % 3 * 14) + '%;animation-delay:' + (1 + j * .81) + 's"></i>').join('') + '</div>');
    if (egg === 'bow') land.insertAdjacentHTML('beforeend', '<div class="rainbow"></div>');
    if (egg === 'mush' && interact) box.insertAdjacentHTML('beforeend', '<div class="caps">' + [0, 1, 2, 3, 4].map((_, i) => '<button type="button" aria-label="轻触蘑菇" style="--i:' + i + ';left:' + [7, 12, 16, 83, 89][i] + '%;--height:' + [30, 46, 24, 27, 41][i] + 'px"><i></i></button>').join('') + '</div>');
    box.querySelectorAll('.caps button').forEach(b => b.onclick = () => {
      if (reduce.matches) return;
      b.animate([{
        scale: '1'
      }, {
        scale: '1.25 .6'
      }, {
        scale: '.85 1.2'
      }, {
        scale: '1'
      }], {
        duration: 460
      });
      for (let i = 0; i < 14; i++) {
        let s = document.createElement('em');
        b.append(s);
        s.animate([{
          opacity: 1
        }, {
          opacity: 0,
          transform: 'translate(' + (Math.random() * 76 - 38) + 'px,' + (-22 - Math.random() * 55) + 'px)'
        }], {
          duration: 800 + 400 * Math.random()
        }).onfinish = () => s.remove();
      }
    });
    let wet = [4, 5].includes(scene);
    if (!wet && scene !== 8 || wet && !interact) return;
    try {
      gl = gl || gpuCanvas.getContext('webgl', {
        alpha: true,
        antialias: false,
        premultipliedAlpha: false
      });
      if (!gl) return;
      const p = fxProgram(wet ? 'glass' : 'noise');
      gl.useProgram(p);
      let buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      let pos = gl.getAttribLocation(p, 'a_position');
      gl.enableVertexAttribArray(pos);
      gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
      const loc = n => gl.getUniformLocation(p, n),
        u = (n, x) => gl.uniform1f(loc(n), x);
      let host = wet ? box : land;
      gpuCanvas.className = wet ? 'refraction' : 'vapour';
      gpuCanvas.style.pointerEvents = 'none';
      host.prepend(gpuCanvas);
      const make = (w, h) => {
        let m = document.createElement('canvas');
        m.width = w;
        m.height = h;
        return m.getContext('2d');
      };
      let map = make(900, 170),
        stamp = make(64, 64),
        data = stamp.createImageData(64, 64);
      if (wet) {
        for (let i = 0; i < 4096; i++) {
          let x = (i % 64 - 31.5) / 32,
            y = (Math.floor(i / 64) - 31.5) / 32,
            z = 1 - x * x - y * y;
          if (z <= 0) continue;
          data.data.set([(y + 1) * 127, (x + 1) * 127, Math.sqrt(z) * 255, Math.min(255, z * 1600)], i * 4);
        }
        stamp.putImageData(data, 0, 0);
        const texture = (i, name, source) => {
          gl.activeTexture(gl.TEXTURE0 + i);
          gl.bindTexture(gl.TEXTURE_2D, textures[i] ??= gl.createTexture());
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
          gl.uniform1i(loc(name), i);
        };
        let sky = make(900, 170);
        let grad = sky.createLinearGradient(0, 0, 0, 170);
        ['#94aabe', '#fafefe', '#8ca3b5', '#e2edf4', '#738ca2'].forEach((s, i) => grad.addColorStop(i / 4, s));
        sky.fillStyle = grad;
        sky.fillRect(0, 0, 900, 170);
        for (let j = 0; j < 16; j++) {
          sky.fillStyle = '#ffffff55';
          sky.fillRect(120 * j, 0, 18, 170);
        }
        texture(1, 'u_textureFg', sky.canvas);
        texture(2, 'u_textureBg', $('#wash'));
        let shine = make(128, 128);
        let grad2 = shine.createRadialGradient(77, 79, 1, 77, 79, 13);
        grad2.addColorStop(0, '#fff');
        grad2.addColorStop(1, '#fff0');
        shine.fillStyle = grad2;
        shine.fillRect(0, 0, 128, 128);
        texture(3, 'u_textureShine', shine.canvas);
        texture(0, 'u_waterMap', map.canvas);
        for (let [n, v] of Object.entries({
          u_minRefraction: 8,
          u_refractionDelta: 43,
          u_brightness: 1.06,
          u_alphaMultiply: 1.65,
          u_alphaSubtract: .64
        })) u(n, v);
        gl.uniform1i(loc('u_renderShine'), 1);
        gl.uniform1i(loc('u_renderShadow'), 1);
      }
      let seen = '',
        raf,
        prev = -100,
        dt = 0,
        seed = 37,
        random = () => (seed = Math.imul(seed, 16807) >>> 0) / 4294967296;
      const drops = Array.from({
        length: scene === 5 ? 155 : 77
      }, (_, i) => [random() * 900, random() * 170, 1 + random() ** 3 * 5, random() * 6]);
      function tick(t) {
        if (!reduce.matches && !document.hidden) raf = requestAnimationFrame(tick);
        if (scene === 8) {
          if (fullSky) return;
          let view = [az, alt, zoom, host.clientWidth, host.clientHeight, amount].join(':');
          if (view === seen) return;
          seen = view;
        } else if (t - prev < (wet ? 30 : 60)) return;
        dt += Math.min(.1, (t - prev) * .001) * (wet ? speed : 1);
        prev = t;
        let width = wet ? 900 : Math.min(760, host.clientWidth),
          height = wet ? 170 : Math.max(1, Math.round(width * host.clientHeight / Math.max(1, host.clientWidth)));
        if (gpuCanvas.width !== width || gpuCanvas.height !== height) {
          gpuCanvas.width = width;
          gpuCanvas.height = height;
          gl.viewport(0, 0, width, height);
          gl.uniform2f(loc('u_resolution'), width, height);
          u('u_textureRatio', width / height);
        }
        if (wet) {
          map.clearRect(0, 0, 900, 170);
          for (let [x, y, size, a] of drops) {
            if (y > 17 && x > 44 && x < 850) continue;
            let r = size * (.75 + .25 * Math.sin(dt + a));
            map.drawImage(stamp.canvas, x - r, y - r, r * 2, r * 1.75);
          }
          for (let i = 0; i < (scene === 5 ? 9 : 3); i++) {
            let a = (dt * speed * (scene === 5 ? .26 : .13) + i * .381) % 1,
              x = [19, 870, 707, 810, 559, 33, 882, 218, 352][i],
              y = 5 + i % 3 * 3;
            let r = 2 + Math.min(1, a * 2) * 5;
            if (i > 1 && i < 5 || i > 6) y += a * a * 9;else y += Math.max(0, a - .38) ** 2 * 465;
            if (a < .48) map.drawImage(stamp.canvas, x + 15 - a * 33, y - 4, 8, 9);
            for (let k = 5; k >= 0; k--) {
              let s = r / (1 + k * .7);
              map.drawImage(stamp.canvas, x - s, y - s - k * 2.1, s * 2, s * 2.28);
            }
          }
          gl.activeTexture(gl.TEXTURE0);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, map.canvas);
        } else {
          u('time', dt);
          u('mode', scene);
          u('strength', amount);
          if (scene === 8) {
            gl.uniform3f(loc('aim'), az * deg, alt * deg, zoom);
            gl.uniform3fv(loc('pole'), horizon([192.85948, 27.12825]));
          }
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      function launch() {
        seen = '';
        cancelAnimationFrame(raf);
        prev = -100;
        tick(performance.now());
      }
      function fallback() {
        cancelAnimationFrame(raf);
        gpuCanvas.remove();
        box.classList.remove('hasGL');
      }
      gpuCanvas.onwebglcontextlost = e => {
        e.preventDefault();
        fallback();
      };
      if (wet) box.classList.add('hasGL');
      refreshFX = launch;
      launch();
      document.addEventListener('visibilitychange', launch);
      reduce.addEventListener('change', launch);
      stopFX = () => {
        fallback();
        gl.deleteBuffer(buf);
        document.removeEventListener('visibilitychange', launch);
        reduce.removeEventListener('change', launch);
      };
    } catch (e) {
      gpuCanvas.remove();
      box.classList.remove('hasGL');
      console.warn('Canvas fallback', e);
    }
  }
  function startWeather() {
    stopWeather();

    let land = $('.land'),
      box = $('.composer');
    if (!land || !box) return;
    detail(box);
    const snow = scene === 6,
      wet = snow || scene === 4 || scene === 5,
      active = wet || [1, 2, 3].includes(scene);
    const art = $('#wash'),
      air = $('#drops'),
      lip = document.createElement('canvas');
    lip.className = 'lip';
    lip.ariaHidden = 'true';
    box.append(lip);
    let W,
      H,
      B,
      X,
      Y,
      particles = [],
      spray = [],
      beads = [],
      frame,
      last = 0,
      clock = 0,
      dirty = true;
    function fit(el, w, h, d) {
      el.width = Math.round(w * d);
      el.height = Math.round(h * d);
      el.style.width = w + 'px';
      el.style.height = h + 'px';
      let ctx = el.getContext('2d');
      ctx.setTransform(d, 0, 0, d, 0, 0);
      return ctx;
    }
    let c, r;
    function size() {
      let rect = land.getBoundingClientRect(),
        b = box.getBoundingClientRect();
      let d = Math.min(devicePixelRatio, 1.6);
      W = Math.round(rect.width);
      H = Math.round(rect.height);
      B = b.width;
      if (!W || !H) return;
      paint(fit(art, W, H, d), W, H);
      c = fit(air, W, H, d);
      r = fit(lip, B, scene === 5 ? 166 : 65, 2);
      particles = Array.from({
        length: Math.round(Math.min(1.4, Math.max(.48, W * H / 930000)) * (snow ? 165 : scene === 5 ? 148 : 63))
      }, () => spawn(true));
      dirty = true;
      position();
      updateTone();
    }
    function position() {
      let rect = land.getBoundingClientRect(),
        b = box.getBoundingClientRect();
      X = b.left - rect.left;
      Y = b.top - rect.top;
      dirty = false;
    }
    updateTone = () => {
      land.style.opacity = scene === 8 ? 1 : Math.min(1, .5 + amount * 1.65);
      art.style.opacity = scene === 8 ? .55 + amount * .62 : Math.min(1, amount * (scene === 0 ? 1.8 : scene === 7 ? 1.4 : 1.55));
      air.style.opacity = Math.min(1, amount * 2.1 + .14);
    };
    function spawn(any = false) {
      let d = Math.random();
      return {
        x: Math.random() * (W + 80),
        y: any ? Math.random() * H : -22,
        d,
        phase: Math.random() * 6,
        v: snow ? 36 + d * 63 : (scene === 5 ? 870 : 650) * (d * .6 + .72)
      };
    }
    function oval(ctx, x, y, w, h, col) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(x, y, w, h, 0, 0, 7);
      ctx.fill();
    }
    function hit(x, p) {
      if (snow) {
        let j = Math.round(x / B * 139);
        for (let k = Math.max(0, j - 6); k <= Math.min(139, j + 6); k++) drifts[k] = Math.min(18, drifts[k] + (2.2 + p.d * 2) * Math.exp(-((k - j) ** 2) / 10));
      } else {
        if (Math.random() < .44) return;
        beads.push({
          x,
          t: 0,
          v: 1 + p.d
        });
        if (p.d < .39) return;
        for (let k = 0; k < 4; k++) spray.push({
          x,
          y: 0,
          u: (Math.random() - .54) * 135,
          v: -65 - Math.random() * 118,
          d: .6 + Math.random() * .95
        });
      }
    }
    function snowDepth(x) {
      let t = x / B * 139,
        j = Math.floor(t),
        f = t - j;
      let drift = (drifts[j] || 0) * (1 - f) + (drifts[j + 1] || 0) * f;
      return Math.max(0, Math.min(1, (Math.min(x, B - x) - 10) / 15)) * (1.8 + (.69 + .19 * Math.sin(x / 26) + .08 * Math.sin(x / 7) + .08 * Math.cos(x / 14)) * drift);
    }
    function ridge() {
      let g = r.createLinearGradient(0, 35, 0, 52);
      g.addColorStop(0, '#fcffff');
      g.addColorStop(.7, '#eff9ff');
      g.addColorStop(1, '#bfd9ea');
      r.beginPath();
      r.moveTo(12, 50);
      for (let x = 12; x < B - 12; x++) r.lineTo(x, 49 - snowDepth(x));
      for (let x = B - 12; x > 11; x--) r.lineTo(x, 50 + Math.sin(x / 14) * .85 + .25 * snowDepth(x));
      r.closePath();
      r.fillStyle = g;
      r.shadowColor = '#55789586';
      r.shadowBlur = 8;
      r.shadowOffsetY = 2;
      r.fill();
      r.shadowBlur = 0;
      r.shadowOffsetY = 0;
      r.strokeStyle = '#ffffff';
      r.stroke();
    }
    function tick(now) {
      if (fullSky && !reduce.matches) {
        frame = requestAnimationFrame(tick);
        return;
      }
      if (dirty) position();
      if (!reduce.matches && !wet && now - last < 32) {
        frame = requestAnimationFrame(tick);
        return;
      }
      let dt = Math.min(.048, (now - last) / 1000 || .016);
      last = now;
      let step = reduce.matches ? 0 : dt * (wet ? speed : 1);
      clock += step;
      c.clearRect(0, 0, W, H);
      r.clearRect(0, 0, B, 170);
      if (!interact) {
        spray = [];
        beads = [];
      }
      if (snow && interact) ridge();
      if (!box.classList.contains('hasGL')) rainGlass(r, B, clock);
      if (!wet) {
        drawScene(c, r, W, H, B, reduce.matches ? 0 : clock);
        if (!reduce.matches) frame = requestAnimationFrame(tick);
        return;
      }
      c.save();
      c.beginPath();
      c.rect(0, 0, W, H);
      c.roundRect(X, Y, B, box.offsetHeight, 22);
      c.clip('evenodd');
      for (let i = 0; i < particles.length; i++) {
        let p = particles[i],
          x0 = p.x,
          y0 = p.y;
        p.y += step * p.v;
        p.x += snow ? step * (Math.sin(clock * 1.3 + p.phase) * 24 - 8) : -step * p.v * .092;
        let u = (Y - y0) / (p.y - y0),
          x = x0 + u * (p.x - x0) - X;
        if (interact && u >= 0 && u <= 1 && x > 13 && x < B - 13) {
          hit(x, p);
          particles[i] = spawn();
          continue;
        }
        if (p.y > H + 25 || p.x < -20) {
          particles[i] = spawn();
          continue;
        }
        if (snow) {
          let s = .7 + p.d ** 3 * 3.2;
          if (p.d > .86) {
            c.save();
            c.translate(p.x, p.y);
            c.rotate(clock * .55 + p.phase);
            c.strokeStyle = '#ffffffed';
            c.lineWidth = 1.3;
            c.beginPath();
            for (let arm = 0; arm < 6; arm++) {
              c.moveTo(0, 0);
              c.lineTo(s * 1.55, 0);
              c.moveTo(s * .65, 0);
              c.lineTo(s * 1.09, -s * .48);
              c.rotate(Math.PI / 3);
            }
            c.stroke();
            c.restore();
          } else {
            oval(c, p.x, p.y, s + .7, s + .7, '#d3e4f599');
            oval(c, p.x, p.y, s, s, '#ffffffed');
          }
        } else {
          let l = (scene === 4 ? 5 : 10) + p.d ** 2 * (scene === 4 ? 11 : 24);
          let trail = c.createLinearGradient(0, p.y - l, 0, p.y);
          trail.addColorStop(0, '#749abd00');
          trail.addColorStop(.8, 'rgba(74,111,141,' + (.17 + p.d * .35) + ')');
          trail.addColorStop(1, '#ffffffc9');
          c.strokeStyle = trail;
          c.lineWidth = .48 + p.d * .75;
          c.beginPath();
          c.moveTo(p.x + l * .092, p.y - l);
          c.lineTo(p.x, p.y);
          c.stroke();
        }
      }
      c.restore();
      beads = beads.filter(b => (b.t += dt) < .39);
      for (let b of beads) {
        r.globalAlpha = 1 - b.t / .39;
        oval(r, b.x, 49, 2 + b.t * 17, 1.1, '#76abc9');
        oval(r, b.x, 48, 2 * b.v, 1.8, '#c8e7f7');
        oval(r, b.x - 1, 47, 1, .6, 'white');
      }
      r.globalAlpha = 1;
      spray = spray.filter(p => {
        p.x += p.u * dt;
        p.v += 750 * dt;
        p.y += p.v * dt;
        return p.y < 1;
      });
      for (let p of spray) {
        oval(r, p.x, p.y + 49, p.d, p.d * 1.2, '#739bb7be');
        oval(r, p.x - .3, p.y + 48.8, p.d * .54, p.d * .58, '#eafaff');
      }
      if (!reduce.matches) frame = requestAnimationFrame(tick);
    }
    let ro = new ResizeObserver(() => {
      if (W !== Math.round(land.clientWidth) || H !== Math.round(land.clientHeight) || B !== box.getBoundingClientRect().width) size();else dirty = true;
    });
    size();
    ro.observe(land);
    ro.observe(box);
    function restart() {
      cancelAnimationFrame(frame);
      last = 0;
      if (active && !document.hidden) frame = requestAnimationFrame(tick);
    }
    function refresh() {
      dirty = true;
    }
    window.addEventListener('scroll', refresh, {
      passive: true
    });
    document.addEventListener('visibilitychange', restart);
    reduce.addEventListener('change', restart);
    restart();
    stopWeather = () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      window.removeEventListener('scroll', refresh);
      document.removeEventListener('visibilitychange', restart);
      reduce.removeEventListener('change', restart);
    };
  }
  host.innerHTML = atmosphere() + (scene === 8 ? starsUI() : '');
  startWeather();
  startFX();
  function adjust(next) {
    amount = next.amount;
    speed = next.speed;
    updateTone();
    if (reduce.matches) refreshFX();
  }
  function dispose() {
    stopWeather();
    stopSphere();
    stopFX();
    gpuCanvas.onwebglcontextlost = null;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    setObserving(false);
    box.querySelectorAll(':scope > :is(.lip,.inside,.nursery,.mistpane,.rainglass,.caps,.refraction)').forEach(el => el.remove());
    host.replaceChildren();
  }
  return { adjust, dispose };
}
