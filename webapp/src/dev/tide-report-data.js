export function datesBefore(now, count) {
  return Array.from({length:count},(_,i)=>{
    const d = new Date(now.getFullYear(),now.getMonth(),now.getDate()-count+1+i);
    return {key:[d.getFullYear(),d.getMonth()+1,d.getDate()].join('-'),
      label:(d.getMonth()+1)+'/'+d.getDate(),date:d};
  });
}

export const models = ['DeepSeek Flash','MiniMax-M3','自备模型'];
export function sampleLedger(today) {
  return datesBefore(today,7).flatMap(({key,label},i)=>{
    const total = [18,42,32,24,50,31,43][i];
    const first = [12,25,18,9,32,14,25][i];
    return [
      [0,'09:15','整理资料',first,3+i],
      [1,'14:30','修改页面',total-first,2+i],
      [2,'19:10','草拟文案',0,2],
    ].map(([model,time,task,points,calls])=>({key,label,time,task,model:models[model],points,calls}));
  });
}

export function summarize(rows) {
  return rows.reduce((sum,row)=>({points:sum.points+row.points,calls:sum.calls+row.calls}),{points:0,calls:0});
}
