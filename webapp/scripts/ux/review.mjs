import {once} from 'node:events';
import {parseArgs} from 'node:util';
import {openBrowser} from './browser.mjs';

const {values} = parseArgs({options:{
  build:{type:'string'}, theme:{type:'string', default:'light'},
}});
if (!['light', 'dark', 'liquid'].includes(values.theme)) throw new Error('Expected light, dark or liquid');
const lab = await openBrowser({buildDir:values.build, headless:false});
try {
  const {page, errors} = await lab.prepare({tasks:520, delay:75, theme:values.theme});
  await page.goto(lab.site);
  console.log('CatsCo · 隔离体验窗口 · 520 条模拟任务。关闭窗口即结束，验收步骤见 docs/webapp-ux.md。');
  if (!page.isClosed()) await once(page, 'close');
  if (errors.length) {
    console.error('页面错误', errors);
    process.exitCode = 1;
  }
} finally {
  await lab.close();
}
