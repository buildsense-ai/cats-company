import JSZip from 'jszip';

const limit=2600000;
const textRE=/\.(tsx?|jsx?|mjs|css|json)$/i;
const validRE=/\.(tsx?|jsx?|mjs|css|json|png|webp|jpe?g|svg|gif|woff2?)$/i;
const ignored=/(^|\/)(?:node_modules|__MACOSX|dist|build|coverage|\.[^/]+|package-lock\.json|tsconfig\.json|[^/]+\.config\.\w+|[^/]+\.d\.ts)(\/|$)/i;
export const entryRE=/\.(tsx?|jsx?|mjs)$/i;
export const previewPage=id=>({title:'React 组件',html:'<div data-part="'+id+'"></div>',css:'body{margin:0;background:transparent}',js:'function act(){}'});
export function parseProps(raw=''){
  let data;
  try{data=JSON.parse(raw.trim()||'{}')}catch{throw Error('组件参数需要有效的 JSON，例如 {"title":"夏天"}。')}
  if(!data||Array.isArray(data)||typeof data!=='object')throw Error('组件参数请填写一个 JSON 对象。');
  return data;
}
function asText(bytes,name){
  if(textRE.test(name))return new TextDecoder().decode(bytes);
  let bin='';
  for(let i=0;i<bytes.length;i+=8192)bin+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(bin);
}
function fromZip(item,max){
  return new Promise((resolve,reject)=>{
    let size=0;
    const chunks=[],reader=item.internalStream('uint8array');
    reader.on('data',bytes=>{
      size+=bytes.length;
      if(size>max){reader.pause();reject(Error('文件解压后太大，请仅选择需要的组件。'));return}
      chunks.push(bytes);
    }).on('error',reject).on('end',()=>{
      const bytes=new Uint8Array(size);let i=0;
      for(const chunk of chunks){bytes.set(chunk,i);i+=chunk.length}
      resolve(bytes);
    }).resume();
  });
}
export async function reactFiles(input){
  if(input.some(f=>f.size>6000000))throw Error('请使用不超过 6 MB 的源文件压缩包。');
  const files=[];
  let total=0;
  async function add(name,load){
    if(ignored.test(name)||!validRE.test(name))return;
    if(files.length>=100)throw Error('请精简到 100 个文件以内。');
    const bytes=await load(limit-total);
    total+=bytes.length;
    if(total>limit)throw Error('请控制组件和素材总大小在 2.6 MB 以内。');
    files.push({name,body:asText(bytes,name)});
  }
  for(const file of input){
    if(/\.zip$/i.test(file.name)){
      const archive=await JSZip.loadAsync(await file.arrayBuffer());
      for(const item of Object.values(archive.files)){
        if(item.dir)continue;
        await add(item.name,max=>fromZip(item,max));
      }
    }else await add(file.webkitRelativePath||file.name,async()=>new Uint8Array(await file.arrayBuffer()));
  }
  while(files.length&&files.every(f=>f.name.startsWith(files[0].name.split('/')[0]+'/'))){
    for(const file of files)file.name=file.name.slice(file.name.indexOf('/')+1);
  }
  const entries=files.filter(f=>entryRE.test(f.name)).sort((a,b)=>a.name.length-b.name.length);
  if(!entries.length)throw Error('找不到组件入口，请上传 JSX、TSX、JS 或 TS 文件。');
  const entry=(entries.find(f=>/(^|\/)(app|index|component)\.[jt]sx?$/i.test(f.name))||entries[0]).name;
  return {entry,files};
}
export function insertComponent(page,part,position){
  const scene=previewPage(part.id);
  if(!page||position==='solo')return {...scene,title:part.label};
  const node='<div style="position:relative;width:100%;min-width:0;isolation:isolate" data-part="'+part.id+'"></div>';
  return {...page,html:position==='after'?page.html+'\n'+node:node+'\n'+page.html};
}
