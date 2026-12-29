import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {compilePart,stopCompiler} from './compiler.mjs';
import vm from 'node:vm';

const compile=(body,more=[])=>compilePart({entry:'view.tsx',files:[{name:'view.tsx',body},...more]});
after(stopCompiler);

test('JSX with no export, typed named component and multi-file TSX with local CSS',async()=>{
 const implicit=await compile('function Card(){return <b>hello world</b>}');
 assert.ok(implicit.js.includes('hello world'));
 const out=await compile("import {Title} from './title';import './style.css';export function Card(){return <Title value={4}/>}",[
   {name:'title.tsx',body:'export const Title = ({value}:{value:number})=><h1>amount {value}</h1>'},
   {name:'style.css',body:'h1 {color: tomato}'}]);
 assert.ok(out.css.includes('h1'));assert.ok(out.js.includes('amount'));
 new vm.Script(out.js);
});
test('Tailwind, cn alias, framer, icon, library and app aliases compile without invoking any component',async()=>{
 const out=await compilePart({entry:'src/main.tsx',tailwind:true,files:[
   {name:'src/main.tsx',body:"import {cn} from '@/lib/utils';import {Sun} from 'lucide-react';import {motion} from 'framer-motion';import x from '@/data.json';export default function Button(){return <motion.button className={cn('rounded-full bg-red-500')}>{x.title}<Sun/></motion.button>}"},
   {name:'src/data.json',body:'{"title":"Open me"}'}]});
 assert.match(out.css,/\.rounded-full/);
 assert.ok(out.js.includes('Open me'));
 new vm.Script(out.js);
});
test('unlisted dependencies ask for approval before any fetch',async()=>{
 const out=await compile("import {HexColorPicker} from 'react-colorful';export default function A(){return <HexColorPicker/>}",[{name:'package.json',body:'{"dependencies":{"react-colorful":"5.6.1"}}'}]);
 assert.deepEqual(out.needs,['react-colorful@5.6.1']);
});
test('unavailable local files and server imports have readable errors',async()=>{
 await assert.rejects(compile("import Widget from './other';export default Widget"),/缺少文件/);
 for(const path of ['node:fs','http://invalid.test/demo','/local/test','../outside']){
   await assert.rejects(compile('import Widget from '+JSON.stringify(path)+';export default Widget'));
 }
});
test('syntax errors return file and line and do not publish a partial component',async()=>{
 await assert.rejects(compile('export default function Broken(){return <div>}'),/view.tsx 第 1 行/);
});

test('CSS module class names and adjacent font assets are bundled locally',async()=>{
  const {js,css}=await compile("import s from './styles/cards.module.css'; export default function Card(){return <div className={s.card}>OK</div>}",[
    {name:'styles/cards.module.css',body:'@font-face{font-family:custom;src:url(card.woff2)}.card{font-family:custom}'},
    {name:'styles/card.woff2',body:'aGVsbG8='}
  ]);
  assert.match(css,/data:font\/woff2(?:;base64,aGVsbG8=|,hello)/);
  const name=css.match(/\.([\w-]+)\s*\{font-family:custom/);
  assert.ok(name&&js.includes(JSON.stringify(name[1])));
});
