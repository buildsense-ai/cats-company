import {test,expect} from 'vitest';
import {designRequest,parseDesign,validPage} from './free-design';
import {exhibitionFile} from './free-reader';

const sample={title:'雨夜',css:'.lamp{color:navy}',html:'<button data-act="lamp">开关</button>',js:'function act(){}'};
const full='灯亮了。\n<<<TITLE>>>\n雨夜\n<<<CSS>>>\n'+sample.css+'\n<<<HTML>>>\n'+sample.html+'\n<<<JS>>>\n'+sample.js+'\n<<<END>>>';
const patch=(key,from,to)=>['<<<FIND:'+key+'>>>',from,'<<<WITH>>>',to,'<<<END>>>'].join('\n');

test('accepts a discussion without replacing the current scene and parses a full scene',()=>{
  expect(parseDesign('试试雨夜。',sample)).toEqual({reply:'试试雨夜。'});
  expect(parseDesign(full.replaceAll('\n','\r\n'))).toEqual({page:sample,reply:'灯亮了。'});
});
test('applies a sequence of targeted changes without mutating the original',()=>{
  const {page}=parseDesign([patch('css','navy','blue'),patch('html','开关','切换天气'),patch('title','雨夜','晴夜')].join('\n'),sample);
  expect(page).toEqual({...sample,css:'.lamp{color:blue}',html:sample.html.replace('开关','切换天气'),title:'晴夜'});
  expect(sample.css).toBe('.lamp{color:navy}');
});
test('rejects partial, oversized, missing and ambiguous edits',()=>{
  for(const reply of ['',full.slice(0,-6),patch('css','red','blue'),patch('html','button','foo'),patch('title','雨夜','清晨')+'\n<<<FIND:css>>>']){
    expect(()=>parseDesign(reply,sample)).toThrow();
  }
  expect(validPage({...sample,html:'云'.repeat(16000)})).toBe(false);
  expect(sample.title).toBe('雨夜');
});
test('the model sees scene and asset IDs without original images, private metadata or app code',()=>{
  const {prompt,question}=designRequest({text:'改门贴',works:[{seq:3,title:'照片',source:'SECRET_SOURCE',cover:'PRIVATE_PHOTO'}],assets:[{id:'pic2',src:'PRIVATE_PHOTO'}],page:{...sample,admin:'SECRET_ADMIN'},history:[{error:true,text:'SECRET_ERROR'}]});
  expect(prompt).toContain('pic2');
  expect(prompt).toContain('照片');
  expect(prompt+question).not.toMatch(/SECRET_|PRIVATE_PHOTO/);
});
test('standalone file embeds just the current scene, linked assets and public work fields',()=>{
  const file=exhibitionFile({page:{...sample,html:'<!-- <img data-asset="pic1"> --><img data-asset="pic2">',title:'</script><script>bad()'},assets:[{id:'pic1',src:'UNUSED_PHOTO'},{id:'pic2',src:'LINKED_PHOTO'}],items:[{seq:8,admin:'PRIVATE_NOTE'}],history:'PRIVATE_HISTORY'});
  expect(file).toContain('LINKED_PHOTO');
  expect(file).not.toMatch(/UNUSED_PHOTO|PRIVATE_|<script>bad/);
  expect(file).toContain('sandbox="allow-scripts allow-downloads"');
});
