import cover0 from './0.webp';
import cover1 from './1.webp';
import cover2 from './2.webp';
import cover3 from './3.webp';
import cover4 from './4.webp';
import cover5 from '../tide-map.webp';
import cover6 from './6.webp';
import cover7 from './7.webp';
import cover8 from './8.webp';
import cover9 from '../tide-ocean.webp';
import cover10 from './10.webp';
import cover11 from './11.webp';
import cover12 from './12.webp';
import cover13 from './13.webp';
import cover14 from './14.webp';
import cover15 from './15.webp';
import cover16 from '../../widgets/tide-paper.webp';
import cover17 from '../tide-light.webp';
import cover18 from '../tide-sea.webp';
import cover19 from './19.webp';
import cover20 from './20.webp';
import cover21 from './21.webp';
import cover22 from './22.webp';
const covers=[cover0,cover1,cover2,cover3,cover4,cover5,cover6,cover7,cover8,cover9,cover10,cover11,cover12,cover13,cover14,cover15,cover16,cover17,cover18,cover19,cover20,cover21,cover22];
const authors=['陆鹿','练习生','小厨','一枝','云间','山止','木棉','星野','阿禾','潮生','南风','弥弥','一池','阿岚','冬青','小八','西柚','白帆','六点海','杏子','一方','桃子','阿七'];
const catalog=[9,0,16,5,15,17,18,13,8,3,7,2,11,12,1,4,14,20,19,21,22,10,6];
export const seasons=[
 ['去海边待一会儿','BY THE SEA','沿着灯塔的光，翻开潮间带的相册，再潜入深海。',[17,18,9]],
 ['把日子画下来','A DAILY SKETCH','从窗边的画板，到衣橱里的颜色，收集生活留下的笔触。',[16,13,12]],
 ['出发之前','INTO THE WILD','一张路线图，一份训练计划，一张行前清单。去山里走走吧。',[5,1,0]],
 ['在纸上搭一间房','ROOM TO WRITE','把散落的资料、批注和草稿，慢慢拼成一个小小的网站。',[3,6,15]]
];
const captions=['把今天想做的事写下来，完成一件就划掉一件。','用每周训练清单记录一次次身体的变化。','把一桌人的口味汇在一张共同点菜单上。','在文字旁留下想法，让批注陪着草稿生长。','翻看一张以时间为线索的传统历法图。','沿着纸上的山脊，规划下一次徒步。','把问题拆开，给零散的研究素材找到位置。','掌握起跳时机，越过小小的平台。','在山水之间，选择自己的冒险方向。','跟着一尾小鱼潜入水下，寻找深海里的伙伴。','从一个节点出发，探索线与线之间的关系。','在生活小事里，看看自己的第一反应。','把说不出口的疑惑画成一张张表情。','从面料到配色，试着给衣橱换个季节。','一份从最初的设想到成品的创作记录。','将一闪而过的念头，写成一页可以打开的小站。','画室里留下的风景、习作和随手涂鸦。','夜色降临，沿着海岸寻找下一座亮灯的灯塔。','翻开一本浸过海水的影集，重访海边的午后。','跟一颗番茄交换一个冷笑话。','记住牌面，在翻转间寻找线索。','从一连串选择里，遇见与你相似的角色。','观察一条消息怎样沿着人群传开。'];
export const cats=['全部','工具','游戏','测试','资料'],products=['在线待办','我的健身','楚鲜 · 点菜接龙','写作工作区','大运流年','山野手册','课题调研','迷你跳跃','仙途','深海共生','蛛网实验','日常反应调查','问号脸表情集','衣图成片','创作实践','一句话做网页','画室笔记','灯塔计划','潮汐档案','番茄笑话','猜牌游戏','角色测试','传播实验'],sets=[[],[15,0,1,6,2,3,13,5],[8,9,19,7,10,22,20,17],[21,11,4],[14,12,18,16]];
const calls=[1270,637,256,4120,196,892,410,736,2209,6812,912,315,82,1769,425,3256,928,3682,2054,121,343,867,154];
export const collection = catalog.map(i => ({
  id:'exhibit-'+i, index:i, title:products[i], author:authors[i], description:captions[i],
  category:cats[sets.findIndex(ids=>ids.includes(i))], cover:covers[i], calls:calls[i],
}));
