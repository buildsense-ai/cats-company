// Run with playwright-core on NODE_PATH and Chrome installed:
// node --test server/account_admin_compute_ui.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

// Demo responses only. Intercept all requests, including the initial HTML.
const html = fs.readFileSync(path.join(__dirname, 'account_admin.html'), 'utf8');
const base = '/local/account-admin';
const cursor = 'a+b&/=%';
const unsafe = '"><img src=x onerror=alert(1)>';
const at = '2026-02-01T17:30:00Z';
const item = { rental_id: 'demo_' + 'x'.repeat(72) + unsafe, state: 'active', problem: unsafe,
  max_units: 4000000, charged_units: 1200001, created_at: at, confirmed_at: at, due_at: null, expired_units: 123 };
const overview = {
  as_of: at, start: '2026-02-02T00:00:00+08:00', end: '2026-02-03T00:00:00+08:00',
  summary: { orders: 5, jobs: 0, charged_units: 1234567, alerts: 3, failed_orders: 2,
    expired_units: 125000, quote_billed: 4, undelivered_receipts: 6 },
  coverage: { first_transfer_bucket: '2026-02-01T17:00:00Z', missing_ledger: 1, missing_machine_data: 2 },
  daily: [{ day: '2026-02-02', jobs: 0, orders: 5, charged_units: 1 }],
  transfers: [{ event: 'direct_completed', count: 1, bytes: 0 }, { event: 'download_saved', count: 2 }],
};
const detail = { ...item, released_units: 2799999, timeline: [{ at, status: unsafe }],
  machines: [{ index: 0, state: 'ready', flavor: unsafe, ready_at: at, hard_deadline: at, bill_source: 'quote' }],
  jobs: [{ state: 'completed', exit_code: 0, archived_files: 2 }] };

const computePage = '/api/admin/relay/compute-ops';

async function setup(t, embedded = false) {
  const entry = embedded ? '/api/admin/relay/account-admin' : base;
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce', timezoneId: 'America/New_York' });
  page.setDefaultTimeout(4000);
  const requests = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const state = { requests, page };
  await page.route('**/*', async route => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    if (req.method() !== 'GET') errors.push(req.method());
    if (pathname === entry || (embedded && pathname === computePage)) return route.fulfill({ contentType: 'text/html', body: embedded ?
      html.replace(`data-admin-base="${base}"`, `data-admin-base="${entry}" data-embedded`) : html });
    if (embedded && pathname === `${entry}/users/list` && new URL(req.frame().url()).pathname === entry) {
      return route.fulfill({ json: { users: [], total: 0 } });
    }
    if (pathname !== `${entry}/compute-ops`) {
      errors.push(pathname);
      return route.abort();
    }
    const query = Object.fromEntries(searchParams);
    requests.push(query);
    if (state.fail) return route.fulfill({ status: 503, body: unsafe });
    const payload = { overview, detail, live: { items: [] }, alerts: { items: [item], next_cursor: cursor },
      orders: query.cursor ? { items: [] } : { items: [item], next_cursor: cursor } };
    return route.fulfill({ json: { as_of: at, ...payload[query.view] } });
  });
  t.after(() => assert.deepEqual(errors, []));
  await page.clock.install();
  await page.goto(`https://demo.invalid${embedded ? computePage : base + '#compute'}`);
  await page.waitForSelector('.ops-card');
  return state;
}

async function fits(page) {
  for (const width of [320, 390, 420, 557, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.portal-nav, .ops, .ops *')]
      .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map(el => `${el.tagName}.${el.className}: ${el.scrollWidth} > ${el.clientWidth}`));
    assert.deepEqual(overflow, [], `width ${width}: ${overflow}`);
  }
}

test('Beijing calendar, points, coverage, dates and responsive trends', async t => {
  const { page, requests } = await setup(t);
  assert.deepEqual(requests, [{ view: 'overview', period: 'today' }]);
  assert.match(await page.innerText('#ops-status'), /2026-02-02 01:30:00/);
  assert.equal(await page.innerText('#ops-alerts'), '3');
  assert.deepEqual(await page.locator('.ops-card strong').allTextContents(), ['5', '—', '0', '1.234567', '3']);
  assert.match(await page.innerText('.ops-trend'), /0\.000001/);
  assert.match(await page.innerText('.ops-files'), /非审计/);
  assert.match(await page.innerText('.ops-files'), /保存成功\s+2\s+—/);
  assert.match(await page.innerText('#ops-output'), /普通下载.*不可知/);
  const report = await page.innerText('#ops-output');
  for (const label of ['云账单待核对', '回执未达', '账本缺失', '机器数据不全', '过期 0.125',
    '首次采集（按小时）：2026-02-02 01:00:00', '首次采集前的时段无法覆盖']) assert.ok(report.includes(label), label);
  await fits(page);
  for (const period of ['yesterday', '7d', '30d']) {
    await page.click(`[data-period="${period}"]`);
    await page.waitForSelector('.ops-card');
    assert.deepEqual(requests.at(-1), { view: 'overview', period });
  }
});

test('opaque cursors, escaped details, keyboard, retry, empty and live states', async t => {
  const state = await setup(t);
  const { page, requests } = state;
  await page.click('[data-ops=orders]');
  await page.waitForSelector('[data-rental]');
  await fits(page);
  await page.click('[data-page=next]');
  await page.getByText('暂无订单').waitFor();
  assert.deepEqual(requests.at(-1), { period: 'today', view: 'orders', cursor });
  assert.ok(await page.isDisabled('[data-page=next]'));
  await page.click('[data-page=prev]');
  await page.focus('[data-rental]');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('[data-rental]').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
  state.fail = true;
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-retry]');
  state.fail = false;
  await page.click('[data-retry]');
  await page.waitForSelector('.ops-timeline');
  assert.deepEqual(requests.at(-1), { view: 'detail', period: 'today', rental_id: item.rental_id });
  assert.equal(await page.locator('#ops-detail').evaluate(el => getComputedStyle(el).animationName), 'none');
  const text = await page.innerText('#ops-detail');
  for (const value of [unsafe, '预占上限', '释放', '实扣', '1.200001', '2.799999', '退出码', '机器 0']) assert.ok(text.includes(value), value);
  assert.equal(await page.locator('.ops img').count(), 0);
  await fits(page);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#ops-detail', { state: 'hidden' });
  assert.ok(await page.locator('[data-rental]').evaluate(el => el === document.activeElement));
  await page.click('[data-ops=live]');
  await page.getByText('暂无实时租机').waitFor();
  state.fail = true;
  await page.click('#ops-refresh');
  await page.getByText(/HTTP 503/).waitFor();
  state.fail = false;
  await page.click('#ops-refresh');
  await page.getByText('暂无实时租机').waitFor();
});

test('polling pauses on hidden page, detail, pagination and module exit; stale responses ignored', async t => {
  const { page, requests } = await setup(t);
  await page.clock.fastForward(85000);
  assert.equal(requests.length, 1);
  await page.clock.fastForward(6000);
  await page.waitForSelector('#ops-refresh:enabled');
  assert.equal(requests.length, 2);
  await page.click('[data-ops=alerts]');
  await page.waitForSelector('[data-rental]');
  const hide = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await hide(true);
  await page.clock.fastForward(300000);
  assert.equal(requests.length, 3);
  const resumed = page.waitForResponse(response => response.url().includes('view=alerts'));
  await hide(false);
  await resumed;
  await page.waitForSelector('#ops-refresh:enabled');
  assert.equal(requests.length, 4);
  await page.click('[data-rental]');
  await page.waitForSelector('.ops-timeline');
  await page.clock.fastForward(200000);
  assert.equal(requests.length, 5);
  await page.click('#ops-close');
  await page.waitForFunction(() => !document.querySelector('.ops-timeline'));
  await page.waitForSelector('#ops-refresh:enabled');
  await page.click('[data-page=next]');
  await page.getByText(/第 2 页/).waitFor();
  const before = requests.length;
  await page.clock.fastForward(300000);
  assert.equal(requests.length, before);
  // Simulate a delayed transport that ignores AbortSignal entirely.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (url, opts) => url.includes('period=yesterday') ? new Promise(resolve => {
      window.deliverLate = () => resolve(Response.json({ items: [{ rental_id: 'late' }] }));
    }) : original(url, opts);
  });
  await page.click('[data-period=yesterday]');
  assert.ok(await page.isDisabled('#ops-refresh'));
  await page.click('[data-period="7d"]');
  await page.waitForSelector('[data-rental]');
  assert.deepEqual(requests.at(-1), { period: '7d', view: 'alerts' });
  await page.evaluate(() => window.deliverLate());
  await page.clock.fastForward(1000);
  assert.equal(await page.getAttribute('[data-rental]', 'data-rental'), item.rental_id);
  await page.click('[data-admin-tab=access]');
  await page.clock.fastForward(300000);
  assert.equal(requests.length, before + 1);
});

test('Relay portal uses its own dynamic base for overview, live, alerts and detail', async t => {
  const { page, requests } = await setup(t, true);
  assert.equal(await page.title(), 'CatsCo 算力运营');
  assert.ok(await page.isHidden('.admin-nav'));
  assert.ok(await page.isVisible('#compute-link[aria-current=page]'));
  assert.equal(await page.locator('.portal-nav a').count(), 7);
  assert.ok(await page.isHidden('[data-admin-tab=access]'));
  assert.match(await page.innerText('.ops'), /按订单确认日筛选/);
  await fits(page);
  await page.click('[data-ops=live]');
  await page.getByText('暂无实时租机').waitFor();
  assert.match(await page.innerText('#ops-status'), /快照时间 2026-02-02 01:30:00/);
  assert.match(await page.innerText('#ops-output'), /截至快照仍未结束/);
  await page.click('[data-ops=alerts]');
  await page.click('[data-rental]');
  await page.waitForSelector('.ops-timeline');
  const text = await page.innerText('#ops-detail');
  for (const label of ['最晚释放', '云账单待核对', '过期', '0.000123']) assert.ok(text.includes(label), label);
  assert.deepEqual(requests.map(r => r.view), ['overview', 'live', 'alerts', 'detail']);
});

test('Relay keeps compute separate from account preferences and upgrades old bookmarks', async t => {
  const { page, requests } = await setup(t, true);
  const account = '/api/admin/relay/account-admin';
  await page.evaluate(() => localStorage.setItem('catsco-account-admin-view', 'compute'));
  await page.click('#account-link');
  await page.waitForSelector('[data-admin-view=accounts].active');
  assert.ok(await page.isVisible('#account-link[aria-current=page]'));
  assert.ok(await page.isHidden('[data-admin-tab=compute]'));
  assert.equal(requests.length, 1);
  await page.click('#compute-link');
  await page.waitForSelector('.ops-card');
  assert.equal(new URL(page.url()).pathname, computePage);
  assert.equal(await page.evaluate(() => localStorage.getItem('catsco-account-admin-view')), 'accounts');
  await page.goto(`https://demo.invalid${account}#compute`);
  await page.waitForURL(`https://demo.invalid${computePage}`);
  await page.waitForSelector('.ops-card');
  assert.deepEqual(requests.map(r => r.view), ['overview', 'overview', 'overview']);
});
