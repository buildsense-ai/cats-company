// A compiled component and its source can exceed the Web Storage quota.
// Keep the old key as a pointer, so opening an old draft needs no migration.
function store(key,doc){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('qingjian-curator-scenes',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('drafts');
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(Error('请关闭其他旧版策展窗口后再试。'));
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction('drafts',doc?'readwrite':'readonly');
      const drafts=tx.objectStore('drafts');
      const action=doc?drafts.put(doc,key):drafts.get(key);
      tx.oncomplete=()=>{db.close();resolve(action.result)};
      tx.onabort=()=>{db.close();reject(tx.error)};
    };
  });
}
export async function loadScene(key){
  const state=JSON.parse(localStorage.getItem(key));
  if(!state?.indexed)return state;
  const result=await store(key);
  if(!result)throw Error('没有找到保存在本机的组件。');
  return result;
}
export async function saveScene(key,doc){
  if(doc.parts?.some(part=>part.kind==='react')&&globalThis.indexedDB){
    await store(key,doc);
    localStorage.setItem(key,JSON.stringify({indexed:true}));
  }else localStorage.setItem(key,JSON.stringify(doc));
}
