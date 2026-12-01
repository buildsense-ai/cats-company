import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import SkillHubContent from './skillhub-content';
import { skillUploadedTimestamp } from './skillhub-categories';
import { readSkillSort, writeSkillSort, skillAddedTimestamp, sortSkills } from './skillhub-sort';

const skills = [
  { skillId: 'owner/b', displayName: 'Beta', addedAt: '2026-11-02', publishedAt: '2026-11-01' },
  { skillId: 'owner/a', displayName: 'Alpha', addedAt: '2026-11-01', publishedAt: '2026-11-02' },
  { skillId: 'owner/z', displayName: 'Zulu' },
  { skillId: 'owner/c', displayName: 'Charlie', addedAt: 'invalid' },
];
const ids = values => values.map(skill => skill.skillId.split('/')[1]);

beforeEach(() => localStorage.clear());

it('keeps unknown dates last in both directions and resolves ties by name then ID', () => {
  const sort = order => ids(sortSkills(skills, { order, timeOf: skillAddedTimestamp }));
  expect(sort('time-desc')).toEqual(['b', 'a', 'c', 'z']);
  expect(sort('time-asc')).toEqual(['a', 'b', 'c', 'z']);
  expect(ids(skills)).toEqual(['b', 'a', 'z', 'c']);
  expect(ids(sortSkills([
    { skillId: 'owner/b', displayName: 'Same', addedAt: '2026-11-01' },
    { skillId: 'owner/a', displayName: 'Same', addedAt: '2026-11-01' },
  ], { timeOf: skillAddedTimestamp }))).toEqual(['a', 'b']);
});

it('uses addition time for Agent skills and publication time for the library', () => {
  expect(ids(sortSkills(skills, { timeOf: skillAddedTimestamp }))).toEqual(['b', 'a', 'c', 'z']);
  expect(ids(sortSkills(skills, { timeOf: skillUploadedTimestamp }))).toEqual(['a', 'b', 'c', 'z']);
});

it('resolves equal dates by localized name, with Chinese pinyin and natural numbers', () => {
  const entries = [
    { skillId: 'owner/z', displayName: 'Zulu', translations: { 'zh-CN': { name: '阿尔法' } } },
    { skillId: 'owner/a', displayName: 'Alpha', translations: { 'zh-CN': { name: '北京' } } },
  ];
  expect(ids(sortSkills(entries, { timeOf: skillAddedTimestamp }))).toEqual(['a', 'z']);
  expect(ids(sortSkills(entries, { language: 'zh-CN', timeOf: skillAddedTimestamp }))).toEqual(['z', 'a']);
  expect(sortSkills([{ displayName: 'Skill 10' }, { displayName: 'skill 2' }], {
    timeOf: skillAddedTimestamp,
  }).map(skill => skill.displayName)).toEqual(['skill 2', 'Skill 10']);
});

it('isolates saved preferences by user and tab and tolerates unavailable storage', () => {
  writeSkillSort('7', 'added', 'time-asc');
  expect(readSkillSort('7', 'added')).toBe('time-asc');
  expect(readSkillSort('7', 'catalogue')).toBe('time-desc');
  expect(readSkillSort('8', 'added')).toBe('time-desc');
  for (const retired of ['name-asc', 'name-desc', 'unknown']) {
    localStorage.setItem('catsco.skillhub.sort.7.added', retired);
    expect(readSkillSort('7', 'added')).toBe('time-desc');
  }
  const getter = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  const setter = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  try {
    expect(readSkillSort('7', 'added')).toBe('time-desc');
    expect(() => writeSkillSort('7', 'added', 'time-asc')).not.toThrow();
  } finally { getter.mockRestore(); setter.mockRestore(); }
});

describe('sorting controls', () => {
  let container; let root;
  let section; let query;
  const names = () => [...container.querySelectorAll('article h3')].map(node => node.textContent);
  const selectAll = async () => act(async () => {
    [...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === '全部').click();
  });
  const render = async (owner = '7', props = {}) => {
    await act(async () => root.render(<SkillHubContent
      activeSection={section} categoryOwnerUID={owner} selectedBotUID='42'
      agentOptions={[{ value: '42', label: 'David' }]} definition={{ skills }}
      definitionReady installedByID={new Map()} librarySkills={skills}
      addedSkillPresentationByID={new Map(skills.map(skill => [skill.skillId, { label: skill.displayName, details: skill }]))}
      addedSkillQuery={query} query={query}
      onChangeSection={value => { section = value; }} onSelectAgent={() => {}}
      onAddedSkillQuery={() => {}} onQueryChange={() => {}} onSearch={() => {}}
      {...props}
    />));
  };
  const choose = async label => {
    await act(async () => container.querySelector('.cc-skillhub-sort-trigger').click());
    const options = document.querySelector('[role="listbox"][aria-label="Skill 排序方式"]');
    const option = [...options.querySelectorAll('[role="option"]')].find(node => node.textContent === label);
    await act(async () => option.click());
  };
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div'); document.body.appendChild(container);
    root = createRoot(container); section = 'added'; query = '';
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

  it('uses recent additions in the combined page even with an older sort preference', async () => {
    writeSkillSort('7', 'added', 'time-asc');
    localStorage.setItem('catsco.skillhub.sort.7.catalogue', 'name-desc');
    const agentPickerContainer = document.createElement('div');
    const props = { embedded: true, agentPickerContainer };
    await render('7', props);

    expect(names()).toEqual(['Beta', 'Alpha', 'Charlie', 'Zulu']);
    expect(container.querySelector('.cc-skillhub-sort-trigger')).toBeNull();
    expect(agentPickerContainer.querySelector('.cc-skillhub-agent-select-trigger')).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-agent-select-trigger')).toBeNull();
    expect(readSkillSort('7', 'added')).toBe('time-asc');
    expect(container.querySelector('.cc-skillhub-category-toolbar')).toBeNull();

    expect(container.querySelector('[aria-label="分类：全部分类"]')).toBeTruthy();
    expect(container.querySelector('[aria-label="介绍语言"]')).toBeNull();
    section = 'catalogue';
    await render('7', props);
    expect(container.querySelector('[aria-label="排序：最近发布"]')).toBeTruthy();
    await choose('最早发布');
    expect(readSkillSort('7', 'catalogue')).toBe('time-asc');
  });

  it('selects categories directly and preserves separate selections across tabs', async () => {
    const props = { embedded: true, browseStateRef: { current: {} } };
    const category = () => container.querySelector('.cc-skillhub-category-trigger');
    const select = async label => {
      await act(async () => category().click());
      const menu = document.querySelector('[role="listbox"][aria-label="能力分类"]');
      await act(async () => [...menu.querySelectorAll('[role="option"]')].find(option => option.textContent === label).click());
    };
    await render('7', props);
    await select('其他');
    expect(category().textContent).toContain('其他');
    section = 'catalogue';
    await render('7', props);
    expect(category().textContent).toContain('全部分类');
    section = 'added';
    await render('7', props);
    expect(category().textContent).toContain('其他');
    await select('全部分类');
    expect(document.activeElement).toBe(category());
  });

  it('keeps a single search action after repeated tab changes', async () => {
    for (const next of ['added', 'catalogue', 'added', 'catalogue', 'added', 'catalogue']) {
      section = next;
      await render('7', { embedded: true });
      const toolbar = container.querySelector('.cc-skillhub-navigation-tools');
      expect(toolbar.querySelectorAll('.cc-skillhub-search-toggle')).toHaveLength(1);
      expect(toolbar.querySelectorAll('.cc-skillhub-category-trigger')).toHaveLength(1);
    }
  });

  it('keeps empty inventory controls out of view and supplies retry for a failed definition load', async () => {
    const onRefreshDefinition = vi.fn();
    const props = { embedded: true, definition: { skills: [] }, onRefreshDefinition };
    await render('7', props);
    expect(container.querySelector('.cc-skillhub-navigation-tools')).toBeNull();
    expect(container.querySelector('#skillhub-added-tab span')).toBeNull();
    expect(container.querySelector('.cc-skillhub-empty-added button')?.textContent).toBe('浏览能力库');

    await render('7', { ...props, definitionReady: false, definitionError: '读取失败' });
    const retry = container.querySelector('[role="alert"] button');
    expect(retry?.textContent).toBe('重试');
    await act(async () => retry.click());
    expect(onRefreshDefinition).toHaveBeenCalledTimes(1);
  });

  it('retains independent tab choices across searches, rerenders and remounts', async () => {
    await render();
    expect(names()).toEqual(['Beta', 'Alpha', 'Charlie', 'Zulu']);
    const tools = container.querySelector('.cc-skillhub-navigation-tools');
    expect(tools.querySelector('.cc-skillhub-language')).toBeNull();
    expect(tools.querySelector('.cc-skillhub-search-toggle')).toBeTruthy();
    expect(tools.lastElementChild.className).toContain('cc-skillhub-sort');
    expect(container.querySelector('[aria-label="能力介绍语言"]')).toBeNull();
    await choose('最早添加');
    expect(names()).toEqual(['Alpha', 'Beta', 'Charlie', 'Zulu']);
    expect(container.querySelector('.cc-skillhub-sort-trigger').getAttribute('aria-label')).toBe('排序：最早添加');
    query = 'Alpha'; await render(); expect(names()).toEqual(['Alpha']);
    query = ''; section = 'catalogue'; await render();
    await selectAll();
    expect(names()).toEqual(['Alpha', 'Beta', 'Charlie', 'Zulu']);
    await choose('最早发布');
    expect(names()).toEqual(['Beta', 'Alpha', 'Charlie', 'Zulu']);
    section = 'added'; await render();
    expect(names()).toEqual(['Alpha', 'Beta', 'Charlie', 'Zulu']);
    await act(async () => root.render(null));
    await render();
    expect(names()).toEqual(['Alpha', 'Beta', 'Charlie', 'Zulu']);
    await render('8');
    expect(names()).toEqual(['Beta', 'Alpha', 'Charlie', 'Zulu']);
  });

  it('uses the visible Chinese name when publication dates are missing', async () => {
    const translations = [
      { skillId: 'owner/z', displayName: 'Zulu', translations: { 'zh-CN': { name: '阿尔法' } } },
      { skillId: 'owner/a', displayName: 'Alpha', translations: { 'zh-CN': { name: '北京' } } },
    ];
    section = 'catalogue';
    await act(async () => root.render(<SkillHubContent
      activeSection={section} categoryOwnerUID='7' selectedBotUID='42'
      agentOptions={[]} definition={{ skills: [] }} installedByID={new Map()} librarySkills={translations}
    />));
    await selectAll();
    await choose('最早发布');
    expect(names()).toEqual(['阿尔法', '北京']);
  });

  it('expands search on demand and restores the button on Escape or empty blur', async () => {
    await render();
    expect(container.querySelector('#cc-skillhub-added-search-input')).toBeNull();
    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    const input = container.querySelector('#cc-skillhub-added-search-input');
    expect(document.activeElement).toBe(input);
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(container.querySelector('.cc-skillhub-search-toggle')).toBeTruthy();
    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    await act(async () => container.querySelector('.cc-skillhub-sort-trigger').focus());
    expect(container.querySelector('.cc-skillhub-search-toggle')).toBeTruthy();
    expect(container.querySelector('#cc-skillhub-added-search-input')).toBeNull();
  });

  it('marks updates without overriding dates, category or search in either view', async () => {
    const entries = [
      { skillId: 'owner/alpha', displayName: 'Alpha', addedAt: '2026-11-12', primaryCategory: 'office' },
      { skillId: 'owner/zulu', displayName: 'Zulu', primaryCategory: 'development' },
      { skillId: 'owner/beta', displayName: 'Beta', addedAt: '2026-10-01', primaryCategory: 'development' },
    ];
    const references = entries.map(skill => ({ ...skill, source: 'skillhub', version: '1.0.0', contentHash: 'a'.repeat(64) }));
    const catalogue = entries.map(skill => ({ ...skill, publishedAt: skill.addedAt, latestVersion: skill.displayName === 'Alpha' ? '1.0.0' : '2.0.0', contentHash: 'a'.repeat(64) }));
    const present = async (activeSection, search = '') => {
      await act(async () => root.render(<SkillHubContent
        activeSection={activeSection} categoryOwnerUID='7' selectedBotUID='42'
        agentOptions={[]} definition={{ skills: references }} definitionReady
        librarySkills={catalogue} installedByID={new Map(references.map(skill => [skill.skillId, skill]))}
        addedSkillPresentationByID={new Map(catalogue.map(skill => [skill.skillId, { label: skill.displayName, details: skill }]))}
        addedSkillQuery={search} query={search} onChangeSection={() => {}}
        onAddedSkillQuery={() => {}} onQueryChange={() => {}}
      />));
    };
    for (const activeSection of ['added', 'catalogue']) {
      await present(activeSection);
      if (activeSection === 'catalogue') await selectAll();
      expect(names()).toEqual(['Alpha', 'Beta', 'Zulu']);
      expect(container.querySelectorAll('.cc-skillhub-card.is-updatable')).toHaveLength(2);
      expect(container.querySelector('.cc-skillhub-updates-filter')).toBeNull();
      await choose(activeSection === 'added' ? '最早添加' : '最早发布');
      expect(names()).toEqual(['Beta', 'Alpha', 'Zulu']);
      await act(async () => [...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === '办公协作').click());
      expect(names()).toEqual(['Alpha']);
      await act(async () => [...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === '全部').click());
      await present(activeSection, 'Alpha');
      expect(names()).toEqual(['Alpha']);
    }
  });
});
