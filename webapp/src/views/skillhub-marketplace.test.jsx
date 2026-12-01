import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { getAuthRevision, setToken } from '../auth-session';
import { marketplaceApi, marketplaceImage, imageFileBase64 } from '../skillhub-marketplace-api';
import { MarketplaceProvider, MarketplaceFilters, mergeMarketplaceLibrary, useMarketplace, useMarketplaceCatalogue } from './skillhub-marketplace-state';
import { IntroductionEditor, IntroImage, MarketplaceIntroduction, RichIntroduction, validIntro } from './skillhub-marketplace-intro';
import SkillHubContent from './skillhub-content';

vi.mock('../skillhub-marketplace-api', () => ({
  marketplaceApi: Object.fromEntries(['capabilities', 'catalogue', 'presentation', 'draft', 'save', 'publish', 'unpublish', 'upload'].map((k) => [k, vi.fn()])),
  marketplaceImage: vi.fn(), imageFileBase64: vi.fn(), marketplaceSession: () => () => true,
}));
const target = { skillId: 'author/shimo', version: '1.0.5' };
const content = { schemaVersion: 1, summary: '读取文档，提取重点', primaryCategory: 'documents', tags: [], scenarios: [], steps: ['提供文档', '说明目标'], requirements: ['有权访问源文档'], limitations: [], details: '', example: { kind: 'document', input: '帮我整理会议记录', output: '摘要与待办' } };
const head = (revision = 0, draft = content) => ({ ...target, revision, draft, published: null });
const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

let root; let container;
const flush = () => act(async () => { await Promise.resolve(); });
const render = async (ui) => { await act(async () => root.render(ui)); };
const button = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const click = async (label) => { const node = button(label); expect(node).toBeTruthy(); await act(async () => node.click()); };
const intro = (props = {}) => <MarketplaceProvider><MarketplaceIntroduction target={target} readOnly={false} {...props} /></MarketplaceProvider>;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  setToken('test-human');
  marketplaceApi.capabilities.mockResolvedValue({ schemaVersion: 1, enabled: true, writesEnabled: true });
  marketplaceApi.presentation.mockResolvedValue({ presentation: { ...target, content, schemaVersion: 1 } });
  marketplaceApi.draft.mockResolvedValue({ presentation: head() });
  marketplaceImage.mockResolvedValue(new Blob(['webp'], { type: 'image/webp' }));
  URL.createObjectURL = vi.fn(() => 'blob:test'); URL.revokeObjectURL = vi.fn();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); setToken(null); });

it('renders concrete escaped input/output, prerequisites and steps without raw HTML', async () => {
  await render(<RichIntroduction content={{ ...content, details: '<img src=x onerror=alert(1)>' }} />);
  expect(container.textContent).toContain('示意 / 非实测');
  expect(container.textContent).toContain('摘要与待办');
  expect(container.textContent).toContain('有权访问源文档');
  expect(container.querySelector('img')).toBeNull();
  expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  expect(button('复制提示词')).toBeUndefined();
});

it('copies only an explicitly enabled example prompt', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    await render(<RichIntroduction content={{ ...content, example: { ...content.example, copyAsPrompt: true } }} />);
    await click('复制提示词');
    expect(writeText).toHaveBeenCalledWith(content.example.input);
    expect(container.querySelector('[role="status"]').textContent).toBe('已复制');
  } finally {
    if (old) Object.defineProperty(navigator, 'clipboard', old);
    else delete navigator.clipboard;
  }
});

it('rejects malformed presentation fields without crashing the legacy detail', () => {
  expect(validIntro({ ...content, usagePrompts: [{ label: '开启', prompt: '' }] })).toBe(false);
  for (const patch of [{ summary: {} }, { requirements: {} }, { scenarios: [null] }, { example: { kind: 'html' } }, { images: [{ assetId: 'https://bad', alt: 'x' }] }, { schemaVersion: 2 }]) expect(validIntro({ ...content, ...patch })).toBe(false);
});

it('copies each published chat prompt exactly as displayed', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  try {
    await render(<RichIntroduction content={{ ...content, usagePrompts: [
      { label: '启动', prompt: 'caveman mode' }, { label: '退出', prompt: 'stop mode' }
    ] }} />);
    for (const label of ['启动', '退出']) {
      const control = container.querySelector(`button[aria-label="复制${label}提示词"]`);
      await act(async () => control.click());
    }
    expect(writeText.mock.calls).toEqual([['caveman mode'], ['stop mode']]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does not request introductions or drafts when feature disabled', async () => {
  marketplaceApi.capabilities.mockResolvedValue({ schemaVersion: 1, enabled: false, writesEnabled: true });
  await render(intro());
  expect(marketplaceApi.presentation).not.toHaveBeenCalled(); expect(marketplaceApi.draft).not.toHaveBeenCalled();
});

it('loads the exact installed version and never substitutes latest', async () => {
  await render(intro());
  expect(marketplaceApi.presentation).toHaveBeenCalledWith(target, expect.any(AbortSignal));
  expect(button('编辑此版本介绍')).toBeTruthy();
});

it('keeps friends read-only even when the human happens to be a publisher', async () => {
  await render(intro({ readOnly: true }));
  expect(marketplaceApi.draft).not.toHaveBeenCalled(); expect(button('编辑此版本介绍')).toBeUndefined();
  expect(container.textContent).toContain(content.summary);
});

it('a bot owner cannot edit another publisher after the private read is denied', async () => {
  marketplaceApi.draft.mockRejectedValue({ status: 404 });
  await render(intro());
  expect(button('编辑此版本介绍')).toBeUndefined();
  expect(container.textContent).toContain(content.summary);
});

it('handles null or unavailable introduction without blocking other UI', async () => {
  marketplaceApi.presentation.mockResolvedValue({ presentation: null });
  await render(intro()); expect(container.textContent).toContain('尚未为这个版本');
  await render(null); marketplaceApi.presentation.mockRejectedValue(new Error('offline'));
  await render(intro()); expect(container.textContent).toContain('仍可查看原说明');
});

it('rejects wrong-version public and private responses', async () => {
  marketplaceApi.presentation.mockResolvedValue({ presentation: { ...target, version: '1.0.6', content } });
  marketplaceApi.draft.mockResolvedValue({ presentation: { ...head(), version: '1.0.6' } });
  await render(intro()); expect(container.textContent).not.toContain(content.summary); expect(button('编辑此版本介绍')).toBeUndefined();
});

it('suppresses late data and removes drafts on account change', async () => {
  const old = deferred(); marketplaceApi.draft.mockReturnValueOnce(old.promise);
  await render(intro());
  marketplaceApi.draft.mockRejectedValue({ status: 404 });
  const before = getAuthRevision(); await act(async () => setToken('different-human'));
  expect(getAuthRevision()).toBeGreaterThan(before);
  await act(async () => old.resolve({ presentation: head() }));
  expect(button('编辑此版本介绍')).toBeUndefined();
});

it('saves first, previews server draft and publishes its returned revision once', async () => {
  marketplaceApi.save.mockResolvedValue({ presentation: head(7) });
  marketplaceApi.publish.mockResolvedValue({ presentation: { ...head(8), published: { ...target, content } } });
  await render(<IntroductionEditor target={target} initialHead={head(6)} />);
  expect(button('确认发布介绍')).toBeUndefined();
  await click('保存草稿并预览');
  expect(marketplaceApi.save.mock.calls[0][0].expectedRevision).toBe(6);
  expect(container.textContent).toContain('发布前预览');
  await click('确认发布介绍');
  expect(marketplaceApi.publish).toHaveBeenCalledTimes(1);
  expect(marketplaceApi.publish.mock.calls[0][0]).toEqual({ ...target, expectedRevision: 7 });
  expect(container.textContent).toContain('介绍已发布');
});

it('409 blocks retries and preserves text until explicitly reloaded', async () => {
  marketplaceApi.save.mockRejectedValue({ status: 409 });
  await render(<IntroductionEditor target={target} initialHead={head(3)} />);
  await act(async () => Simulate.change(container.querySelector('textarea'), { target: { value: '尚未保存的内容' } }));
  await click('保存草稿并预览');
  expect(container.textContent).toContain('另一处修改'); expect(container.querySelector('textarea').value).toBe('尚未保存的内容');
  expect(button('保存草稿并预览').disabled).toBe(true); expect(marketplaceApi.save).toHaveBeenCalledTimes(1);
  marketplaceApi.draft.mockResolvedValue({ presentation: head(4) });
  await click('重新读取'); expect(window.confirm).toHaveBeenCalled(); expect(button('保存草稿并预览').disabled).toBe(false);
});

it('unknown write outcome does not automatically retry or claim publication', async () => {
  marketplaceApi.publish.mockRejectedValue(new Error('lost response'));
  await render(<IntroductionEditor target={target} initialHead={head(6)} />);
  await click('预览已保存草稿'); await click('确认发布介绍'); await flush();
  expect(marketplaceApi.publish).toHaveBeenCalledTimes(1); expect(container.textContent).toContain('不要重复提交');
  expect(button('保存草稿并预览').disabled).toBe(true);
});

it('editing a saved draft hides publication until saved and previewed again', async () => {
  await render(<IntroductionEditor target={target} initialHead={head(6)} />);
  await click('预览已保存草稿');
  await act(async () => Simulate.change(container.querySelector('textarea'), { target: { value: 'changed' } }));
  expect(button('确认发布介绍')).toBeUndefined(); expect(button('预览已保存草稿').disabled).toBe(true);
});

it('invalid local image does not lock or discard unsaved content', async () => {
  imageFileBase64.mockRejectedValue(new Error('请选择不超过 2 MiB 的静态图片'));
  await render(<IntroductionEditor target={target} initialHead={head(6)} />);
  await act(async () => Simulate.change(container.querySelector('textarea'), { target: { value: 'keep me' } }));
  await act(async () => Simulate.change(container.querySelector('input[type=file]'), { target: { files: [{ size: 3000000 }], value: '' } }));
  expect(marketplaceApi.upload).not.toHaveBeenCalled(); expect(container.querySelector('textarea').value).toBe('keep me');
  expect(container.querySelector('fieldset').disabled).toBe(false);
});

it('never falls back from public image to private preview, and revokes object URLs', async () => {
  const image = { assetId: `pa_${'a'.repeat(32)}`, alt: '说明' };
  await render(<IntroImage image={image} />);
  expect(marketplaceImage.mock.calls[0][1].preview).toBe(false);
  expect(container.querySelector('img').src).toBe('blob:test');
  await render(null); expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  marketplaceImage.mockRejectedValue(new Error('404')); await render(<IntroImage image={image} />);
  expect(container.querySelector('img')).toBeNull(); expect(marketplaceImage).toHaveBeenCalledTimes(2);
  expect(marketplaceImage.mock.calls[1][1].preview).toBe(false);
});

function CatalogueHarness({ query = '', loadAll = false, recommended = false }) {
  const market = useMarketplaceCatalogue(query, { loadAll, recommended });
  return <><MarketplaceFilters market={market} /><pre>{JSON.stringify(market.state?.skills)}</pre><button onClick={market.more}>more</button></>;
}

it('defaults to the curated list, preserves its order, and keeps legacy entries in All', async () => {
  vi.useFakeTimers();
  const curated = [{ skillId: 'david/caveman', displayName: 'Zulu' }, { skillId: 'owner/alpha', displayName: 'Alpha' }];
  const all = [...curated, { skillId: 'owner/beta', displayName: 'Beta' }];
  marketplaceApi.catalogue.mockImplementation(async ({ scope }) => (scope === 'recommended'
    ? { skills: curated, total: curated.length, scope } : { skills: all, total: all.length }));
  const show = (activeSection) => render(<MarketplaceProvider><SkillHubContent activeSection={activeSection}
    agentOptions={[]} definition={{ skills: [] }} librarySkills={all} installedByID={new Map()} onChangeSection={() => {}} /></MarketplaceProvider>);
  await show('catalogue');
  expect(container.querySelector('.cc-skillhub-category-filter button').textContent).toBe('推荐');
  expect(button('推荐').getAttribute('aria-pressed')).toBe('true');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  const names = () => [...container.querySelectorAll('article h3')].map(node => node.textContent);
  expect(names()).toEqual(['Zulu', 'Alpha']);
  const artwork = container.querySelectorAll('.cc-skillhub-card-illustration img');
  expect(artwork).toHaveLength(1);
  expect(artwork[0].getAttribute('src')).toMatch(/\/skillhub\/recommended\/caveman\.webp$/);
  await act(async () => Simulate.error(artwork[0]));
  expect(container.querySelectorAll('.cc-skillhub-card-illustration svg')).toHaveLength(2);
  await click('全部');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect([...names()].sort()).toEqual(['Alpha', 'Beta', 'Zulu']);
  expect(container.querySelectorAll('.cc-skillhub-card-illustration img')).toHaveLength(0);
  await click('推荐');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(names()).toEqual(['Zulu', 'Alpha']);
});

it('keeps the workspace toolbar visible and sorts across every page of recommendations', async () => {
  vi.useFakeTimers();
  const older = { skillId: 'owner/alpha', displayName: 'Alpha', primaryCategory: 'office', publishedAt: '2026-01-01', uploadedAt: '2026-12-01' };
  const newer = { skillId: 'owner/zulu', displayName: 'Zulu', primaryCategory: 'development', publishedAt: '2026-11-01' };
  const extra = { skillId: 'owner/extra', displayName: 'Extra' };
  marketplaceApi.catalogue.mockImplementation(async ({ scope, cursor }) => scope === 'recommended'
    ? { scope, skills: cursor ? [newer] : [older], total: 2, nextCursor: cursor ? '' : 'page2' }
    : { skills: [extra, older, newer], total: 3 });
  const show = query => render(<MarketplaceProvider><SkillHubContent embedded activeSection='catalogue'
    query={query} agentOptions={[]} definition={{ skills: [] }} librarySkills={[]} installedByID={new Map()} /></MarketplaceProvider>);
  const names = () => [...container.querySelectorAll('article h3')].map(node => node.textContent);
  const choose = async (selector, label) => {
    await act(async () => container.querySelector(selector).click());
    const option = [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(node => node.textContent === label);
    await act(async () => option.click());
  };
  await show('');
  await click('推荐');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.querySelector('.cc-skillhub-search-toggle')).toBeTruthy();
  expect(container.querySelector('.cc-skillhub-sort-trigger').textContent).toBe('最近发布');
  expect(names()).toEqual(['Zulu', 'Alpha']);
  await act(async () => container.querySelector('.cc-skillhub-sort-trigger').click());
  const sortOptions = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
  expect(sortOptions.map(option => option.textContent)).toEqual(['最近发布', '最早发布']);
  await act(async () => sortOptions[1].click());
  expect(names()).toEqual(['Alpha', 'Zulu']);
  await choose('.cc-skillhub-category-trigger', '开发工具');
  expect(button('推荐').getAttribute('aria-pressed')).toBe('true');
  expect(names()).toEqual(['Zulu']);
  await choose('.cc-skillhub-category-trigger', '金融研究');
  expect(container.textContent).toContain('当前分类暂无推荐能力');
  await choose('.cc-skillhub-category-trigger', '开发工具');
  await show('Zulu');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(names()).toEqual(['Zulu']);
  await show('');
  await click('推荐');
  expect(container.querySelector('.cc-skillhub-category-trigger').textContent).toBe('开发工具');
  await choose('.cc-skillhub-category-trigger', '全部分类');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(names()).toEqual(['Alpha', 'Zulu', 'Extra']);
});

it('does not show the full catalogue as recommended if an older upstream ignores scope', async () => {
  vi.useFakeTimers();
  marketplaceApi.catalogue.mockResolvedValue({ skills: [{ skillId: 'not-selected' }], total: 1 });
  await render(<MarketplaceProvider><CatalogueHarness recommended /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.textContent).not.toContain('not-selected');
  expect(container.textContent).toContain('暂时无法读取推荐');
});
it.each(['disabled', 'probe failed', 'guest', 'old upstream', 'request failed'])(
  'keeps the legacy catalogue available when recommendations are unavailable (%s)',
  async (scenario) => {
    vi.useFakeTimers();
    const legacy = [{ skillId: 'owner/legacy', displayName: 'Legacy skill' }];
    if (scenario === 'disabled') marketplaceApi.capabilities.mockResolvedValue({ schemaVersion: 1, enabled: false });
    if (scenario === 'probe failed') marketplaceApi.capabilities.mockRejectedValue(new Error('Capabilities unavailable'));
    if (scenario === 'guest') setToken(null);
    marketplaceApi.catalogue.mockImplementation(async ({ scope }) => {
      if (scope !== 'recommended') return { skills: legacy, total: legacy.length };
      if (scenario === 'request failed') throw new Error('Recommendations unavailable');
      return { skills: [{ skillId: 'owner/ordinary', displayName: 'Ordinary skill' }], total: 1 };
    });
    await render(<MarketplaceProvider><SkillHubContent activeSection='catalogue'
      agentOptions={[]} definition={{ skills: [] }} librarySkills={legacy} installedByID={new Map()} /></MarketplaceProvider>);
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(button('全部').getAttribute('aria-pressed')).toBe('true');
    expect([...container.querySelectorAll('article h3')].map(node => node.textContent)).toEqual(['Legacy skill']);
    const scopes = () => marketplaceApi.catalogue.mock.calls.map(([request]) => request.scope);
    if (['old upstream', 'request failed'].includes(scenario)) {
      expect(container.textContent).toContain('推荐暂不可用，已切换到「全部」');
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(scopes()).toEqual(['recommended', undefined]);
      expect(container.textContent).toContain('Legacy skill');
    } else {
      expect(scopes()).toEqual([]);
    }
  },
);

it('keeps curated cards visible while a new recommended search loads', async () => {
  vi.useFakeTimers();
  const next = deferred();
  marketplaceApi.catalogue
    .mockResolvedValueOnce({ scope: 'recommended', skills: [{ skillId: 'owner/alpha' }], total: 1 })
    .mockReturnValueOnce(next.promise);
  const show = (query) => render(<MarketplaceProvider><CatalogueHarness recommended query={query} /></MarketplaceProvider>);
  await show('');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  await show('Zulu');
  expect(container.querySelector('pre').textContent).toContain('owner/alpha');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.querySelector('pre').textContent).toContain('owner/alpha');
  await act(async () => next.resolve({ scope: 'recommended', skills: [{ skillId: 'owner/zulu' }], total: 1 }));
  expect(container.querySelector('pre').textContent).toContain('owner/zulu');
  expect(container.querySelector('pre').textContent).not.toContain('owner/alpha');
});

it('loads every page for name/oldest sorting and caches the complete result', async () => {
  vi.useFakeTimers();
  const browseStateRef = { current: {} };
  marketplaceApi.catalogue
    .mockResolvedValueOnce({ skills: [{ skillId: 'zulu' }], total: 3, nextCursor: 'page2' })
    .mockResolvedValueOnce({ skills: [{ skillId: 'beta' }], total: 3, nextCursor: 'page3' })
    .mockResolvedValueOnce({ skills: [{ skillId: 'alpha' }], total: 3, nextCursor: null });
  await render(<MarketplaceProvider browseStateRef={browseStateRef}><CatalogueHarness loadAll /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(marketplaceApi.catalogue).toHaveBeenCalledTimes(3);
  expect(marketplaceApi.catalogue.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, 'page2', 'page3']);
  expect(browseStateRef.current.marketplace.data).toMatchObject({
    skills: [{ skillId: 'zulu' }, { skillId: 'beta' }, { skillId: 'alpha' }], pageCount: 3, cursor: '',
  });
  expect(container.querySelector('pre').textContent).toContain('alpha');
});

it('cancels a full-catalogue sort when its filter changes', async () => {
  vi.useFakeTimers();
  const oldPage = deferred();
  marketplaceApi.catalogue
    .mockResolvedValueOnce({ skills: [{ skillId: 'old-first' }], total: 2, nextCursor: 'old-next' })
    .mockReturnValueOnce(oldPage.promise)
    .mockResolvedValueOnce({ skills: [{ skillId: 'fresh' }], total: 1 });
  await render(<MarketplaceProvider><CatalogueHarness loadAll query='old' /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  const signal = marketplaceApi.catalogue.mock.calls[1][1];
  await render(<MarketplaceProvider><CatalogueHarness loadAll query='new' /></MarketplaceProvider>);
  expect(signal.aborted).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  await act(async () => oldPage.resolve({ skills: [{ skillId: 'old-last' }], total: 2 }));
  expect(container.querySelector('pre').textContent).toContain('fresh');
  expect(container.querySelector('pre').textContent).not.toContain('old-');
});

it('discloses an incomplete sort when a later catalogue page fails and allows retry', async () => {
  vi.useFakeTimers();
  marketplaceApi.catalogue
    .mockResolvedValueOnce({ skills: [{ skillId: 'first' }], total: 2, nextCursor: 'next' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ skills: [{ skillId: 'first' }, { skillId: 'last' }], total: 2 });
  await render(<MarketplaceProvider><CatalogueHarness loadAll /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.textContent).toContain('完整能力库暂未加载完成');
  await click('重试分类');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.querySelector('pre').textContent).toContain('last');
  expect(container.textContent).not.toContain('完整能力库暂未加载完成');
});

it('paginates with name-only filters, renders global category counts, restarts stale cursors', async () => {
  vi.useFakeTimers();
  marketplaceApi.catalogue.mockResolvedValueOnce({ skills: [{ skillId: 'one' }], total: 2, nextCursor: 'next', categoryCounts: [{ category: 'documents', count: 2 }] })
    .mockRejectedValueOnce({ status: 409 })
    .mockResolvedValueOnce({ skills: [{ skillId: 'new' }], total: 1, nextCursor: null });
  await render(<MarketplaceProvider><CatalogueHarness query='read' /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(260));
  expect(marketplaceApi.catalogue.mock.calls[0][0]).toMatchObject({ q: 'read', search_mode: 'name', limit: '30' });
  expect(container.textContent).toContain('文档与写作2');
  await click('more'); await act(async () => vi.advanceTimersByTimeAsync(260));
  expect(marketplaceApi.catalogue.mock.calls[1][0].cursor).toBe('next'); expect(marketplaceApi.catalogue.mock.calls[2][0].cursor).toBeUndefined();
  expect(container.querySelector('pre').textContent).toContain('new'); expect(container.querySelector('pre').textContent).not.toContain('one');
});

it('ignores old catalogue responses after filter change', async () => {
  vi.useFakeTimers(); const old = deferred();
  marketplaceApi.catalogue.mockReturnValueOnce(old.promise).mockResolvedValue({ skills: [{ skillId: 'fresh' }], total: 1 });
  await render(<MarketplaceProvider><CatalogueHarness query='old' /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(260));
  await render(<MarketplaceProvider><CatalogueHarness query='new' /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(260));
  await act(async () => old.resolve({ skills: [{ skillId: 'stale' }], total: 1 }));
  expect(container.querySelector('pre').textContent).toContain('fresh'); expect(container.querySelector('pre').textContent).not.toContain('stale');
});

it('restores cached catalogue pages immediately and preserves them through a failed background refresh', async () => {
  vi.useFakeTimers();
  const browseStateRef = { current: {} };
  marketplaceApi.catalogue
    .mockResolvedValueOnce({ skills: [{ skillId: 'one' }], total: 2, nextCursor: 'next' })
    .mockResolvedValueOnce({ skills: [{ skillId: 'two' }], total: 2 })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ skills: [{ skillId: 'fresh-one' }], total: 2, nextCursor: 'fresh-next' })
    .mockResolvedValueOnce({ skills: [{ skillId: 'fresh-two' }], total: 2 });
  const view = <MarketplaceProvider browseStateRef={browseStateRef}><CatalogueHarness query='read' /></MarketplaceProvider>;
  await render(view);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  await click('more');
  expect(browseStateRef.current.marketplace.data.pageCount).toBe(2);
  await render(null);
  const capabilities = deferred();
  marketplaceApi.capabilities.mockReturnValueOnce(capabilities.promise);
  await render(view);
  expect(container.querySelector('pre').textContent).toContain('one');
  expect(container.querySelector('pre').textContent).toContain('two');
  expect(marketplaceApi.catalogue).toHaveBeenCalledTimes(2);
  await act(async () => capabilities.resolve({ schemaVersion: 1, enabled: true }));
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.textContent).toContain('已保留上次加载的能力');
  expect(container.querySelector('pre').textContent).toContain('two');
  await click('重试分类');
  // Explicit retry also keeps the visible list during its debounce window.
  expect(container.querySelector('pre').textContent).toContain('two');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.querySelector('pre').textContent).toContain('fresh-one');
  expect(container.querySelector('pre').textContent).toContain('fresh-two');
  expect(marketplaceApi.catalogue.mock.calls[4][0].cursor).toBe('fresh-next');
  expect(container.textContent).not.toContain('刷新暂不可用');
});

it('does not restore a catalogue from another authenticated session', async () => {
  vi.useFakeTimers();
  const browseStateRef = { current: {} };
  marketplaceApi.catalogue.mockResolvedValueOnce({ skills: [{ skillId: 'private-old' }], total: 1 });
  const view = <MarketplaceProvider browseStateRef={browseStateRef}><CatalogueHarness /></MarketplaceProvider>;
  await render(view);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  await render(null);
  setToken('another-user');
  const pending = deferred();
  marketplaceApi.catalogue.mockReturnValueOnce(pending.promise);
  await render(view);
  expect(container.textContent).not.toContain('private-old');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  await act(async () => pending.resolve({ skills: [{ skillId: 'new-session' }], total: 1 }));
  expect(container.querySelector('pre').textContent).toContain('new-session');
  expect(browseStateRef.current.marketplace.authRevision).toBe(getAuthRevision());
});

it('does not persist a late catalogue result after leaving the page', async () => {
  vi.useFakeTimers();
  const pending = deferred();
  const browseStateRef = { current: {} };
  marketplaceApi.catalogue.mockReturnValueOnce(pending.promise);
  await render(<MarketplaceProvider browseStateRef={browseStateRef}><CatalogueHarness /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  await render(null);
  await act(async () => pending.resolve({ skills: [{ skillId: 'late' }], total: 1 }));
  expect(browseStateRef.current.marketplace).toBeUndefined();
});

const cachedCatalogue = () => ({ current: { marketplace: {
  authRevision: getAuthRevision(), filterKey: JSON.stringify(['', '']), category: '',
  data: { skills: [{ skillId: 'cached' }], total: 1, cursor: '', counts: {}, pageCount: 1 },
} } });

it('keeps catalogue display but no write capability when capability discovery temporarily fails', async () => {
  vi.useFakeTimers();
  const browseStateRef = cachedCatalogue();
  function AccessHarness() {
    const permissions = useMarketplace();
    const market = useMarketplaceCatalogue('');
    return <><pre>{JSON.stringify(market.state?.skills)}</pre><p>{market.state?.error}</p>
      <button disabled={!permissions.writesEnabled}>write</button><button onClick={market.refresh}>retry</button></>;
  }
  marketplaceApi.capabilities.mockRejectedValueOnce(new Error('offline'));
  await render(<MarketplaceProvider browseStateRef={browseStateRef}><AccessHarness /></MarketplaceProvider>);
  expect(container.querySelector('pre').textContent).toContain('cached');
  expect(container.textContent).toContain('暂时无法确认能力库服务状态');
  expect(button('write').disabled).toBe(true);
  expect(marketplaceApi.catalogue).not.toHaveBeenCalled();
  marketplaceApi.catalogue.mockResolvedValue({ skills: [{ skillId: 'fresh' }], total: 1 });
  await click('retry');
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(marketplaceApi.capabilities).toHaveBeenCalledTimes(2);
  expect(container.querySelector('pre').textContent).toContain('fresh');
});

it.each([401, 403])('clears a cached catalogue after a %s permission rejection', async status => {
  vi.useFakeTimers();
  const browseStateRef = cachedCatalogue();
  marketplaceApi.catalogue.mockRejectedValueOnce({ status });
  await render(<MarketplaceProvider browseStateRef={browseStateRef}><CatalogueHarness /></MarketplaceProvider>);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(container.querySelector('pre').textContent).not.toContain('cached');
  expect(container.textContent).toContain('当前能力库不可访问');
  expect(browseStateRef.current.marketplace).toBeUndefined();
});

it.each([401, 403, 'disabled'])('does not retain the optional catalogue when capability access is %s', async status => {
  const browseStateRef = cachedCatalogue();
  if (status === 'disabled') marketplaceApi.capabilities.mockResolvedValueOnce({ schemaVersion: 1, enabled: false });
  else marketplaceApi.capabilities.mockRejectedValueOnce({ status });
  await render(<MarketplaceProvider browseStateRef={browseStateRef}><CatalogueHarness /></MarketplaceProvider>);
  expect(container.querySelector('pre').textContent).not.toContain('cached');
  expect(browseStateRef.current.marketplace).toBeUndefined();
});

it('preserves local priority and independent same-name publishers in the full catalogue', () => {
  const local = { skillId: 'local:shimo', cloudSkillId: target.skillId, latestVersion: '1.0.5', isLocalSkill: true, canBind: true };
  const cloud = { skillId: target.skillId, latestVersion: '1.0.6' };
  const other = { skillId: 'other/shimo', latestVersion: '1.0.6' };
  expect(mergeMarketplaceLibrary([local], [cloud, other], '')).toEqual([local, other]);
  expect(mergeMarketplaceLibrary([local], [cloud], 'documents')).toEqual([cloud]);
});

it('a definite validation rejection permits correcting fields without reload', async () => {
  marketplaceApi.save.mockRejectedValue({ status: 400 });
  await render(<IntroductionEditor target={target} initialHead={head(1)} />);
  await click('保存草稿并预览');
  expect(container.querySelector('fieldset').disabled).toBe(false);
  expect(button('保存草稿并预览').disabled).toBe(false);
  expect(marketplaceApi.save).toHaveBeenCalledTimes(1);
});

it('rejects a wrong-version mutation result and never offers to publish it', async () => {
  marketplaceApi.save.mockResolvedValue({ presentation: { ...head(2), version: '2.0.0' } });
  await render(<IntroductionEditor target={target} initialHead={head(1)} />);
  await click('保存草稿并预览');
  expect(button('确认发布介绍')).toBeUndefined(); expect(button('保存草稿并预览').disabled).toBe(true);
});

it('does not double submit while a save is pending', async () => {
  const pending = deferred(); marketplaceApi.save.mockReturnValue(pending.promise);
  await render(<IntroductionEditor target={target} initialHead={head(1)} />);
  await click('保存草稿并预览'); await click('保存草稿并预览');
  expect(marketplaceApi.save).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve({ presentation: head(2) }));
});

function NavigationHarness({ action }) {
  const { navigate } = useMarketplace();
  return <><button onClick={() => navigate(action)}>切换测试 Bot</button><IntroductionEditor target={target} initialHead={head(1)} /></>;
}
it('asks before switching capability tabs with unsaved introduction and respects cancellation', async () => {
  const changeSection = vi.fn(); window.confirm.mockReturnValue(false);
  await render(<MarketplaceProvider>
    <SkillHubContent
      agentOptions={[{ value: '42', label: 'Owner Bot', updateCount: 1 }]}
      selectedBotUID='42' definition={{ skills: [] }} activeSection='added'
      librarySkills={[]}
      onChangeSection={changeSection} onSelectAgent={() => {}}
    />
    <IntroductionEditor target={target} initialHead={head(1)} />
  </MarketplaceProvider>);
  await act(async () => Simulate.change(container.querySelector('textarea'), { target: { value: 'unsaved' } }));
  const catalogueTab = container.querySelector('#skillhub-catalogue-tab');
  await act(async () => catalogueTab.click());
  expect(changeSection).not.toHaveBeenCalled();
  expect(container.querySelector('textarea').value).toBe('unsaved');
  window.confirm.mockReturnValue(true);
  await act(async () => catalogueTab.click());
  expect(changeSection).toHaveBeenCalledWith('catalogue');
});
it('asks before switching bots with unsaved introduction and respects cancellation', async () => {
  const navigate = vi.fn(); window.confirm.mockReturnValue(false);
  await render(<MarketplaceProvider><NavigationHarness action={navigate} /></MarketplaceProvider>);
  await act(async () => Simulate.change(container.querySelector('textarea'), { target: { value: 'unsaved' } }));
  await click('切换测试 Bot'); expect(navigate).not.toHaveBeenCalled();
  window.confirm.mockReturnValue(true); await click('切换测试 Bot'); expect(navigate).toHaveBeenCalledTimes(1);
});
