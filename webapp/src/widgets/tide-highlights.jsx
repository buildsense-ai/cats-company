import React from 'react';

const dayNumber = date => Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()) / 86400000;
const dateOf = task => new Date(task.at).toLocaleDateString('zh-CN',{month:'long',day:'numeric'});
const title = task => <q>{task.name || '未命名任务'}</q>;
const periods = ['凌晨','上午','下午','晚上'];

export function yearHighlights(dated) {
  const days = [];
  const periodsCount = [0,0,0,0];
  let start = 0, longest = 0, end = 0, pause = 0, resumed;
  for (const task of dated) {
    const date = new Date(task.at);
    periodsCount[Math.floor(date.getHours()/6)]++;
    const day = dayNumber(date);
    const previous = days.at(-1);
    if (previous?.day === day) {
      previous.tasks.push(task);
      continue;
    }
    const gap = previous ? day - previous.day - 1 : 0;
    if (gap > pause) {
      pause = gap;
      resumed = task;
    }
    if (gap) start = days.length;
    days.push({day,tasks:[task]});
    if (days.length - start > longest) {
      longest = days.length - start;
      end = days.length - 1;
    }
  }
  const chapters = [];
  const busy = days.reduce((best,d) => d.tasks.length > best.length ? d.tasks : best, []);
  if (busy.length > 1) {
    chapters.push(['dusk',dateOf(busy[0]),'这一天，完成了 '+busy.length+' 个任务',
      <>从{title(busy[0])}<br/>到{title(busy.at(-1))}</>,busy[0]]);
  }
  if (longest >= 3) {
    const first = days[end-longest+1].tasks[0];
    const last = days[end].tasks.at(-1);
    chapters.push(['breeze',dateOf(first)+' — '+dateOf(last),<>连续 {longest} 天，<br/>每天都有任务完成</>,
      <>这段日子的最后一笔，<br/>是{title(last)}。</>,last]);
  }
  const high = Math.max(...periodsCount);
  const period = periodsCount.indexOf(high);
  if (days.length >= 3 && high >= 3 && periodsCount.lastIndexOf(high) === period) {
    chapters.push([['night','morning','dusk','evening'][period],'一天里的节奏',
      <>完成记录最多的时段<br/>是{periods[period]}</>,
      <>{dated.length} 个任务里，有 {high} 个在这个时段完成。</>,null,periodsCount]);
  }
  const milestone = [1000,500,365,200,100,50,30,10].find(n => n < dated.length);
  if (milestone) {
    const task = dated[milestone-1];
    chapters.push(['kite',dateOf(task),'第 '+milestone+' 件做完的事',title(task),task]);
  }
  if (pause >= 7 && days.length >= 3 && resumed !== dated.at(-1)) {
    chapters.push(['rain',dateOf(resumed),<>隔了 {pause} 天，<br/>这一页写下了什么？</>,
      <>{title(resumed)}</>,resumed]);
  }
  return chapters;
}

export function PeriodBars({ counts }) {
  const max = Math.max(...counts);
  return <div className="qy-hours">{counts.map((n,i) =>
    <div key={i} title={i*6+'点至'+(i+1)*6+'点'}>
      <span>{periods[i]}</span><i style={{width:(n/max*100)+'%'}}/><b>{n}</b>
    </div>)}</div>;
}
