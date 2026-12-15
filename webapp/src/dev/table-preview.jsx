import React, { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import ContentBlockRenderer from '../widgets/content-block-renderer';
import SlidingSegments from '../widgets/sliding-segments';
import './table-preview.css';

const projects = [
  '新手引导', '个人工作台', '消息搜索', '文件预览', '应用批注', '邀请好友',
  '对话引用', '历史任务',
];
const stores = [
  '天河', '珠江新城', '东山口', '江南西', '北京路', '琶洲', '体育西', '公园前',
  '客村', '石牌桥', '西门口', '大沙头', '海珠广场', '淘金', '岗顶', '陈家祠',
  '黄沙', '西关', '荔湾湖', '白云山', '番禺广场', '大学城', '沙面', '花城广场',
  '越秀公园', '南沙湾', '广州塔', '东湖', '五羊邨', '海心沙',
];

function sample(title, report, header, rows, textColumns) {
  const align = header.map((_, i) => textColumns.includes(i) ? '---' : '---:');
  const text = [header, align, ...rows].map(row => '|' + row.join('|') + '|').join('\n');
  return { title, report, size: rows.length + ' 行 × ' + header.length + ' 列', block: { type: 'text', text } };
}

const weekly = sample('长表头', '项目交付周报', [
  '项目名称', '本周计划交付的任务总数（项）', '截至周五已完成并通过验收的任务数（项）',
  '本周计划完成率', '上周计划完成率', '尚未完成的任务中已超过截止日期的数量',
  '平均交付周期（天）', '本周参与人数', '项目负责人', '下次复盘日期',
], projects.map((name, i) => {
  const planned = 12 + i * 7 % 23;
  const pending = (i * 3 + 2) % 7;
  const done = planned - pending;
  return [
    name, planned, done, (100 * done / planned).toFixed(1) + '%', (73 + i * 11 % 27) + '%',
    Math.floor(pending / 2), (1.4 + i * 7 % 29 / 10).toFixed(1), 3 + i * 5 % 8,
    ['小林', '小周', '小齐', '小陈'][i % 4], '12 月 ' + (15 + i % 7) + ' 日',
  ];
}), [0, 8, 9]);

const months = Array.from({ length: 12 }, (_, i) => (i + 1) + ' 月');
const yearly = sample('大表格', '门店全年订单量', ['门店', ...months, '全年合计', '月均订单量'],
  stores.map((store, i) => {
    const values = months.map((_, j) => 220 + (i * 163 + j * 31 + i * j * 7) % 740);
    const total = values.reduce((a, b) => a + b, 0);
    return [store, ...values, total, Math.round(total / 12)];
  }), [0]);

const examples = { long: weekly, large: yearly };
const selected = () => window.location.hash === '#large' ? 'large' : 'long';

export default function TablePreview() {
  const [view, setView] = useState(selected);
  useEffect(() => {
    const change = () => setView(selected());
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  return (
    <main className="cc-table-preview">
      <header>
        <a href="/"><ArrowLeft size={16} aria-hidden="true" />返回 CatsCo</a>
        <SlidingSegments role="tablist" keyboardTabs aria-label="表格示例" value={view}>
          {Object.entries(examples).map(([id, example]) => (
            <button key={id} id={'tab-' + id} role="tab" aria-selected={id === view}
              aria-controls="table-example" onClick={() => { window.location.hash = id; }}>
              {example.title}
            </button>
          ))}
        </SlidingSegments>
      </header>
      <section key={view} id="table-example" role="tabpanel" aria-labelledby={'tab-' + view}>
        <article>
          <h1>{examples[view].report}</h1>
          <p>示例数据 · {examples[view].size}</p>
          <p>{view === 'large' ? '拖动表头上方的滑条查看后面的月份。' : '按住 Shift 滚动滚轮可左右查看。'}鼠标移到表格上，点击右上角的放大图标。</p>
          <ContentBlockRenderer block={examples[view].block} />
        </article>
      </section>
    </main>
  );
}
