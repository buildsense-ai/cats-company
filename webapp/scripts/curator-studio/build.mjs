import {build} from 'vite';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {compilePart,stopCompiler} from './react-tools/compiler.mjs';

const file=path=>fileURLToPath(new URL(path,import.meta.url));
const read=path=>readFileSync(file(path),'utf8');
async function buildSample(){
  const entry='ColorPress.tsx';
  const files=[{name:entry,body:read('../../src/widgets/editors/canvas/react-sample.tsx')}];
  try{
    const {js,css}=await compilePart({files,entry,tailwind:true});
    const part={id:'part1',label:'ColorPress',entry,sourceFiles:files,kind:'react',
      tailwind:true,js,css,props:{title:'今日色签'},height:0,exportName:''};
    const page={title:'今日色签',html:'<div data-part="part1"></div>',
      css:'body{margin:0;background:#fff4dc}',js:'function act(){}'};
    return {page,parts:[part],order:[1,2,3],label:'React · 换一张色签，点作品名打开详情'};
  }finally{stopCompiler()}
}
const sample=await buildSample();
// Use a separate build and model adapter. The deployed webapp never imports
// the local server, compiler, runtime, or sample content.
const result=await build({
  root:file('../../'),configFile:false,envFile:false,publicDir:false,
  define:{'process.env.NODE_ENV':'"production"'},
  build:{target:'es2022',write:false,lib:{entry:file('./entry.jsx'),name:'Qingjian',formats:['iife']},minify:true},
  plugins:[{
    name:'local-curator',enforce:'pre',
    resolveId(id,importer){
      if(id==='local:sample')return '\0local:sample';
      if(importer?.endsWith('/canvas/curator-chat.jsx')&&id==='../../../api')return file('./runtime.js');
    },
    load(id){if(id==='\0local:sample')return 'export default '+JSON.stringify(sample)}
  }]
});
const js=(Array.isArray(result)?result[0]:result).output.find(f=>f.type==='chunk').code;
if(!js.includes('/local/status')||js.includes('/api/bots/'))throw Error('Check the local model adapter');
const html=read('template.html').replace('/*ENTRY*/',()=>js.replace(/<\/script/gi,'<\\/script'));
writeFileSync(file('curator.html'),html);
