import {test,expect} from 'vitest';
import JSZip from 'jszip';
import {parseProps,reactFiles,insertComponent} from './free-react-files';
import {usedParts} from './free-parts';
import {designRequest} from './free-design';
import {readerDocument,exhibitionFile} from './free-reader';
import {loadScene,saveScene} from './free-storage';

const part={id:'part5',kind:'react',label:'privateLabel',height:360,js:'compiledTest',css:'h1{color:red}',props:{title:'localParameter</script><img>'},sourceFiles:[{name:'draft.tsx',body:'sourceOnly'}]};
const page=insertComponent(null,part,'solo');

test('new components can leave JSON blank and props must be an object',()=>{
  expect(parseProps()).toEqual({});
  expect(parseProps(' ')).toEqual({});
  expect(parseProps('{"title":"春天"}')).toEqual({title:'春天'});
  for(const bad of ['[0]','null','{x','3'])expect(()=>parseProps(bad)).toThrow();
});
test('import preserves relative files, infers entry and ignores generated folders and project settings',async()=>{
  const archive=new JSZip();
  for(const name of ['index.tsx','src/x.css','src/photo.png','node_modules/test/index.js','build/a.js','tsconfig.json','.env','types.d.ts'])archive.file('gallery/'+name,'hello');
  const bytes=await archive.generateAsync({type:'uint8array'});
  const parsed=await reactFiles([{name:'library.zip',size:bytes.length,arrayBuffer:async()=>bytes}]);
  expect(parsed.entry).toBe('index.tsx');
  expect(parsed.files.map(f=>f.name)).toEqual(['index.tsx','src/x.css','src/photo.png']);
  expect(parsed.files[2].body).toBe('aGVsbG8=');
  await expect(reactFiles([{name:'library.zip',size:6000001}])).rejects.toThrow(/6 MB/);
  await expect(reactFiles([])).rejects.toThrow(/入口/);
});
test('add before, after and as a new exhibit without mutating the previous version',()=>{
  const first={...page,html:'<b>existing</b>'};
  expect(insertComponent(first,part,'after').html.startsWith(first.html)).toBe(true);
  expect(insertComponent(first,part,'before').html.endsWith(first.html)).toBe(true);
  expect(insertComponent(first,part,'solo')).toEqual(page);
  expect(first.html).toBe('<b>existing</b>');
});
test('the model sees the handle, type and size but no private code, labels or settings',()=>{
  const prompt=JSON.stringify(designRequest({works:[],text:'放到最上面',parts:[part]}));
  expect(prompt).toContain('part5');
  expect(prompt).toContain('360');
  expect(prompt).not.toMatch(/localParameter|privateLabel|sourceOnly|compiledTest/);
});
test('export includes only linked runtime assets and escapes user text',()=>{
  const parts=[part,{...part,id:'part6',js:'unusedBundle'}];
  expect(usedParts(page.html,parts)).toHaveLength(1);
  const file=exhibitionFile({page,parts,assets:[],items:[]});
  expect(file).toContain('compiledTest');
  expect(file).toContain('localParameter');
  expect(file).not.toMatch(/sourceOnly|unusedBundle|localParameter<\/script>/);
  expect(readerDocument(page)).toContain('frame-src about:');
  expect(file).not.toContain('allow-same-origin');
});
test('legacy drafts remain readable without a database',async()=>{
  const doc={parts:[],versions:[{page}]};
  await saveScene('test-draft',doc);
  expect(await loadScene('test-draft')).toEqual(doc);
  localStorage.removeItem('test-draft');
});
