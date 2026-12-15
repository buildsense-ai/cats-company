import assert from 'node:assert/strict';

const task = (title, reply) => ({
  trigger: '.cc-history-item button.cc-sidebar-row-main:has-text("' + title + '")',
  view: '.v3-shell-title', title,
  content: '.v3-timeline:not(.is-history-loading) .v3-message.is-peer', reply,
});
const short = task('课堂活动整理', '整理好了课堂记录。');
const long = task('下季度提案', '下季度提案，已整理第 27 条。');
const search = {trigger:'button[aria-label="打开全局搜索"]', view:'input[name="global-search"]', dismiss:true};
const project = expanded => ({
  trigger:'.cc-project-section .cc-section-toggle',
  view:'.cc-project-section .cc-section-toggle[aria-expanded="' + expanded + '"]',
});

// Observe the actual click (not the time for Playwright to find and focus it).
// Event Timing omits <16 ms events. Keep the frame estimate tagged separately.
function observe({view, title, content, reply}) {
  return new Promise((resolve, reject) => {
    let raf;
    let start;
    const result = {};
    const observer = new PerformanceObserver(list => {
      for (const e of list.getEntries()) {
        if (e.name === 'click' && Math.abs(e.startTime - start) < 2) result.event = e.duration;
      }
    });
    observer.observe({type:'event', durationThreshold:16});
    const timer = setTimeout(() => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      reject(new Error('No response for ' + (result.view === undefined ? view : content)));
    }, 6500);
    function matches(selector, text) {
      for (const node of document.querySelectorAll(selector)) {
        if (text && !node.textContent.includes(text)) continue;
        if (node.checkVisibility({opacityProperty:true, visibilityProperty:true})) return true;
      }
      return false;
    }
    function frame() {
      const elapsed = Math.round(performance.now() - start);
      if (result.view === undefined && matches(view, title)) result.view = elapsed;
      if (result.view === undefined || (content && !matches(content, reply))) {
        raf = requestAnimationFrame(frame);
        return;
      }
      result.ready = elapsed;
      clearTimeout(timer);
      // Give Event Timing a chance to deliver entries. This is outside the timings.
      setTimeout(() => {
        observer.disconnect();
        resolve({...result, feedback:result.event ?? result.frameEstimate});
      }, 220);
    }
    document.addEventListener('click', event => {
      start = event.timeStamp;
      raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => { result.frameEstimate = Math.round(performance.now() - start); });
        frame();
      });
    }, {once:true, capture:true});
  });
}

export async function measureRound({page, site, txt}) {
  await page.goto(site);
  await txt('课堂活动整理').waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const toggle = page.locator('.cc-project-section .cc-section-toggle');
  const expanded = await toggle.getAttribute('aria-expanded') === 'true';
  const steps = {
    '首次打开任务':short,
    '切换任务':task('十二月项目复盘', '本月的复盘分为三个部分。'),
    '进入长对话':long,
    [expanded ? '收起项目' : '展开项目']:project(!expanded),
    '首次打开搜索':search,
    [expanded ? '展开项目' : '收起项目']:project(expanded),
    '再次打开搜索':search,
    '邀请好友':{trigger:'.cc-sidebar-invite', view:'.oc-referrals-overview', content:'#referrals-current-link:enabled', dismiss:true},
    '切回短对话':short,
    '切回长对话':long,
    '应用与能力':{trigger:'.cc-sidebar-skillhub-entry', view:'#cc-library-apps-tab', content:'.cc-apps-page[aria-busy="false"] :is(.cc-apps-results,.cc-apps-state.is-empty)'},
    '个人工作台':{trigger:'.cc-sidebar-personal-home-entry', view:'.cc-personal-workarea', content:'.cc-personal-library', reply:'上课总结.md'},
    '新建任务':{trigger:'.cc-sidebar-new-task-entry', view:'.v3-main-body textarea.v3-composer-input'},
  };
  const results = {};
  for (const [label, step] of Object.entries(steps)) {
    const target = page.locator(step.trigger).first();
    await target.hover();
    await page.waitForTimeout(100);
    const measure = page.evaluate(observe, step);
    const [sample] = await Promise.all([measure, target.click()]).catch(error => {
      throw new Error(label + ' · ' + error.message, {cause:error});
    });
    assert(Number.isFinite(sample.feedback), label + ' 缺失点击时间');
    results[label] = sample;
    if (step === long) {
      assert(await page.locator('.v3-timeline table th').count() >= 8, '未渲染复杂表头');
      assert(await page.locator('.v3-timeline table tbody tr').count() >= 12, '表格数据不完整');
    }
    if (step.dismiss) {
      await page.keyboard.press('Escape');
      await page.locator(step.view).first().waitFor({state:'hidden'});
    }
  }
  return results;
}
