import {parseArgs} from 'node:util';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {openBrowser} from './browser.mjs';
import {measureRound} from './timing.mjs';
import {compare} from './budget.mjs';
import {checkStability} from './stability.mjs';
import {checkExecutionDetails} from './execution.mjs';
import {checkTideDrag} from './tide-drag.mjs';
import {checkGalleryHandoff, checkTideConversation, checkTideMotion, checkTideTyping} from './tide-motion.mjs';
import {checkFirstSendFailure, checkFirstTurn, checkJourney} from './journey.mjs';
import {checkPhoneTable, checkWorkbench} from './workbench.mjs';

const {values} = parseArgs({options:{
  build:{type:'string', default:'build'}, baseline:{type:'string'},
  output:{type:'string', default:'ux-results'}, rounds:{type:'string', default:'3'},
}});
const rounds = Number(values.rounds);
if (!Number.isInteger(rounds) || rounds < 3 || !(rounds % 2)) throw new Error('--rounds must be odd and >= 3');
const outputDir = resolve(values.output);
const shots = join(outputDir, 'screenshots');
await mkdir(shots, {recursive:true});
const settings = {rounds, width:1343, height:889, delay:55, sizes:[28, 520]};
const report = {
  started:new Date().toISOString(), settings, platform:process.platform,
  builds:{}, checks:{}, stability:{}, errors:[],
};

async function withPage(lab, options, label, action) {
  const session = await lab.prepare(options);
  try {
    const result = await action({...session, site:lab.site});
    if (session.errors.length) throw new Error(JSON.stringify(session.errors));
    return result;
  } catch (error) {
    await session.page.screenshot({path:join(shots, label + '-failed.png')}).catch(() => {});
    throw new Error(label + ' · ' + error.message, {cause:error});
  } finally {
    await session.close();
  }
}

async function benchmark(key, dir) {
  const buildDir = resolve(dir);
  const html = await readFile(join(buildDir, 'index.html'));
  const lab = await openBrowser({buildDir});
  const build = {
    browser:lab.browser.version(), indexHash:createHash('sha256').update(html).digest('hex'), samples:{},
  };
  report.builds[key] = build;
  try {
    for (const tasks of settings.sizes) {
      const samples = build.samples[tasks] = [];
      const {width, height, delay} = settings;
      for (let i = 1; i <= rounds; i++) {
        const label = key + '-' + tasks + '-' + i;
        console.log('UX', label);
        samples.push(await withPage(lab, {tasks, width, height, delay}, label, measureRound));
      }
      if (key === 'current') {
        report.checks[tasks] = compare(samples, report.builds.baseline?.samples[tasks]);
      }
    }
    if (key === 'current') {
      for (const theme of ['light', 'dark', 'liquid']) {
        console.log('UX stability', theme);
        try {
          report.stability[theme] = await withPage(lab, {...settings, theme, tasks:520, delay:75}, theme,
            session => checkStability({...session, outputDir:shots, theme}));
        } catch (error) {
          report.errors.push(error.message);
        }
      }
      for (const [label, check] of [
        ['tide-drag', checkTideDrag], ['tide-motion', checkTideMotion], ['gallery-handoff', checkGalleryHandoff],
        ['tide-typing', checkTideTyping], ['tide-conversation', checkTideConversation],
      ]) {
        console.log('UX', label);
        try {
          await withPage(lab, {theme:'tide', tasks:520}, label, check);
        } catch (error) {
          report.errors.push(error.message);
        }
      }
      console.log('UX execution details');
      report.execution = await withPage(lab, {tasks:28, theme:'liquid'}, 'execution',
        session => checkExecutionDetails({...session, outputDir:shots}));
      console.log('UX first message');
      report.firstTurn = await withPage(lab, {tasks:28}, 'first-turn', checkFirstTurn);
      report.firstSendFailure = await withPage(lab, {tasks:28}, 'first-send-failure', checkFirstSendFailure);
      console.log('UX journey');
      report.journey = await withPage(lab, {tasks:520, delay:75, theme:'light'}, 'journey',
        session => checkJourney({...session, outputDir:shots}));
      report.workbench = await withPage(lab, {tasks:520}, 'workbench',
        session => checkWorkbench({...session, outputDir:shots}));
      report.phoneTable = await withPage(lab, {tasks:28, width:375, height:812}, 'phone-table',
        session => checkPhoneTable({...session, outputDir:shots}));
    }
  } finally {
    await lab.close();
  }
}

function render() {
  const lines = [
    '# CatsCo 网页交互验收', '',
    report.passed ? '**自动检查通过**' : '**自动检查未通过**', '',
    '本地生产构建，隔离账号，模拟接口延迟 55 ms。每个规模各跑 ' + rounds + ' 轮，表内为中位数，单位为毫秒。每轮使用新的浏览器上下文。', '',
    '反馈按点击到下一次绘制计时，* 表示部分样本使用双帧估算。界面和内容列分别记录首次检测到目标界面与目标数据的帧，可能早于实际显示。', '',
    '反馈目标 50 ms。反馈或界面中位数超过 100 ms 会失败，单次超时单独列出。内容包含模拟网络等待。', '',
    '当前构建 ' + (report.builds.current?.indexHash.slice(0, 12) ?? '未完成') +
      ' · ' + (report.builds.baseline ? '对照构建 ' + report.builds.baseline.indexHash.slice(0, 12) : '未提供对照构建，仅检查绝对目标') +
      ' · Chromium ' + (report.builds.current?.browser ?? '未启动'), '',
  ];
  for (const [tasks, rows] of Object.entries(report.checks)) {
    lines.push('## ' + tasks + ' 条任务', '', '| 操作 | 对照反馈 | 当前反馈 | 最慢反馈 | 对照界面 | 当前界面 | 对照内容 | 当前内容 | 检查结果 |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const row of rows) {
      const reasons = [...row.failures.map(f => '失败 · ' + f), ...row.notes];
      lines.push('| ' + [row.name, row.baseline?.feedback ?? '—', row.feedback + (row.estimates ? '*' : ''),
        row.slowest, row.baseline?.view ?? '—', row.view, row.baseline?.ready ?? '—', row.ready, reasons.join('，') || '通过'].join(' | ') + ' |');
    }
    lines.push('');
  }
  lines.push('## 连续操作与视觉稳定性', '');
  if (report.firstTurn) lines.push(`- 首条消息等待回执至少 600 ms，切入对话前后共采样 ${report.firstTurn.frames} 帧，已检查消息连续显示、输入栏位置和重复气泡。`);
  if (report.firstSendFailure?.retried) lines.push('- 模拟首条消息发送失败，已检查菜单位置、左右方向键、Esc 返回焦点和重发，重发后只有一个任务和一条消息。');
  if (report.execution) lines.push(`- 聊天停在底部时，开合[执行详情](screenshots/execution-bottom.png)和[步骤输出](screenshots/execution-step.png)共采样 ${report.execution.frames} 帧，头像、姓名、按钮和滚动位置最大位移 ${report.execution.maxShift} px。展开时回复下移 ${report.execution.replyShift} px，收起后回到原位。`);
  for (const [theme, result] of Object.entries(report.stability)) {
    lines.push('- ' + theme + ' · 搜索弹窗开合采样 ' + result.search.frames + ' 帧，最大位移 ' + result.search.maxShift +
      ' px。切回宽表格后采样 ' + result.restore.frames + ' 帧，最大离底距离 ' + result.restore.maxGap +
      ' px。连续切换后仍在第 ' + result.table.offset + ' px 的横向位置。草稿、阅读位置、菜单与列表展开均通过。');
  }
  if (report.journey) lines.push('- 同一会话内通过了[搜索跳转](screenshots/journey-1-search.png)、[展开邀请记录](screenshots/journey-3-history.png)、[查看规则](screenshots/journey-3-rules.png)、[工作台分类](screenshots/journey-4-files.png)、[文件正文预览](screenshots/journey-5-preview.png)和返回检查。');
  if (report.journey?.appFilter) lines.push('- 在有应用卡片的列表上打开[筛选菜单](screenshots/journey-6-app-filter.png)，选择来源 Agent、切换“我可管理”并按 Esc 收起，已核对筛选结果。');
  if (report.workbench) {
    const {idle, emptyMs, hitMs} = report.workbench;
    lines.push(`- 520 条任务，工作台闲置期间共发出 ${idle} 次文件列表请求。列表加载后，搜索无结果耗时 ${emptyMs} ms，附件选择器找到[旧文件](screenshots/picker-hit.png)耗时 ${hitMs} ms。添加前已核对来源。`);
  }
  if (report.phoneTable) lines.push('- 375 px 宽度下可在表尾放大，滑到右下角仍可对照[行名和表头](screenshots/phone-table.png)。');
  if (report.errors.length) lines.push('', '## 检查中断或失败', '', ...report.errors.map(error => '- ' + error));
  lines.push('', '原始样本见 [report.json](report.json)。人工体验须单独记录，自动测试不代替人工判断。', '');
  return lines.join('\n');
}

try {
  if (values.baseline) await benchmark('baseline', values.baseline);
  await benchmark('current', values.build);
} catch (error) {
  report.errors.push(error.message);
}
report.passed = !report.errors.length && !Object.values(report.checks).flat().some(row => row.failures.length);
const summary = render();
await writeFile(join(outputDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
await writeFile(join(outputDir, 'summary.md'), summary);
console.log(summary);
if (!report.passed) process.exitCode = 1;
