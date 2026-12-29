import esbuild from 'esbuild-wasm';
import {compile} from 'tailwindcss';
import {readFileSync,existsSync,realpathSync,mkdirSync,writeFileSync,statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const home=fileURLToPath(new URL('.',import.meta.url));
const core=path.join(home,'node_modules');
const pkgs=new Set(Object.keys(JSON.parse(readFileSync(path.join(home,'package.json'))).dependencies));
pkgs.delete('esbuild-wasm');
const loaders={js:'jsx',jsx:'jsx',tsx:'tsx',ts:'ts',mjs:'js',cjs:'js',css:'css',json:'json',svg:'dataurl',png:'dataurl',webp:'dataurl',jpg:'dataurl',jpeg:'dataurl',gif:'dataurl',woff2:'dataurl',woff:'dataurl'};
const ext=name=>name.split('.').at(-1).toLowerCase();
const inside=(base,name)=>{const rel=path.relative(base,name);return !!rel&&!rel.startsWith('..')&&!path.isAbsolute(rel)};
const noPath=s=>!s||s.length>200||/[:\\\0?#]/.test(s)||/^(\/|\.{1,2}\/)/.test(s)||s.split('/').some(t=>['','..','.','node_modules','.git'].includes(t));
const virtual=(files,name)=>[name,...['.tsx','.jsx','.js','.ts','.mjs','.css','.json','/index.tsx','/index.jsx','/index.ts','/index.js'].map(x=>name+x)].find(k=>files.has(k));

async function installPackages(names,signal){
  const hash=createHash('sha256').update(JSON.stringify(names)).digest('hex').slice(0,24);
  const dir=path.join(home,'cache',hash);
  const marker=path.join(dir,'.ready');
  if(!existsSync(marker)){
    mkdirSync(dir,{recursive:true});
    writeFileSync(path.join(dir,'package.json'),'{"name":"exhibition-deps","private":true,"version":"1.0.0"}');
    const flags=['install','--ignore-scripts','--no-audit','--no-fund','--no-bin-links','--legacy-peer-deps','--omit=dev','--fetch-retries=1','--fetch-timeout=30000','--registry=https://registry.npmjs.org/','--cache',path.join(home,'cache','npm'),'--',...names];
    const cli=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(path|windir|systemroot|temp|tmp|lang|https?_proxy|no_proxy)$/i.test(key)));
    env.HOME=dir;env.USERPROFILE=dir;env.npm_config_userconfig=path.join(dir,'.npmrc');
    try{
      const node=existsSync(cli);
      await promisify(execFile)(node?process.execPath:'npm',node?[cli,...flags]:flags,{env,cwd:dir,timeout:85000,windowsHide:true,signal});
    }catch{throw Error('无法获取 '+names.join('、')+'。请检查包名、网络和 npm 是否可用。')}
    writeFileSync(marker,'ok');
  }
  return path.join(dir,'node_modules');
}

let tw;
async function styles(files){
  if(!tw){
    const css=['theme','preflight'].map(n=>readFileSync(path.join(core,'tailwindcss',n+'.css'),'utf8')).join('\n');
    tw=css+'\n@tailwind utilities;';
  }
  // Each job has an independent candidate set.
  const engine=await compile(tw);
  const tokens=new Set();
  for(const [name,s] of files)if(/\.[jt]sx?$/.test(name)){
    for(const a of s.match(/[^\s"'<>`$={}(),;]+/g)||[]){
      if(a.length<140&&!a.includes('url('))tokens.add(a);
    }
  }
  if(tokens.size>15000)throw Error('组件样式过多，可尝试关闭 Tailwind。');
  return engine.build([...tokens]);
}

function normalize(input){
  if(!Array.isArray(input.files)||!input.files.length||input.files.length>100)throw Error('请选择 1 至 100 个文件。');
  const files=new Map();
  let bytes=0;
  for(const {name,body} of input.files){
    if(typeof name!=='string'||typeof body!=='string'||noPath(name)||!Object.hasOwn(loaders,ext(name))||files.has(name))throw Error('文件名不支持或重复，请检查导入的文件。');
    bytes+=Buffer.byteLength(body);
    if(bytes>2600000)throw Error('单次导入内容不能超过 2.6 MB。');
    files.set(name,body);
  }
  const entry=input.entry;
  if(!files.has(entry)||!/\.(jsx?|tsx?|mjs)$/.test(entry))throw Error('请指定 JSX、TSX、JS 或 TS 入口。');
  let source=files.get(entry);
  if(!/\bexport\s+|module\.exports|exports\./.test(source)){
    const match=[...source.matchAll(/\b(?:function|class|const|let|var)\s+([A-Z][\w$]*)/g)].at(-1);
    if(!match)throw Error('没有找到 React 组件。请导出一个组件，例如 export default function Card()。');
    files.set(entry,source+'\nexport default '+match[1]+';');
  }
  return {entry,files};
}
const startup=String.raw`
import React from 'react';
import {createRoot} from 'react-dom/client';
import * as source from 'exhibition:entry';
const {props,items,send,name}=window.__mount;
delete window.__mount;
const isComponent=v=>typeof v==='function'||(v&&v.$$typeof);
const names=Object.keys(source).filter(k=>k!=='default'&&/^[A-Z]/.test(k)&&isComponent(source[k]));
const Component=name?source[name]:isComponent(source.default)?source.default:source[names[0]];
if(!isComponent(Component))throw Error('没有找到可渲染的组件。请检查导出名称。');
class Boundary extends React.Component{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true}}
  componentDidCatch(e){send('error',String(e.message||'组件渲染异常').slice(0,180))}
  render(){return this.state.failed?null:this.props.children}
}
function View(){
  React.useEffect(()=>{send('ready')},[]);
  return React.createElement(Component,{items,...props,onWork:id=>send('work',Number(id)),onTicket:message=>send('ticket',String(message||'').slice(0,90))});
}
createRoot(document.getElementById('app')).render(React.createElement(Boundary,null,React.createElement(View)));
`;

export async function compilePart(input,signal){
  const {entry,files}=normalize(input);
  const external=new Set(),approved=Array.isArray(input.allowed)?input.allowed:[];
  let manifest={};
  if(files.has('package.json'))try{manifest=JSON.parse(files.get('package.json')).dependencies||{}}catch{throw Error('package.json 格式无效。')}
  let extra;
  let passes=0;
  const plugin={name:'component',setup(ctx){
    ctx.onResolve({filter:/.*/},args=>{
      if(++passes>24000)throw Error('组件依赖过多，请缩小导入范围。');
      const name=args.path;
      if(args.kind==='entry-point')return {path:'start',namespace:'studio'};
      if(args.namespace==='studio'&&name==='exhibition:entry')return {path:entry,namespace:'user'};
      if(args.namespace==='studio'&&name==='exhibition:prelude')return {path:'react',namespace:'studio'};
      if(args.pluginData?.canonical)return;
      if(!['user','studio'].includes(args.namespace)){
        if(path.isAbsolute(name)||/^[a-z]+:/i.test(name))throw Error('组件依赖需要浏览器可用的模块。');
        if(/^react(?:-dom)?(\/|$)/.test(name))return ctx.resolve(name,{kind:args.kind,resolveDir:home,namespace:'file',pluginData:{canonical:true}});
        return;
      }
      if(args.namespace==='user' && (args.kind==='url-token'||args.kind==='import-rule') && !/^(?:[a-z]+:|\/|[@~]\/)/i.test(name)){
        const asset=virtual(files,path.posix.join(path.posix.dirname(args.importer),name));
        if(asset)return {path:asset,namespace:'user'};
        if(args.kind==='url-token')throw Error('缺少本地素材 '+name+'，请和样式文件一起上传。');
      }
      if(/^(?:\.\/|\.\.\/|@\/|~\/)/.test(name)){
        const alias=/^[@~]\//.test(name);
        const base=alias?name.slice(2):path.posix.join(path.posix.dirname(args.importer),name);
        const local=virtual(files,base)||(alias&&virtual(files,'src/'+base));
        if(local)return {path:local,namespace:'user'};
        if(alias&&base==='lib/utils')return {path:'cn',namespace:'studio'};
        throw Error('缺少文件 '+name+'，请把它与入口一起上传。');
      }
      if(name.startsWith('data:')&&args.kind==='url-token'&&/^data:image\/(png|jpeg|gif|webp);base64,/i.test(name))return {path:name,external:true};
      if(noPath(name)||name.startsWith('.')||name.startsWith('-'))throw Error('不支持外部网址或电脑上的路径，请使用包名或相对导入。');
      const pkg=name.split('/').slice(0,name.startsWith('@')?2:1).join('/');
      if(!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(pkg)||pkg.length>140||['fs','child_process','path','process','crypto','os','http','https','net','tls','module','esbuild-wasm'].includes(pkg))throw Error('不支持此浏览器模块 '+pkg);
      let base=home;
      if(!pkgs.has(pkg)){
        const version=Object.hasOwn(manifest,pkg)&&typeof manifest[pkg]==='string'&&/^[~^]?\d+\.\d+\.\d+(-[\w.-]+)?$/.test(manifest[pkg])?'@'+manifest[pkg]:'';
        external.add(pkg+version);
        if(!extra)return {path:pkg,namespace:'pending'};
        base=path.dirname(extra);
      }
      return ctx.resolve(name,{kind:args.kind,resolveDir:base,namespace:'file',pluginData:{canonical:true}});
    });
    ctx.onLoad({filter:/.*/,namespace:'pending'},()=>({contents:'module.exports={}',loader:'js'}));
    ctx.onLoad({filter:/.*/,namespace:'studio'},({path:key})=>({loader:'js',contents:key==='start'?"import 'exhibition:prelude';\n"+startup:key==='react'?"import React from 'react';globalThis.React=React;":"import {clsx} from 'clsx';import {twMerge} from 'tailwind-merge';export function cn(...args){return twMerge(clsx(args))}"}));
    ctx.onLoad({filter:/.*/,namespace:'user'},({path:name})=>{
      let contents=files.get(name);
      const loader=loaders[ext(name)];
      if(loader==='css')contents=contents.replace(/@tailwind\s+[\w-]+\s*;|@import\s+["']tailwindcss["']\s*;/gi,'');
      if(loader==='dataurl')contents=Buffer.from(contents,'base64');
      return {loader:/\.module\.css$/i.test(name)?'local-css':loader,contents};
    });
    ctx.onLoad({filter:/.*/,namespace:'file'},({path:name})=>{
      const abs=realpathSync(name);
      if(!(inside(core,abs)||(extra&&inside(extra,abs)))||statSync(abs).size>8000000)throw Error('依赖文件超出可加载范围。');
      if(!/\.(?:[cm]?js|jsx|ts|tsx|json|css|woff2?|svg|png|gif|jpg|webp)$/i.test(abs))throw Error('不支持这种依赖文件。');
    });
  }};
  const bundle=()=>esbuild.build({absWorkingDir:home,entryPoints:['start'],outfile:'memory.js',bundle:true,write:false,plugins:[plugin],target:'es2020',platform:'browser',format:'iife',loader:{'.svg':'dataurl','.png':'dataurl','.woff2':'dataurl','.woff':'dataurl'},logLevel:'silent',minify:true,legalComments:'inline',jsx:'automatic',tsconfigRaw:{},nodePaths:[core],define:{'process.env.NODE_ENV':'"production"'},treeShaking:true});
  try{
    let result=await bundle();
    if(external.size){
      if(external.size>15)throw Error('一次最多获取 15 个直接依赖。');
      const names=[...external].sort();
      if(!names.every(n=>approved.includes(n)))return {needs:names};
      signal?.throwIfAborted();
      extra=await installPackages(names,signal);
      signal?.throwIfAborted();
      result=await bundle();
    }
    const js=result.outputFiles.find(o=>o.path.endsWith('.js')).text;
    const css=(input.tailwind?await styles(files):'')+'\n'+(result.outputFiles.find(o=>o.path.endsWith('.css'))?.text||'');
    if(Buffer.byteLength(js+css)>3800000)throw Error('组件编译后超过 3.8 MB，请减少图片或依赖。');
    return {js,css,dependencies:[...external]};
  }catch(e){
    const err=e.errors?.[0];
    if(!err)throw e;
    const at=err.location;
    const position=at?.file.startsWith('user:')?at.file.slice(5)+' 第 '+at.line+' 行 · ':'';
    throw Error(position+err.text.replaceAll(home,'').slice(0,260));
  }
}
export function stopCompiler(){esbuild.stop()}
