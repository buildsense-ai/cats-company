import {readerDocument} from './free-reader';
import {designRequest,parseDesign} from './free-design';

export function inspectScene(bundle,width,signal){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const frame=document.createElement('iframe');
    frame.title='检查预览 '+width;
    frame.setAttribute('sandbox','allow-scripts');
    frame.setAttribute('aria-hidden','true');
    frame.setAttribute('inert','');
    frame.style.cssText='position:fixed;top:0;left:-5000px;visibility:hidden;pointer-events:none;border:0;height:640px;width:'+width+'px';
    const channel=new MessageChannel();
    const done=err=>{
      clearTimeout(timeout);channel.port1.close();frame.remove();
      signal.removeEventListener('abort',cancel);
      if(err)reject(err);else resolve();
    };
    const cancel=()=>done(signal.reason);
    const timeout=setTimeout(()=>done(Error('预览启动超时，请简化初始化代码。')),11000);
    signal.addEventListener('abort',cancel,{once:true});
    channel.port1.onmessage=({data})=>{
      if(data?.type==='ready')done();
      if(data?.type==='error')done(new Error(data.value));
    };
    frame.onload=()=>{
      frame.onload=null;
      frame.contentWindow.postMessage({...bundle,check:true},'*',[channel.port2]);
    };
    frame.srcdoc=readerDocument(bundle.page);
    document.body.append(frame);
  });
}

export function checkRequired(page,required){
  const template=document.createElement('template');
  template.innerHTML=page.html;
  for(const id of required){
    const ok=Array.from(template.content.querySelectorAll('[data-part],[data-fx]')).some(el=>
      el.dataset.part===id||el.dataset.fx?.split(/\s+/).includes(id));
    if(!ok)throw Error('画面缺少指定组件 '+id+'，请将它放在可见位置。');
  }
}

// Only commit after both preview sizes boot. Retry once for a design error.
// Transport, authorization and quota failures must never cause a second call.
export async function generateScene({request,generate,items,signal,progress,autoFix=true,inspect=inspectScene}){
  let page=request.page,repair;
  for(let attempt=0;attempt<=1;attempt++){
    signal.throwIfAborted();
    const emit=event=>progress({...event,attempt,repair});
    emit({phase:'connect'});
    const {prompt,question}=designRequest({...request,page,repair});
    const result=await generate(prompt,question,signal,emit);
    signal.throwIfAborted();
    try{
      const plan=parseDesign(result.answer,page);
      if(!plan.page){
        if(attempt)throw Error('模型没有返回可用的修复。');
        return plan;
      }
      page=plan.page;
      checkRequired(page,request.effects||[]);
      const bundle={page,items,assets:request.assets||[],parts:request.parts||[]};
      for(const width of [940,360]){
        emit({phase:'check',width,title:page.title});
        await inspect(bundle,width,signal);
        signal.throwIfAborted();
      }
      return {...plan,corrected:!!attempt};
    }catch(err){
      signal.throwIfAborted();
      if(!autoFix||attempt)throw Error((attempt?'自动修复后仍有问题。':'预览未通过。')+err.message+' 当前画布未改动。');
      repair=err.message.slice(0,260);
    }
  }
}
