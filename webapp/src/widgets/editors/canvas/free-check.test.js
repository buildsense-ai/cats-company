import {test,expect,vi} from 'vitest';
import EmblaCarousel from 'embla-carousel';
import {mountEffects} from './free-effects';
import {generateScene,checkRequired} from './free-check';
import {readPart,usedParts} from './free-parts';
import {exhibitionFile,readerDocument} from './free-reader';
import {designRequest} from './free-design';

const old={title:'旧场景',html:'<main>旧的展览</main>',css:'main{color:green}',js:'function act(){}'};
const complete=html=>({answer:['已完成','<<<TITLE>>>','春天','<<<CSS>>>','main{color:red}','<<<HTML>>>',html,'<<<JS>>>','function act(){}','<<<END>>>'].join('\n')});
const args=()=>({
  request:{page:old,works:[],effects:['ink'],text:'画一圈手绘框'},
  generate:vi.fn(async()=>complete('<main data-fx="ink">画廊</main>')),
  inspect:vi.fn(async()=>{}),signal:new AbortController().signal,progress:vi.fn(),items:[]
});

test('preview checks run in order and report actual sizes before accepting the page',async()=>{
  const opts=args();
  const result=await generateScene(opts);
  expect(result.page.title).toBe('春天');
  expect(opts.inspect.mock.calls.map(([,w])=>w)).toEqual([940,360]);
  expect(opts.generate).toHaveBeenCalledTimes(1);
  expect(result.corrected).toBe(false);
});

test('a mobile-only problem repairs the candidate, then retests both sizes',async()=>{
  const opts=args();
  opts.inspect.mockResolvedValueOnce().mockRejectedValueOnce(Error('横向溢出'));
  const plan=await generateScene(opts);
  expect(opts.generate).toHaveBeenCalledTimes(2);
  expect(opts.generate.mock.calls[1][0]).toContain('横向溢出');
  expect(opts.generate.mock.calls[1][0]).toContain('春天');
  expect(opts.inspect.mock.calls.map(([,w])=>w)).toEqual([940,360,940,360]);
  expect(plan.corrected).toBe(true);
  expect(old.title).toBe('旧场景');
});

test('failed render or omitted library can request one repair at most, and can opt out',async()=>{
  for(const autoFix of [true,false]){
    const opts=args();
    opts.generate.mockResolvedValue(complete('<main>缺少组件</main>'));
    await expect(generateScene({...opts,autoFix})).rejects.toThrow('指定组件');
    expect(opts.generate).toHaveBeenCalledTimes(autoFix?2:1);
    expect(opts.inspect).not.toHaveBeenCalled();
  }
});

test('network errors, cancellation and design conversations never charge for another pass',async()=>{
  const opts=args();
  opts.generate.mockRejectedValueOnce(Error('busy'));
  await expect(generateScene(opts)).rejects.toThrow('busy');
  expect(opts.generate).toHaveBeenCalledTimes(1);
  const ac=new AbortController();
  opts.inspect.mockImplementationOnce(()=>ac.abort());
  await expect(generateScene({...opts,signal:ac.signal})).rejects.toMatchObject({name:'AbortError'});
  expect(opts.generate).toHaveBeenCalledTimes(2);
  opts.generate.mockResolvedValueOnce({answer:'可以考虑展厅动线。'});
  expect(await generateScene(opts)).toEqual({reply:'可以考虑展厅动线。'});
  expect(opts.generate).toHaveBeenCalledTimes(3);
});

test('export includes only selected library builds, license text and used snippets',()=>{
  const page={...old,html:'<main data-fx="ink tilt"><div data-part="part2"></div></main>'};
  const parts=[readPart('<b>UNUSED_LOCAL</b>','part1'),readPart('<style>b{color:green}</style><b>PRIVATE_LOCAL</b>','part2')];
  const reader=readerDocument(page);
  expect(reader).toContain('data-lib="ink"');
  expect(reader).toContain('data-lib="tilt"');
  expect(reader).not.toContain('data-lib="gallery"');
  expect(reader).toContain('Permission is hereby granted');
  const exported=exhibitionFile({page,items:[],assets:[],parts});
  expect(exported).toContain('PRIVATE_LOCAL');
  expect(exported).not.toContain('UNUSED_LOCAL');
  const {prompt}=designRequest({page,parts,text:'在标题加标签',works:[]});
  expect(prompt).not.toContain('PRIVATE_LOCAL');
  expect(usedParts(page.html,parts)).toEqual([parts[1]]);
  expect(()=>checkRequired(page,['ink','tilt','part2'])).not.toThrow();
  expect(()=>checkRequired(page,['gallery'])).toThrow();
});

test('snippets reject active code, links and remote content',()=>{
  for(const raw of ['<script>alert()</script>','<img src="https://invalid.test/p.png">','<b onclick="x()">x</b>','<iframe></iframe>','<style>@import "x";</style><p>hi</p>','<svg><use href="remote"/></svg>']){
    expect(()=>readPart(raw,'x')).toThrow();
  }
  expect(readPart('<svg viewBox="0 0 50 50"><circle r="4"/></svg>','part1').html).toContain('circle');
});


test('Embla responds to a horizontal mouse drag over a work button without opening the work',()=>{
  const main=document.createElement('main');
  main.innerHTML='<div data-fx="gallery"><button data-work="4">A</button><button data-work="5">B</button></div>';
  document.body.append(main);
  const noopObserver=class {observe(){} unobserve(){} disconnect(){}};
  let api;
  try{
    vi.stubGlobal('IntersectionObserver',noopObserver);
    vi.stubGlobal('ResizeObserver',noopObserver);
    vi.stubGlobal('matchMedia',()=>({matches:true,addEventListener(){},removeEventListener(){}}));
    vi.stubGlobal('EmblaCarousel',(node,opts)=>(api=EmblaCarousel(node,opts)));
    // jsdom has no layout engine. Each slide fills one 400 px viewport.
    vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype,'offsetParent','get').mockReturnValue(main);
    vi.spyOn(HTMLElement.prototype,'offsetLeft','get').mockImplementation(function(){
      return this.previousElementSibling&&this.parentElement?.style.display==='flex'?400:0;
    });
    mountEffects(main,[],null,null);
    const card=main.querySelector('button');
    const open=vi.fn();
    card.onclick=open;
    const mouse=(name,x)=>card.dispatchEvent(new MouseEvent(name,{button:0,clientX:x,clientY:75,bubbles:true,cancelable:true}));
    expect(api.selectedScrollSnap()).toBe(0);
    mouse('mousedown',355);
    mouse('mousemove',220);
    mouse('mousemove',30);
    mouse('mouseup',30);
    mouse('click',30);
    expect(open).not.toHaveBeenCalled();
    expect(api.selectedScrollSnap()).toBe(1);
    expect(main.querySelector('[aria-live]').textContent).toBe('2 / 2');
  }finally{
    api?.destroy();
    main.remove();
    vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});
