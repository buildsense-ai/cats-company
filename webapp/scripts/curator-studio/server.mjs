// Local-only model adapter for the curator. See README.md for setup.
import http from 'node:http';
import {receive} from './studio-stream.mjs';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';

const port=process.argv.includes('--test')?4271:4270;
const host='127.0.0.1:'+port, origin='http://'+host;
const page=readFileSync(new URL('curator.html',import.meta.url));
const model='gpt-6.1-sol';
let secret=process.env.ANYROUTER_API_KEY?.trim()||'';
delete process.env.ANYROUTER_API_KEY;
delete process.env.DEEPSEEK_API_KEY;
const token=randomBytes(32).toString('hex');
let active=false,compiling=false;
const requests=[];
let state=secret?'configured':'missing';
const status=()=>({model,state});
const reply=(res,code,value)=>{
  if(res.destroyed||res.writableEnded)return;
  if(res.headersSent){res.end(JSON.stringify(value)+'\n');return}
  res.statusCode=code;
  res.setHeader('Content-Type','application/json;charset=utf-8');
  res.end(JSON.stringify(value));
};
const fail=(res,code,error)=>reply(res,code,{error});
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; object-src 'none'; connect-src 'self'; frame-src 'self' about:; worker-src blob:; frame-ancestors 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'");
  if(req.headers.host!==host)return fail(res,403,'请用本机地址打开。');
  const route=req.url.split('?')[0];
  if(req.method==='GET'&&(route==='/'||route==='/index.html')){
    res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(page);
  }
  if(req.method==='GET'&&route==='/local/status'&&req.headers['x-curator']==='local'){
    return reply(res,200,{...status(),token});
  }
  if(req.method!=='POST'||!['/local/session','/local/talk','/local/compile'].includes(route))return fail(res,404,'找不到这个页面。');
  if(req.headers.origin!==origin||req.headers['x-curator']!==token||
    !/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return fail(res,403,'请刷新策展页后重试。');
  let input;
  try{
    const chunks=[];let length=0;
    for await(const part of req){
      length+=part.length;
      if(length>(route==='/local/compile'?3600000:105000))return fail(res,413,'请精简内容后重试。');
      chunks.push(part);
    }
    input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!input||typeof input!=='object')throw Error();
  }catch{return fail(res,400,'请求格式有误。')}
  if(route==='/local/compile'){
    if(compiling)return fail(res,409,'还有组件正在编译，请稍等片刻。');
    compiling=true;
    const controller=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)controller.abort()});
    try{
      const {compilePart}=await import('./react-tools/compiler.mjs');
      const output=await compilePart(input,controller.signal);
      return reply(res,200,output);
    }catch(e){
      return fail(res,422,e.code==='ERR_MODULE_NOT_FOUND'?'缺少本地编译工具，请检查 react-tools 文件夹。':e.message.slice(0,320));
    }finally{compiling=false}
  }
  if(active)return fail(res,409,'上一条还在生成中，请稍等片刻。');
  if(route==='/local/session'){
    if(typeof input.key!=='string'||(input.key!==''&&!/^[\x21-\x7e]{12,512}$/.test(input.key)))return fail(res,400,'请检查密钥格式。');
    secret=input.key;state=secret?'configured':'missing';return reply(res,200,status());
  }
  if(!secret)return fail(res,401,'还没有连接 AnyRouter。点页面上方的「连接模型」，填入密钥再试。');
  const {prompt,question}=input;
  if(typeof prompt!=='string'||!prompt.startsWith('你是晴间造物库的小巴')||Buffer.byteLength(prompt)>64000||
    typeof question!=='string'||Buffer.byteLength(question)>8000||!question.trim())return fail(res,400,'请精简策展内容后重试。');
  const studio=prompt.startsWith('你是晴间造物库的小巴，负责自由策展');
  const stream=studio&&input.stream===true;
  const progress=value=>{if(stream&&!res.destroyed)res.write(JSON.stringify({progress:value})+'\n')};
  const now=Date.now();
  while(requests.length&&now-requests[0]>60000)requests.shift();
  if(requests.length>=12)return fail(res,429,'这分钟发送的请求太多，请稍后再试。');
  requests.push(now);
  active=true;
  if(stream){
    res.setHeader('Content-Type','application/x-ndjson;charset=utf-8');
    progress({phase:'connect'});
  }
  const ctl=new AbortController();
  const timer=setTimeout(()=>ctl.abort(),studio?175000:57500);
  res.on('close',()=>{if(!res.writableEnded)ctl.abort()});
  try{
    const upstream=await fetch('https://anyrouter.top/v1/responses',{
      method:'POST',redirect:'error',signal:ctl.signal,
      headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
      body:JSON.stringify({model,input:question,instructions:prompt,reasoning:{effort:'low'},max_output_tokens:studio?8000:2400,stream,store:false}),
    });
    if(!upstream.ok){
      await upstream.body?.cancel();
      if([401,403].includes(upstream.status)){
        state='rejected';return fail(res,401,'AnyRouter 拒绝了当前密钥。请点页面上方的「连接模型」更新。');
      }
      if(upstream.status===402)return fail(res,402,'AnyRouter 可用额度不足，请检查账户余额。');
      if(upstream.status===429)return fail(res,429,'AnyRouter 当前并发或额度受限，请稍等片刻再发送。');
      if(upstream.status===503)return fail(res,503,'AnyRouter 暂时没有可用的模型通道，画布未改动。请稍后再发。');
      return fail(res,502,'模型请求未成功（HTTP '+upstream.status+'）。请稍后再试。');
    }
    progress({phase:'connected'});
    const {result,answer}=await receive(upstream,progress);
    if(!answer||result.status==='incomplete'||answer.length>(studio?48000:16000))return fail(res,502,'模型没有完整回复，请缩短要求后再试。');
    state='ready';
    return reply(res,200,{answer,model,usage:result.usage?.output_tokens});
  }catch(err){
    if(err.message==='incomplete')return fail(res,502,'生成中断，没有收到完整内容。原版已保留。');
    return fail(res,502,ctl.signal.aborted?'等待模型回复超时，请稍后重试。':'暂时无法连接 AnyRouter，请检查网络后重试。');
  }finally{active=false;clearTimeout(timer)}
});
server.on('error',err=>{
  console.error(err.code==='EADDRINUSE'?'Port in use. Stop the previous preview first.':'Unable to start the local preview.');
  process.exitCode=1;
});
server.listen(port,'127.0.0.1',()=>console.log('Qingjian curator at '+origin+'/?studio=react'));
