// Project the public answer only. Never forward provider metadata or reasoning.
export function measure(answer) {
  const fields=[...answer.matchAll(/<<<(TITLE|HTML|CSS|JS|FIND:\w+|WITH|END)>>>/g)];
  const last=fields.at(-1)?.[1];
  const phase=last?.startsWith('FIND')||last==='WITH'?'patch':last?.toLowerCase()||'answer';
  const title=answer.match(/<<<TITLE>>>\s*([^\n<]{1,40})\n/)?.[1]?.trim();
  return {phase,chars:answer.length,title};
}
function content(result) {
  return result.output?.filter(x=>x.type==='message').flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('\n')||result.output_text;
}
export async function receive(upstream,progress){
  if(!upstream.headers.get('content-type')?.includes('text/event-stream')){
    const result=await upstream.json();
    return {answer:content(result),result};
  }
  const decoder=new TextDecoder();
  let buffer='',answer='',result,done=false,last=0,phase='';
  const handle=line=>{
    if(!line.startsWith('data:'))return;
    const body=line.slice(5).trim();
    if(!body)return;
    if(body==='[DONE]'){done=true;return}
    const event=JSON.parse(body);
    if(['error','response.failed','response.incomplete'].includes(event.type))throw Error('incomplete');
    if(event.type==='response.completed'){result=event.response;done=true;return}
    if(event.type==='response.output_text.delta'&&typeof event.delta==='string'){
      answer+=event.delta;
      if(answer.length>48000)throw Error('incomplete');
      if(Date.now()-last>=280||event.delta.includes('>')){
        const stats=measure(answer);
        if(stats.phase!==phase||Date.now()-last>=280){last=Date.now();phase=stats.phase;progress(stats)}
      }
    }
    if(event.type==='response.output_text.done'&&!answer&&event.text)answer=event.text;
  };
  for await (const chunk of upstream.body){
    buffer+=decoder.decode(chunk,{stream:true});
    if(buffer.length>2e6)throw Error('incomplete');
    const lines=buffer.split('\n');buffer=lines.pop();
    for(const line of lines)handle(line);
    if(done)break;
  }
  if(!done)handle(buffer+decoder.decode());
  if(!done)throw Error('incomplete');
  result=result||{};
  return {answer:content(result)||answer,result};
}
