import {test} from 'node:test';
import assert from 'node:assert/strict';
import {receive,measure} from './studio-stream.mjs';

function parts(...lines){
 const payload=new TextEncoder().encode(lines.map(l=>'data: '+JSON.stringify(l)+'\r\n\r\n').join(''));
 const body=new ReadableStream({start(c){
  for(let n=0;n<payload.length;n+=5)c.enqueue(payload.slice(n,n+5));
  c.close();
 }});
 return new Response(body,{headers:{'Content-Type':'text/event-stream;charset=utf-8'}});
}
const delta=text=>({type:'response.output_text.delta',delta:text});
test('split UTF-8 chunks and progress phases only follow public text',async()=>{
 const states=[];
 const response=parts({type:'response.reasoning_summary_text.delta',delta:'ignored'},delta('新展览\n<<<TITLE>>>\n雨\n'),delta('<<<CSS>>>\n.abc{}\n'),delta('<<<HTML>>>\n'),delta('<<<JS>>>\n'),{type:'response.completed',response:{status:'completed'}});
 const {answer}=await receive(response,x=>states.push(x.phase));
 assert.deepEqual(states,['title','css','html','js']);
 assert.ok(answer.includes('新展览')&&!answer.includes('ignored'));
 assert.equal(measure('局部\n<<<FIND:css>>>').phase,'patch');
});
test('rejects incomplete, failed and disconnected responses',async()=>{
 for(const status of ['response.failed','response.incomplete','error','unknown']){
   await assert.rejects(receive(parts(delta('partial'),{type:status}),()=>{}),/incomplete/);
 }
});
test('supports buffered replies and canonical completed output without duplicating text',async()=>{
 const result={status:'completed',output:[{type:'message',content:[{type:'output_text',text:'果汁店'}]}]};
 for(const input of [Response.json(result),parts(delta('果汁'),{type:'response.completed',response:result})]){
   assert.equal((await receive(input,()=>{})).answer,'果汁店');
 }
});
