// Real-browser regression for issue #598. No mock canvas or renderer:
// the cross-origin iframe loads the canonical SDK and SRI-pinned UMD bundle,
// and the production host validates the two JPEGs before pixel assertions.
// Run: node scripts/gateway-annotation-screenshot-browser.mjs
// Open the printed URL in an ACTIVE tab, click "Capture" inside the frame,
// then inspect window.result or the status text. Background tabs can throttle
// capture timers and font/iframe readiness. Nothing is uploaded or sent to an Agent.
// Append ?clipped or ?scaled to run the annotation text visibility regression.
// Append ?nested and click "Capture in app" to select a live calendar in an iframe.
// Append ?nested&budget to also select a second iframe beside seven unrelated descendants.
// Append ?nested&overflow to verify a parent clip that depends on the iframe tag.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.CATSCO_SCREENSHOT_TEST_PORT || 18762);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid fixture port');
const hostOrigin = `http://127.0.0.1:${port}`;
const appOrigin = `http://localhost:${port}`;
const resources = new Map([
  ['/_catsco/runtime/annotations-v1.js', new URL('../webapp/public/catsco-annotations.js', import.meta.url)],
  ['/_catsco/runtime/html2canvas-pro-1.6.7.min.js', new URL('../webapp/public/catsco-runtime/html2canvas-pro-1.6.7.min.js', import.meta.url)],
  ['/gateway-annotations.js', new URL('../webapp/src/gateway-annotations.js', import.meta.url)],
]);
const hostHTML = `<!doctype html><html><head><meta charset="utf-8"><title>Screenshot regression #598</title></head><body>
<p id="status">Connecting…</p><button id="run">Capture in app</button><iframe id="app" title="Modern CSS fixture" width="640" height="300"></iframe>
<div id="previews"></div><script type="module" src="/host.js"></script></body></html>`;
const targetHTML = '<button class="card" id="target">Capture</button>';
const clippedTargetHTML = `<div id="annotation-context">Visible context <span>First CLIPPED_CONTEXT_TAIL</span></div>
<button class="card" id="target">Capture <span>First CLIPPED_TARGET_TAIL</span></button>`;
const scaledTargetHTML = `<div id="annotation-context" class="scaled-context">Visible context <span class="scaled-clip">First SCALED_CONTEXT_TAIL</span></div>
<button class="card" id="target">Capture <span class="scaled-clip">First SCALED_TARGET_TAIL</span></button>`;
const appHTML = `<!doctype html><html><head><meta charset="utf-8"><title>Modern CSS capture fixture</title>
<link rel="stylesheet" href="/app.css"><script src="/app.js"></script>
<script src="/_catsco/runtime/annotations-v1.js" data-catsco-parent-origins='["${hostOrigin}"]'></script></head><body>
<div class="card" id="srgb"></div><div class="card" id="mix"></div><div class="card" id="oklab"></div><div class="card" id="oklch"></div><div class="card" id="gradient"></div>
<div class="private" id="sensitive" data-catsco-annotation-sensitive>private fixture text</div>
<input class="private" id="input" value="fixture-input-secret">
<div class="private" id="shadow"></div><div class="private" id="preserved-shadow"></div><div class="private" id="editable" contenteditable="true">private fixture draft</div>
${targetHTML}<div id="pseudo"></div>
<div id="flow"><div id="scaled-flow-shadow"></div><div id="flow-sibling"></div></div>
</body></html>`;
const nestedAppHTML = appHTML.slice(0, appHTML.indexOf('<body>')) + `<body>
<nav style="height:48px;background:#234;color:white">Workbench / Orders</nav>
<iframe id="panel" title="Orders" src="/orders" style="display:block;position:relative;z-index:1;border:0;width:100%;height:252px"></iframe>
<div class="overlay" style="position:absolute;left:252px;top:168px;width:80px;height:48px"></div>
</body></html>`;
const budgetAppHTML = nestedAppHTML.replace('/orders"', '/orders?budget"').replace('width:100%', 'width:500px')
  .replace('</body>', '<iframe id="summary" src="/summary" style="position:absolute;top:48px;left:500px;width:140px;height:252px;border:0"></iframe></body>');
const overflowAppHTML = appHTML.slice(0, appHTML.indexOf('<body>')) + `<body>
<div class="panel" style="position:absolute;left:130px;top:112px;width:100px;height:50px">
  <iframe id="panel" title="Red tile" src="/red-tile" style="display:block;border:0;width:100px;height:100px"></iframe>
</div></body></html>`;
const ordersHTML = `<!doctype html><style>
body{margin:0;height:700px;background:white}
#calendar{position:absolute;top:220px;left:96px;width:200px;height:112px;background:#369;color:white}
input{position:absolute;top:236px;left:340px;width:120px;height:48px;background:magenta}
</style><div hidden id="calendar">December</div><input value="fixture-input-secret">`;
const appCSS = `body{margin:0;background:white;font:16px sans-serif}
.panel:has(> iframe){overflow:hidden}
iframe + .overlay{z-index:2}
body:has(> iframe) > .overlay{background:#fc0}
.card{position:absolute;width:100px;height:60px;top:20px;box-sizing:border-box}
#srgb{left:20px;background:color(srgb 0.2 0.4 0.6)}
#mix{left:140px;background:color-mix(in srgb,rgb(0 255 0) 50%,rgb(0 0 255))}
#oklab{left:260px;background:oklab(0.7 0.08 0.06)}
#oklch{left:380px;background:oklch(70% 0.12 150)}
#gradient{left:500px;background:linear-gradient(90deg,color(srgb 1 0 0),oklch(70% 0.12 150));box-shadow:0 0 5px oklab(0.7 0.08 0.06)}
.private{position:absolute;top:120px;width:100px;height:60px;box-sizing:border-box;border:0;background:magenta;color:black}
#sensitive{left:20px} #sensitive:before{content:'private';color:color(srgb 1 0 0)}
#input{left:140px} #shadow{left:260px;background:white} #preserved-shadow{left:140px;top:200px} #editable{left:380px}
#target{left:500px;top:120px;border:0;background:color(srgb 0.2 0.4 0.6);color:white}
#target span{display:block;width:44px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#annotation-context{position:absolute;top:222px;left:500px}
#annotation-context span{display:block;width:80px;height:16px;line-height:16px;overflow:hidden}
#target .scaled-clip,#annotation-context .scaled-clip{width:150px;height:20px;line-height:20px;overflow:hidden;white-space:nowrap}
#target .scaled-clip,.scaled-context{transform:scale(.5);transform-origin:top left}
#pseudo{position:absolute;top:200px;left:20px;width:100px;height:60px}
#flow{position:absolute;top:190px;left:260px;width:100px}
#scaled-flow-shadow{height:52px;transform:scale(.5);transform-origin:top left}
#flow-sibling{height:24px;background:#197a38}
#pseudo:before{content:'probe';display:block;width:100px;height:60px;background:color(srgb 0.6 0.2 0.4);color:oklch(90% 0.01 100)}`;
const appJS = `window.html2canvas = window.appRendererSentinel = { marker: 'app-owned' };
window.addEventListener('DOMContentLoaded', () => {
  const panel=document.querySelector('#panel');
  if (panel) {
    if(!panel.closest('.panel')) window.addEventListener('load',()=>panel.contentWindow.scrollTo(0,160));
    return;
  }
  const shadow = document.querySelector('#shadow').attachShadow({mode:'open'});
  shadow.innerHTML = '<div data-catsco-annotation-sensitive style="height:60px;background:magenta"><input value="shadow-fixture-secret"></div>';
  const preserved=document.querySelector('#preserved-shadow').attachShadow({mode:'open',clonable:true});
  preserved.innerHTML = '<div style="height:60px;background:magenta"><input value="preserved-shadow-secret"></div>';
  const scaled=document.querySelector('#scaled-flow-shadow').attachShadow({mode:'open'});
  scaled.innerHTML = '<div style="height:52px;background:magenta">private</div>';
});
window.addEventListener('message', event => {
  if(event.origin !== ${JSON.stringify(hostOrigin)} || event.source !== parent) return;
  const panel = document.querySelector('#panel')?.contentWindow;
  if (panel && event.data?.type === 'fixture.capture') {
    // Reloading the iframe URL loses both the open calendar and the scroll offset.
    const calendar=panel.document.querySelector('#calendar');
    if(calendar) calendar.hidden=false;
    for (const [type,clientX,clientY] of [['mousedown',80,88],['mousemove',540,240],['mouseup',540,240]]) {
      document.elementFromPoint(clientX,clientY).dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX,clientY}));
    }
    return;
  }
  if(event.data?.type === 'fixture.capture') {
    const target=document.querySelector('#target'),rect=target.getBoundingClientRect();
    for(const type of ['mousedown','mouseup','click']) target.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:rect.left+10,clientY:rect.top+10}));
    return;
  }
  if(event.data?.type !== 'fixture.audit.request') return;
  if (panel?.frameElement.closest('.panel')) {
    const tile=panel.frameElement;
    // Measure actual visibility without changing the SDK's pointer-event rules.
    const observer=new IntersectionObserver(([entry])=>{
      observer.disconnect();
      const {boundingClientRect:box,intersectionRect:visible}=entry;
      parent.postMessage({type:'fixture.audit.result',clipped:getComputedStyle(tile.parentElement).overflow==='hidden'
        && box.width===100 && box.height===100 && visible.width===100 && visible.height===50
        && visible.top===box.top && getComputedStyle(panel.document.body).backgroundColor==='rgb(255, 0, 0)'},event.origin);
    },{root:tile.parentElement});
    observer.observe(tile);
    return;
  }
  if (panel) {
    parent.postMessage({type:'fixture.audit.result',scrollY:panel.scrollY,open:!panel.document.querySelector('#calendar').hidden,
      overlayOnTop:document.elementFromPoint(274,185)?.classList.contains('overlay'),
      inputPreserved:panel.document.querySelector('input').value==='fixture-input-secret'},event.origin);
    return;
  }
  const flowSibling=document.querySelector('#flow-sibling').getBoundingClientRect().toJSON();
  parent.postMessage({type:'fixture.audit.result',mode:window.CatsCoAnnotations.create({parentOrigin:${JSON.stringify(hostOrigin)}})?.mode(),globalRestored:window.html2canvas===window.appRendererSentinel,
    flowSibling,
    inputPreserved:document.querySelector('#input').value==='fixture-input-secret',
    shadowPreserved:document.querySelector('#shadow').shadowRoot.querySelector('input').value==='shadow-fixture-secret' && document.querySelector('#preserved-shadow').shadowRoot.querySelector('input').value==='preserved-shadow-secret'},${JSON.stringify(hostOrigin)});
});`;
const hostJS = `import {createGatewayAnnotationHost} from '/gateway-annotations.js';
const frame=document.querySelector('#app');
const binding={frame,url:${JSON.stringify(appOrigin + '/app')}+window.location.search,appId:'modern-css-fixture',agentUid:1};
const status=document.querySelector('#status');
document.querySelector('#run').onclick=()=>frame.contentWindow.postMessage({type:'fixture.capture'},${JSON.stringify(appOrigin)});
window.result={status:'connecting'};
const assert=(condition,message)=>{if(!condition)throw new Error(message)};
const near=(actual,expected)=>actual.slice(0,3).every((v,i)=>Math.abs(v-expected[i])<=8);
const decode=async image=>{const img=new Image();img.src=image.data_url;await img.decode();const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);return {img,ctx};};
let auditResolve;
let tileLoads=0;
const auditApp=()=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('audit timeout')),3000);auditResolve=value=>{clearTimeout(timer);resolve(value)};frame.contentWindow.postMessage({type:'fixture.audit.request'},${JSON.stringify(appOrigin)})});
window.addEventListener('message', event=>{
  if(event.origin===${JSON.stringify(appOrigin)} && event.data?.type==='fixture.tile.loaded') tileLoads++;
  if(event.origin===${JSON.stringify(appOrigin)} && event.source===frame.contentWindow && event.data?.type==='fixture.audit.result') auditResolve?.(event.data);
});
const host=createGatewayAnnotationHost({getBinding:()=>binding,
  onReady(){host.setMode('select');window.result={status:'ready'};status.textContent=new URLSearchParams(location.search).has('nested')?'Click Capture in app':'Click Capture in the frame';},
  async onSelection(selection,page){
    window.result={status:'capturing'};status.textContent='Capturing…';
    try{
      const query=new URLSearchParams(location.search);
      if(query.has('clipped') || query.has('scaled')){
        const marker=query.has('scaled')?'SCALED_':'CLIPPED_';
        assert(!JSON.stringify(selection).includes(marker),'clipped text must be absent from the annotation payload');
        assert(selection.label==='button "Capture"','complete text must remain in the annotation label');
        assert(selection.target.nearby_text?.includes('Visible context'),'complete neighbouring text must remain');
        window.result={status:'passed',selection};
        status.textContent='PASS: annotation payload skips clipped text';
        return;
      }
      const result=await host.captureScreenshot({selectionId:selection.id,page});
      const full=await decode(result.screenshots[0]),crop=await decode(result.screenshots[1]);
      const image=result.screenshots[0];const sx=image.width/640,sy=image.height/300;
      const pixel=(x,y)=>Array.from(full.ctx.getImageData(Math.floor(x*sx),Math.floor(y*sy),1,1).data);
      if(query.has('nested')){
        // Selection starts at (80, 88) with 16 CSS pixels of crop padding.
        const cropped=(x,y)=>Array.from(crop.ctx.getImageData(Math.floor((x-64)*sx),Math.floor((y-72)*sy),1,1).data);
        if(query.has('overflow')){
          const audit=await auditApp();
          assert(audit.clipped,'the live parent must show only the upper half of the red tile');
          assert(tileLoads===1,'red tile loaded '+tileLoads+' times');
          const upper=[pixel(180,137),cropped(180,137)],lower=[pixel(180,187),cropped(180,187)];
          assert(upper.every(rgb=>near(rgb,[255,0,0])),'visible half missing (full / crop): '+upper.join(' / '));
          assert(lower.every(rgb=>near(rgb,[255,255,255])),'clipped half leaked (full / crop): '+lower.join(' / '));
          window.result={status:'passed',audit,tileLoads,upper,lower};
          document.querySelector('#previews').replaceChildren(full.img,crop.img);
          status.textContent='PASS: iframe-dependent parent clipping in both images';
          return;
        }
        assert(selection.kind==='region' && near(pixel(510,24),[34,51,68]),'workbench header and region');
        const checks=[['calendar',176,166,[51,102,153]],['masked input',392,148,[255,255,255]],['parent overlay',274,185,[255,204,0]]];
        if(query.has('budget')) checks.unshift(['second selected frame',518,166,[17,102,68]]);
        for(const [label,x,y,rgb] of checks){
          assert(near(pixel(x,y),rgb),label+' missing in full: '+pixel(x,y));
          assert(near(cropped(x,y),rgb),label+' missing in crop: '+cropped(x,y));
        }
        assert(result.warnings.includes('sensitive-content-masked') && result.warnings.includes('embedded-content')===query.has('budget'),'nested warnings');
        const audit=await auditApp();
        assert(audit.overlayOnTop,'live overlay is not above the frame');
        assert(audit.scrollY===160 && audit.open && audit.inputPreserved,'live orders state was changed');
        window.result={status:'passed',warnings:result.warnings,audit};
        document.querySelector('#previews').replaceChildren(full.img,crop.img);
        status.textContent='PASS: nested calendar, scroll, masking and layering';
        return;
      }
      const samples={srgb:pixel(30,30),mix:pixel(150,30),oklab:pixel(270,30),oklch:pixel(390,30),pseudo:pixel(30,250),
        sensitive:pixel(30,150),input:pixel(150,150),shadow:pixel(270,150),preservedShadow:pixel(150,240),editable:pixel(390,150)};
      for(const [key,expected] of Object.entries({srgb:[51,102,153],mix:[0,128,128],oklab:[212,136,114],oklch:[99,179,118],pseudo:[153,51,102],sensitive:[255,255,255],input:[255,255,255],shadow:[255,255,255],preservedShadow:[255,255,255],editable:[255,255,255]})) assert(near(samples[key],expected),key+' pixels: '+samples[key]);
      const privacyMaxDeviation={};
      for(const [key,x,y] of [['sensitive',22,122],['input',142,122],['shadow',262,122],['editable',382,122],['preservedShadow',142,202]]) {
        const pixels=full.ctx.getImageData(Math.round(x*sx),Math.round(y*sy),Math.round(96*sx),Math.round(56*sy)).data;
        let deviation=0;for(let i=0;i<pixels.length;i+=4) deviation=Math.max(deviation,255-pixels[i],255-pixels[i+1],255-pixels[i+2]);
        privacyMaxDeviation[key]=deviation;assert(deviation<=8,key+' contains unmasked pixels');
      }
      assert(image.width<=2048 && image.height<=2048,'dimension budget');
      assert(crop.img.naturalWidth===result.screenshots[1].width,'decoded crop dimensions');
      assert(result.warnings.includes('sensitive-content-masked') && result.warnings.includes('embedded-content'),'masking warnings');
      const red=pixel(501,135);assert(red[0]>190 && red[1]<100,'red target frame');
      const cropEdge=Array.from(crop.ctx.getImageData(Math.round(17*sx),Math.round(31*sy),1,1).data);
      assert(near(cropEdge,[51,102,153]),'crop must not contain the full-image red frame');
      const audit=await auditApp();
      assert(audit.globalRestored && audit.inputPreserved && audit.shadowPreserved,'original application state');
      const {left:flowX,top:flowY}=audit.flowSibling;
      assert(near(pixel(flowX+6,flowY+4),[25,122,56]),'in-flow sibling must keep its original position');
      assert(near(pixel(flowX+6,flowY-4),[255,255,255]),'in-flow sibling must not move up');
      assert(near(pixel(flowX+6,197),[255,255,255]),'scaled shadow content must be masked');
      window.result={status:'passed',screenshots:result.screenshots.map(({role,width,height,data_url})=>({role,width,height,encodedChars:data_url.length})),samples,privacyMaxDeviation,warnings:result.warnings,audit};
      document.querySelector('#previews').replaceChildren(full.img,crop.img);status.textContent='PASS: modern colors, pseudo-elements, masking, geometry and app global';
    }catch(error){window.result={status:'failed',error:String(error),code:error.code};status.textContent='FAIL: '+error;}
  }
});
window.addEventListener('message',host.handleWindowMessage);
frame.addEventListener('load',()=>host.connect());frame.src=binding.url;
window.addEventListener('pagehide',()=>host.dispose(),{once:true});`;

const inline = new Map([
  ['/', ['text/html', hostHTML]], ['/app', ['text/html', appHTML]],
  ['/app.css', ['text/css', appCSS]], ['/app.js', ['application/javascript', appJS]],
  ['/host.js', ['application/javascript', hostJS]],
  ['/orders', ['text/html', ordersHTML]],
  ['/summary', ['text/html', '<!doctype html><body style="background:#164">']],
  ['/red-tile', ['text/html', '<!doctype html><body style="margin:0;background:red"><script src="/red-tile.js"></script>']],
  ['/red-tile.js', ['application/javascript', `top.postMessage({type:'fixture.tile.loaded'},${JSON.stringify(hostOrigin)})`]],
]);
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, hostOrigin);
    const path = url.pathname;
    const entry = inline.get(path);
    const file = resources.get(path);
    if (req.method !== 'GET' || (!entry && !file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': entry?.[0] || 'application/javascript',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self' ${appOrigin}` });
    let body = entry?.[1] || await readFile(file);
    if (path === '/app' && url.searchParams.has('nested')) {
      body = url.searchParams.has('overflow') ? overflowAppHTML : url.searchParams.has('budget') ? budgetAppHTML : nestedAppHTML;
    }
    if (path === '/orders' && url.searchParams.has('budget')) {
      // At scrollY 160 these seven child frames are visible but below the selected area.
      body += '<div style="position:absolute;top:366px;left:4px">' +
        '<iframe style="width:20px;height:20px;border:0" srcdoc="<p>tile</p>"></iframe>'.repeat(7) + '</div>';
    }
    if (path === '/app' && url.searchParams.has('clipped')) body = body.replace(targetHTML, clippedTargetHTML);
    if (path === '/app' && url.searchParams.has('scaled')) body = body.replace(targetHTML, scaledTargetHTML);
    if (url.searchParams.has('plain')) {
      if (path === '/app') body = body.replace('href="/app.css"', 'href="/app.css?plain"');
      if (path === '/app.css') {
        for (const [modern, rgb] of [
          ['color(srgb 0.2 0.4 0.6)', 'rgb(51 102 153)'],
          ['color-mix(in srgb,rgb(0 255 0) 50%,rgb(0 0 255))', 'rgb(0 128 128)'],
          ['oklab(0.7 0.08 0.06)', 'rgb(212 136 114)'],
          ['oklch(70% 0.12 150)', 'rgb(99 179 118)'],
          ['color(srgb 1 0 0)', 'rgb(255 0 0)'],
          ['color(srgb 0.6 0.2 0.4)', 'rgb(153 51 102)'],
          ['oklch(90% 0.01 100)', 'rgb(225 225 225)'],
        ]) body = body.replaceAll(modern, rgb);
      }
    }
    res.end(body);
  } catch (error) { res.destroy(error); }
});
server.listen(port, '127.0.0.1', () => console.log(`Browser regression: ${hostOrigin}/ (${fileURLToPath(import.meta.url)})`));
