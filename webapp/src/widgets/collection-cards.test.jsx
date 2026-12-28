import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, test, vi} from 'vitest';
import {referenceDraft, takeSelection} from '../utils/creation-reference';
import {reviewRequest} from '../utils/creation-review';
import ReviewExhibition from './review-exhibition';

vi.mock('../utils/creation-review',()=>({reviewRequest:vi.fn()}));
vi.mock('./review-desk',()=>({default:()=>null}));
vi.mock('./tide-sky',()=>({TideSky:()=>null}));
const work={seq:41,id:'app:sample',slug:'sample',author:'小米',title:'小猫的日历',category:'生活',brief:'记下每天的小事',version:1,likes:3};
afterEach(()=>{vi.resetAllMocks();sessionStorage.removeItem('qingjian.creation-reference')});

test('one permanent entrance with featured work, byline, likes, details and unsent reference',async()=>{
  const home=document.createElement('div');
  const root=createRoot(home);
  const onIdea=vi.fn();
  reviewRequest.mockImplementation(async op=>op==='gallery'
    ?{items:[work],uid:'85',issue:{title:'好日子',order:[41],subtitle:'每天都有一件好事',template:'standard'}}
    :{url:'https://example.com/sample/'});
  try{
    await act(async()=>root.render(<ReviewExhibition uid={85} onIdea={onIdea}/>));
    const nav=[...home.querySelectorAll('nav button')].map(el=>el.textContent);
    expect(nav).toEqual(['常设展','全部造物']);
    expect(home.querySelectorAll('.qc-piece')).toHaveLength(1);
    const card=home.querySelector('.qc-piece');
    for(const text of ['作者 · 小米','3 人喜欢','更多信息','我也要做'])expect(card.textContent).toContain(text);
    await act(async()=>card.querySelector('.qc-make').click());
    expect(reviewRequest).toHaveBeenCalledWith('open',{seq:41,reference:true});
    expect(onIdea).toHaveBeenCalledOnce();
    expect(onIdea.mock.calls[0][0]).toContain('https://example.com/sample/');
    expect(onIdea.mock.calls[0][0]).not.toContain('代码仓');
  }finally{await act(async()=>root.unmount())}
});

test('only verified public Git references can be included in the draft',async()=>{
  reviewRequest.mockResolvedValue({url:'https://example.org/',repository:'https://example.org/git/art_demo.git',revision:'abc123'});
  const result=await referenceDraft(41);
  expect(result).toContain('https://example.org/git/art_demo.git');
  expect(result).toContain('abc123');
});

test('standalone handoff is single-use, expires, and respects account changes',()=>{
  const save=(uid,at)=>sessionStorage.setItem('qingjian.creation-reference',JSON.stringify({uid,at,seq:41}));
  save('85',Date.now());
  expect(takeSelection(85)).toBe(41);
  expect(takeSelection(85)).toBeUndefined();
  save('85',Date.now());
  expect(takeSelection(2)).toBeUndefined();
  save('',Date.now()-16*60*1000);
  expect(takeSelection(85)).toBeUndefined();
});
