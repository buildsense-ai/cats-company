import {expect,test} from 'vitest';
import {makeRequest,readPlan} from './curation-chat';
import {sections,currentExhibit,selectedExhibit} from './exhibition';

const entries=[{seq:11,cover:'one'},{seq:12,cover:'two'}];
const show={title:'周末',order:[11,12],intro:'想去哪里',notes:{11:'第一件'},photo:'hen',upload:'private',
  exhibit:{layout:'grid',chapters:{11:'试着走',13:'带走'},features:{13:true}}};
const directions=['gallery','archive','zine'].map(layout=>({layout,title:layout+'展',concept:'从这里开始',paper:'#ffeedd',ink:'#130938',accent:'#cc3322'}));
function answer(body,context){
  return readPlan(JSON.stringify({reply:'收到',...body}),show,entries,context);
}

test('choosing a direction is explicit, and remembered by the next request',()=>{
  const reply=answer({directions,patch:{title:'不要生效'}});
  expect(reply.next).toBeNull();
  const {prompt,question}=makeRequest(show,entries,'desktop',[{role:'assistant',text:'三个方向',directions}],'按上面的第三个做');
  expect(question).toContain('zine展');
  expect(prompt).not.toMatch(/private|带走/);
  expect(()=>answer({directions:[directions[0],directions[0],directions[1]]})).toThrow();
  expect(()=>answer({directions:directions.map(d=>({...d,paper:'red'}))})).toThrow();
});

test('renders a whole direction in one edit without replacing an uploaded photo',()=>{
  const direction=directions[2];
  const full={photo:12,order:[12,11],intro:'走出去',accent:'#cc3322',exhibit:{story:'傍晚五点，关上电脑。',chapters:{12:'第一幕'}}};
  const {next}=answer({patch:full},{direction});
  expect(next.exhibit).toEqual({...full.exhibit,layout:'zine',accent:direction.accent});
  expect(next.title).toBe(direction.title);
  expect(next.upload).toBe('private');
  expect(()=>answer({patch:{intro:'只有导语'}},{direction})).toThrow();
});

test('a local edit cannot change surrounding text, other work ids or layout',()=>{
  const patch={title:'保留',order:[12],notes:{11:'新短评',12:'不能改'},exhibit:{layout:'archive',features:{11:true,12:true}}};
  const {next}=answer({patch},{scope:{work:11}});
  expect(next).toEqual({...show,notes:{11:'新短评'},exhibit:{...show.exhibit,features:{13:true,11:true}}});
  expect(answer({patch},{scope:{layer:'title'}}).next).toEqual({...show,title:'保留'});
  expect(()=>answer({patch},{scope:{layer:'photo'}})).toThrow();
  expect(answer({patch:{story:'到这里坐坐',title:'不动'}},{scope:{layer:'story'}}).next)
    .toEqual({...show,exhibit:{...show.exhibit,story:'到这里坐坐'}});
});

test('rejects unknown exhibit settings, overflowing chapters and unselected ids',()=>{
  for(const exhibit of [{layout:'exec'},{motion:'script'},{material:'url'},{accent:'blue'},{chapters:{42:'恶作剧'}},
    {features:{11:1}},{story:'长'.repeat(241)},{chapters:{11:'长'.repeat(25)}},{code:'<html>'}]){
    expect(()=>answer({patch:{exhibit}})).toThrow();
  }
});

test('sections follow their anchor work and retired exhibits are not published',()=>{
  const e=currentExhibit(show);
  expect(sections(entries,e)).toHaveLength(1);
  const reversed=sections([...entries].reverse(),e);
  expect(reversed).toHaveLength(2);
  expect(reversed[1].heading).toBe('试着走');
  expect(sections(entries,{chapters:{11:'01｜登记今日反应'}})[0].heading).toBe('登记今日反应');
  expect(selectedExhibit(e,[12])).toEqual({...e,chapters:{},features:{}});
});
