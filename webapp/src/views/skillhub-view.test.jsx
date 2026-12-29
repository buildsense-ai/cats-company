import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import SkillHubView, {
  assertSkillHubDeviceResult,
  isRetryableSkillHubDeviceListError,
  isRetryableSkillHubSwitchError,
  isSkillHubWorkspaceSwitchingError,
  buildSkillLibrary,
  normalizeOwnedBots,
  normalizeAccessibleBots,
  buildCurrentAgentSkills,
  resolveLocalSkillForAgentSkill,
  normalizeViewerSkills,
  normalizeSkillVersionHistory,
  normalizeSkillHubDevices,
  resolveSkillHubRuntimeRouteForBot,
  resolveAutomaticSkillHubDeviceID,
  resolveSkillHubDevicesForBot,
  normalizeLocalSkills,
  normalizeSkillHubSkills,
  isLocalSkillShared,
  readRememberedSkillHubBotUID,
  rememberSkillHubBotUID,
  resolvePreferredSkillHubBotUID,
  resolveAddedSkillPresentation,
  hasExactLocalSkillReference,
  resolveSkillHubEntry,
  resolveSharedSkillHubMetadata,
  upsertSkillRef,
  collectSkillHubWorkspacePages,
  waitForSkillHubWorkspaceAfterSwitch,
  waitForPublishedSkillHubEntry,
  waitForSkillHubPublicationSource,
  assertSkillHubPublicationAdmission,
  shouldUseDurablePublicationUI,
  shouldUseDurablePublicationCommitUI,
  skillHubPublicationErrorCode,
  waitForSkillHubPublicationCommitStatus,
} from './skillhub-view';
import { api, isCurrentAuthSession, requestSkillHubDeviceTool } from '../api';
import { FeedbackProvider } from '../components/feedback-system';
import SkillHubContent, { resolveRuntimeSkillPresentation } from './skillhub-content';
import {
  formatSkillHubPublisher,
  isPrivateSkillHubReference,
} from '../utils/skillhub-entry';

vi.mock('../api', () => ({
  getToken: vi.fn(() => 'session'),
  getAuthRevision: vi.fn(() => 1),
  isCurrentAuthSession: vi.fn(() => true),
  api: {
    getAgentSkills: vi.fn(),
    getAgentSkillVersions: vi.fn(),
    getMyBots: vi.fn(),
    getBotDefinitionSkills: vi.fn(),
    updateBotDefinitionSkills: vi.fn(),
    syncSkillHubPublisherProfile: vi.fn(),
    searchSkillHubSkills: vi.fn(),
    getSkillHubSkill: vi.fn(),
    getSkillHubVersions: vi.fn(),
    getSkillHubVersion: vi.fn(),
    getDevices: vi.fn(),
    getBotBodyStatus: vi.fn(),
    switchLocalBot: vi.fn(),
    getLocalCatsStatus: vi.fn(),
    getLocalSkills: vi.fn(),
    getLocalStatusDetails: vi.fn(),
    shareLocalSkill: vi.fn(),
    getSkillHubPublicationCapabilities: vi.fn(),
    getSkillHubPublicationEntryByRequest: vi.fn(),
    getSkillHubPublicationSourceStatus: vi.fn(),
    getSkillHubPublicationCaptureStatus: vi.fn(),
    getSkillHubPublicationCloudStatus: vi.fn(),
    getSkillHubPublicationValidationReport: vi.fn(),
    planSkillHubPublicationCommit: vi.fn(),
    confirmSkillHubPublicationCommit: vi.fn(),
    getSkillHubPublicationCommitStatus: vi.fn(),
  },
  requestSkillHubDeviceTool: vi.fn(),
}));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function addButton(container) {
  return [...container.querySelectorAll('.cc-skillhub-card button')]
    .find((button) => button.textContent.includes('添加'));
}

describe('SkillHubView', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    globalThis.localStorage?.clear();
    globalThis.sessionStorage?.clear();
    api.getSkillHubPublicationEntryByRequest.mockReset();
    api.getSkillHubPublicationSourceStatus.mockReset();
    api.getSkillHubPublicationCaptureStatus.mockReset();
    api.getSkillHubPublicationCloudStatus.mockReset();
    api.getSkillHubPublicationValidationReport.mockReset();
    api.planSkillHubPublicationCommit.mockReset();
    api.confirmSkillHubPublicationCommit.mockReset();
    api.getSkillHubPublicationCommitStatus.mockReset();
    api.syncSkillHubPublisherProfile.mockResolvedValue({ synced: true });
    api.getSkillHubPublicationCapabilities.mockResolvedValue({ workspaceDurableCreateEnabled: false });
    api.getMyBots.mockResolvedValue({
      bots: [
        { uid: 42, display_name: 'Owner Bot', relation: 'owner', is_owner: true },
        { uid: 43, display_name: 'Friend Bot', relation: 'friend', is_owner: false, owner_id: 99 },
      ],
    });
    api.getAgentSkills.mockResolvedValue({
      botId: '43',
      skills_visibility: 'owner',
      skills: [{
        source: 'skillhub',
        skillId: 'private/review',
        version: 'v2',
        displayName: 'cloud-html-artifact',
        description: '把网页发布为可分享的应用。',
        revisionNumber: 2,
        lastChangedBy: 'lin',
        lastChangedAt: '2026-08-22T02:03:04Z',
        changeSource: 'conversation_mutation',
      }],
    });
    api.getAgentSkillVersions.mockResolvedValue({
      botId: '43',
      skillId: 'private/review',
      currentVersion: 'v2',
      versions: [{
        source: 'skillhub',
        skillId: 'private/review',
        version: 'v2',
        displayName: 'cloud-html-artifact',
        revisionNumber: 2,
        lastChangedBy: '修改者未记录',
        lastChangedAt: '2026-08-22T02:03:04Z',
        changeSource: 'conversation_mutation',
        current: true,
      }, {
        source: 'skillhub',
        skillId: 'private/review',
        version: 'v1',
        displayName: 'cloud-html-artifact',
        revisionNumber: 1,
        lastChangedBy: 'Bot 自动同步',
        lastChangedAt: '2026-08-20T02:03:04Z',
        changeSource: 'runtime_backup',
      }],
    });
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{ source: 'skillhub', skillId: 'tools/review', version: '1.0.0', contentHash: 'a'.repeat(64) }],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'tools/summarize',
        name: 'Summarize',
        description: 'Summarize text',
        author: { name: 'arrowhaken', displayName: 'arrowhaken1', catsCoUid: '85' },
        latestVersion: '2.0.0',
        publishedAt: '2026-08-20T02:03:04Z',
        contentHash: 'b'.repeat(64),
      }],
    });
    api.updateBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 4,
      skills: [
        { source: 'skillhub', skillId: 'tools/review', version: '1.0.0', contentHash: 'a'.repeat(64) },
        { source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'b'.repeat(64) },
      ],
    });
    api.getSkillHubVersion.mockResolvedValue({
      version: {
        id: 'alice/local-demo',
        version: '1.0.0',
        contentHash: 'd'.repeat(64),
      },
    });
    api.getSkillHubVersions.mockResolvedValue({
      versions: [{
        skillId: 'tools/review',
        latestVersion: '1.0.0',
        author: { name: 'arrowhaken', displayName: 'arrowhaken1', catsCoUid: '85' },
        publishedAt: '2026-08-20T02:03:04Z',
      }],
    });
    api.getDevices.mockResolvedValue({ devices: [] });
    api.getBotBodyStatus.mockResolvedValue({ bot_uid: 42, state: 'unbound', active: false, bound: false });
    api.getLocalSkills.mockResolvedValue({ skills: [] });
    api.shareLocalSkill.mockResolvedValue({});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  it('normalizes accessible owner and friend bots and merges local-only skills', () => {
    expect(normalizeAccessibleBots({ agents: [
      { uid: 42, relation: 'owner' },
      { uid: 43, relation: 'friend', owner_id: 99 },
      { uid: 44, display_name: 'Human Friend', relation: 'friend', is_bot: true },
    ] }, 7).map((bot) => bot.relation)).toEqual(['owner', 'friend']);
    expect(buildCurrentAgentSkills([
      { skillId: 'tools/review', version: '1' },
    ], [{ name: 'draft', localSkillId: 'draft' }])).toEqual(expect.arrayContaining([
      expect.objectContaining({ skillId: 'tools/review', formal: true }),
      expect.objectContaining({ skillId: 'local:draft', localOnly: true }),
    ]));
    expect(normalizeViewerSkills({ skills: [{ skillId: 'private/review', version: 'v2' }] })[0]).toMatchObject({
      skillId: 'private/review', version: 'v2',
    });
    expect(normalizeSkillVersionHistory({
      currentVersion: 'v2',
      versions: [{
        skillId: 'private/review', version: 'v2', revisionNumber: 2,
        lastChangedBy: 'lin', lastChangedAt: '2026-08-22T02:03:04Z',
      }],
      nextBeforeRevisionNumber: 2,
    }, { privateReference: true })).toMatchObject({
      versions: [expect.objectContaining({
        version: 'v2', revisionNumber: 2, author: 'lin', current: true, privateReference: true,
      })],
      nextBeforeRevisionNumber: 2,
    });
    expect(normalizeSkillVersionHistory({
      versions: [{
        skillId: 'arrowhaken/review',
        version: '1.0.0',
        author: { name: 'arrowhaken', displayName: 'arrowhaken1', catsCoUid: '85' },
      }],
    })).toMatchObject({
      versions: [expect.objectContaining({
        author: 'arrowhaken1', publisherDisplayName: 'arrowhaken1', publisherUid: '85',
      })],
    });
    const merged = buildCurrentAgentSkills([], [{ name: 'draft', localSkillId: 'draft-id' }]);
    expect(resolveLocalSkillForAgentSkill(merged[0], [{ name: 'draft', localSkillId: 'draft-id' }]))
      .toMatchObject({ localSkillId: 'draft-id' });
  });

  it('preserves nested runtime metadata for local-only capability search', () => {
    expect(buildCurrentAgentSkills([], [{
      name: 'OCR Reader',
      relativePath: 'tools/ocr_reader',
      localSkillId: 'tools/ocr_reader',
    }])).toEqual([expect.objectContaining({
      skillId: 'local:tools/ocr_reader',
      relativePath: 'tools/ocr_reader',
    })]);
  });

  it('matches a Runtime Skill only when its SkillHub reference is exact', () => {
    const configured = {
      skillId: 'tools/review',
      version: '1.0.0',
      contentHash: 'a'.repeat(64),
    };
    const exact = {
      name: 'review',
      skillHub: { reference: { ...configured } },
    };
    const olderVersion = {
      localSkillId: 'review-old-local',
      name: 'review-old',
      skillHub: { reference: { ...configured, version: '0.9.0' } },
    };
    const differentContent = {
      name: 'review-different-content',
      skillHub: { reference: { ...configured, contentHash: 'b'.repeat(64) } },
    };

    expect(hasExactLocalSkillReference(configured, exact)).toBe(true);
    expect(hasExactLocalSkillReference(configured, olderVersion)).toBe(false);
    expect(hasExactLocalSkillReference(configured, differentContent)).toBe(false);
    expect(resolveAddedSkillPresentation(configured, new Map(), new Map([[
      configured.skillId,
      [olderVersion, differentContent, exact],
    ]]))).toMatchObject({ localDetails: exact });
    expect(buildCurrentAgentSkills([configured], [olderVersion])[0]).toMatchObject({
      local: true,
      localDetails: olderVersion,
    });
    expect(resolveLocalSkillForAgentSkill(
      buildCurrentAgentSkills([configured], [olderVersion])[0],
      [olderVersion],
    )).toBe(olderVersion);
  });

  it('collects every paginated Runtime workspace Skill beyond the old 200-item boundary', async () => {
    const revision = 'a'.repeat(64);
    const allSkills = Array.from({ length: 450 }, (_, index) => ({
      local_skill_id: `local-${String(index).padStart(3, '0')}`,
      name: `skill-${index}`,
    }));
    const page = (offset) => {
      const skills = allSkills.slice(offset, offset + 200);
      const nextOffset = offset + skills.length;
      return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        skills_path: 'C:\\xiaoba\\skills',
        workspace_revision: revision,
        total_skills: allSkills.length,
        page_offset: offset,
        page_limit: 200,
        next_offset: nextOffset < allSkills.length ? nextOffset : null,
        truncated: nextOffset < allSkills.length,
        skills,
      };
    };
    const readPage = vi.fn(async ({ offset = 0, workspace_revision: expectedRevision }) => {
      if (offset > 0) expect(expectedRevision).toBe(revision);
      return page(offset);
    });

    const result = await collectSkillHubWorkspacePages({
      initialWorkspace: page(0),
      readPage,
      pageLimit: 200,
    });

    expect(result.skills).toHaveLength(450);
    expect(result.skills.at(-1).local_skill_id).toBe('local-449');
    expect(result.truncated).toBe(false);
    expect(result.legacyTruncated).toBe(false);
    expect(readPage).toHaveBeenCalledTimes(2);
    expect(readPage).toHaveBeenNthCalledWith(1, {
      offset: 200,
      limit: 200,
      workspace_revision: revision,
    });
  });

  it('requests transport-safe pages from existing Runtime workspaces', async () => {
    const readPage = vi.fn().mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      workspace_revision: 'c'.repeat(64),
      total_skills: 0,
      page_offset: 0,
      page_limit: 10,
      next_offset: null,
      truncated: false,
      skills: [],
    });

    const result = await collectSkillHubWorkspacePages({ readPage });

    expect(result.skills).toEqual([]);
    expect(readPage).toHaveBeenCalledWith({ limit: 10 });
  });

  it('marks an old Runtime 200-item response as potentially truncated', async () => {
    const result = await collectSkillHubWorkspacePages({
      initialWorkspace: {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        skills: Array.from({ length: 200 }, (_, index) => ({
          local_skill_id: `legacy-${index}`,
          name: `legacy-${index}`,
        })),
      },
      readPage: vi.fn(),
    });
    expect(result.skills).toHaveLength(200);
    expect(result.legacyTruncated).toBe(true);
  });

  it('does not flag an old Runtime workspace containing exactly one safe page as truncated', async () => {
    const result = await collectSkillHubWorkspacePages({
      initialWorkspace: {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        skills: Array.from({ length: 10 }, (_, index) => ({
          local_skill_id: `legacy-${index}`,
          name: `legacy-${index}`,
        })),
      },
      readPage: vi.fn(),
    });
    expect(result.skills).toHaveLength(10);
    expect(result.legacyTruncated).toBe(false);
  });

  it('restarts workspace pagination once when the Runtime reports a concurrent change', async () => {
    const changed = new Error('workspace changed');
    changed.code = 'WORKSPACE_CHANGED';
    const readPage = vi.fn()
      .mockRejectedValueOnce(changed)
      .mockResolvedValueOnce({
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        workspace_revision: 'b'.repeat(64),
        total_skills: 1,
        page_offset: 0,
        page_limit: 200,
        next_offset: null,
        truncated: false,
        skills: [{ local_skill_id: 'fresh', name: 'fresh' }],
      });
    const result = await collectSkillHubWorkspacePages({
      initialWorkspace: {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        workspace_revision: 'a'.repeat(64),
        total_skills: 201,
        page_offset: 0,
        page_limit: 200,
        next_offset: 200,
        truncated: true,
        skills: Array.from({ length: 200 }, (_, index) => ({
          local_skill_id: `stale-${index}`,
          name: `stale-${index}`,
        })),
      },
      readPage,
    });
    expect(result.skills).toEqual([{ local_skill_id: 'fresh', name: 'fresh' }]);
    expect(readPage).toHaveBeenCalledTimes(2);
    expect(readPage).toHaveBeenLastCalledWith({ limit: 10 });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    container.remove();
    vi.unstubAllGlobals();
  });

  async function openCatalogue({ all = true } = {}) {
    await act(async () => {
      Simulate.click(container.querySelector('#skillhub-catalogue-tab'));
      await Promise.resolve();
    });
    if (all) await act(async () => {
      [...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === '全部').click();
    });
  }

  async function openAdded() {
    await act(async () => {
      Simulate.click(container.querySelector('#skillhub-added-tab'));
      await Promise.resolve();
    });
  }

  async function chooseCategory(card, value = 'development') {
    await act(async () => {
      const field = card.querySelector('.cc-skillhub-category-field select');
      if (field) Simulate.change(field, { target: { value } });
    });
  }

  async function confirmPublishCategory(value) {
    let dialog = document.body.querySelector('.cc-skillhub-publish-dialog');
    expect(dialog).toBeTruthy();
    if (value) {
      await act(async () => {
        Simulate.change(dialog.querySelector('.cc-skillhub-category-field select'), {
          target: { value },
        });
        await Promise.resolve();
      });
      dialog = document.body.querySelector('.cc-skillhub-publish-dialog');
    }
    await act(async () => {
      Simulate.click([...dialog.querySelectorAll('button')]
        .find(button => button.textContent === '发布并添加'));
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }

  async function openPublicationTools() {
    if (!container.querySelector('#skillhub-added-panel')) await openAdded();
    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-publication-tools > button'));
    });
    for (const card of container.querySelectorAll('.cc-skillhub-local-card')) await chooseCategory(card);
  }

  it('distinguishes related Qingjian skills by their purpose', async () => {
    api.searchSkillHubSkills.mockResolvedValue({ skills: [
      { id: 'tools/artifact-builder', name: 'Artifact builder' },
      { id: 'tools/artifact-operator', name: 'Artifact operator' },
      { id: 'tools/lead-mail-workflow', name: 'Mail workflow' },
      { id: 'tools/design-references', name: 'Design references' },
    ] });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} qingjian embedded />); });
    const icons = Array.from(container.querySelectorAll('.cc-skillhub-card-illustration'), node => node.dataset.iconKey);
    expect(icons.sort()).toEqual(['builder', 'design', 'mail', 'operator']);
  });

  it('uses a compact icon even for Qingjian skills with recommendation artwork', async () => {
    const skillId = 'yii/image-generation';
    api.searchSkillHubSkills.mockResolvedValue({ skills: [{ id: skillId, name: 'Image generation' }] });
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42', revision: 3,
      skills: [{ source: 'skillhub', skillId, version: '1.0.0', contentHash: 'a'.repeat(64) }],
    });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} qingjian embedded />); });
    const icon = () => container.querySelector('.cc-skillhub-card-illustration > svg.lucide');
    expect(icon()).toBeTruthy();
    await act(async () => { container.querySelector('#skillhub-added-tab').click(); });
    expect(icon()).toBeTruthy();
  });

  it('keeps Qingjian discovery search open and combines category and unadded filters', async () => {
    api.searchSkillHubSkills.mockResolvedValue({ skills: [
      { id: 'tools/review', name: 'Review', primaryCategory: 'development', latestVersion: '1.0.0', contentHash: 'a'.repeat(64) },
      { id: 'tools/design', name: 'Design helper', primaryCategory: 'design' },
      { id: 'tools/code', name: 'Code helper', primaryCategory: 'development' },
    ] });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} qingjian embedded />); });
    const titles = () => Array.from(container.querySelectorAll('.cc-skillhub-card h3'), node => node.textContent);
    const input = container.querySelector('#cc-skillhub-search-input');
    expect(input).toBeTruthy();
    expect(titles()).toHaveLength(3);
    await act(async () => { container.querySelector('.qj-sk-filter').click(); });
    expect(titles().sort()).toEqual(['Code helper', 'Design helper']);
    const category = [...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === '设计创作');
    await act(async () => { category.click(); });
    expect(titles()).toEqual(['Design helper']);
    await act(async () => { Simulate.change(input, { target: { value: 'Code' } }); });
    expect(titles()).toEqual([]);
    await act(async () => { Simulate.keyDown(input, { key: 'Escape' }); });
    expect(container.querySelector('#cc-skillhub-search-input')).toBe(input);
    expect(input.value).toBe('');
    expect(titles()).toEqual(['Design helper']);
  });

  it('shows only actionable updates in the Qingjian inventory and resets the filter on tab change', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42', revision: 3,
      skills: [
        { source: 'skillhub', skillId: 'tools/summarize', version: '1.0.0', contentHash: 'a'.repeat(64) },
        { source: 'skillhub', skillId: 'tools/review', version: '1.0.0', contentHash: 'c'.repeat(64) },
      ],
    });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} qingjian embedded />); });
    const inventory = () => container.querySelectorAll('.cc-skillhub-added-item');
    await act(async () => { container.querySelector('#skillhub-added-tab').click(); });
    expect(inventory()).toHaveLength(2);
    const filter = container.querySelector('.qj-sk-filter');
    expect(filter.textContent).toContain('可更新 1');
    await act(async () => { filter.click(); });
    expect(inventory()).toHaveLength(1);
    expect(inventory()[0].classList.contains('is-updatable')).toBe(true);
    await act(async () => { container.querySelector('#skillhub-catalogue-tab').click(); });
    await act(async () => { container.querySelector('#skillhub-added-tab').click(); });
    expect(inventory()).toHaveLength(2);
    expect(container.querySelector('.qj-sk-filter').getAttribute('aria-pressed')).toBe('false');
  });

  it('filters the library by category and intersects with name search, retaining uncategorized skills in All', async () => {
    api.searchSkillHubSkills.mockResolvedValue({ skills: [
      { id: 'tools/code', name: 'Code helper', primaryCategory: 'development' },
      { id: 'tools/design', name: 'Design helper', primaryCategory: 'design' },
      { id: 'tools/legacy', name: 'Uncategorized legacy' },
    ] });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    await openCatalogue();
    const categoryButton = label => [...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === label);
    expect(container.querySelectorAll('.cc-skillhub-card')).toHaveLength(3);
    await act(async () => { categoryButton('开发工具').click(); });
    expect(container.querySelectorAll('.cc-skillhub-card')).toHaveLength(1);
    expect(container.querySelector('.cc-skillhub-card h3').textContent).toBe('Code helper');
    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    await act(async () => { Simulate.change(container.querySelector('#cc-skillhub-search-input'), { target: { value: 'Design' } }); });
    expect(container.querySelectorAll('.cc-skillhub-card')).toHaveLength(0);
    await act(async () => { categoryButton('设计创作').click(); });
    expect(container.querySelector('.cc-skillhub-card h3').textContent).toBe('Design helper');
    await act(async () => {
      Simulate.change(container.querySelector('#cc-skillhub-search-input'), { target: { value: '' } });
      categoryButton('全部').click();
    });
    expect(container.querySelectorAll('.cc-skillhub-card')).toHaveLength(3);
    expect(categoryButton('其他')).toBeTruthy();
    await act(async () => { categoryButton('其他').click(); });
    expect(container.querySelectorAll('.cc-skillhub-card')).toHaveLength(1);
  });

  it('automatically categorizes a local library skill and saves a manual override per user', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false));
    api.getLocalSkills.mockResolvedValue({ skills: [{ local_skill_id: 'draft', name: 'Local draft', source: 'user', can_share: true }] });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    await openCatalogue();
    const card = [...container.querySelectorAll('.cc-skillhub-card')].find(card => card.textContent.includes('Local draft'));
    expect(card.querySelector('.cc-skillhub-category-field')).toBeNull();
    expect(card.querySelector('.cc-skillhub-card-actions button').disabled).toBe(false);
    await act(async () => {
      Simulate.click(card.querySelector('.cc-skillhub-card-actions button'));
      await Promise.resolve();
    });
    const publishDialog = document.body.querySelector('.cc-skillhub-publish-dialog');
    expect(publishDialog.querySelector('.cc-skillhub-category-field select').value).toBe('other');
    expect([...publishDialog.querySelectorAll('option')].some(option => option.textContent === '全部')).toBe(false);
    await confirmPublishCategory('writing');
    expect(JSON.parse(localStorage.getItem('catsco.skillhub.categories.7'))).toEqual({ 'local:draft': 'writing' });
    await act(async () => { root.render(null); });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    await openCatalogue();
    const restoredCard = [...container.querySelectorAll('.cc-skillhub-card')].find(item => item.textContent.includes('Local draft'));
    await act(async () => {
      Simulate.click(restoredCard.querySelector('.cc-skillhub-card-actions button'));
      await Promise.resolve();
    });
    expect(document.body.querySelector('.cc-skillhub-publish-dialog .cc-skillhub-category-field select').value).toBe('writing');
  });

  it('orders All by upload time and uses available Chinese card and detail copy without changing install references', async () => {
    const older = { id: 'tools/older', name: 'Older', uploaded_at: '2026-09-01', latestVersion: '1.0.0' };
    const newer = { id: 'tools/newer', name: 'Newer', uploaded_at: '2026-10-01', latestVersion: '1.0.0', description: 'Original copy', translations: { 'zh-CN': { name: '新能力', description: '中文版说明' } } };
    api.searchSkillHubSkills.mockResolvedValue({ skills: [older, newer] });
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await openCatalogue();
    expect([...container.querySelectorAll('.cc-skillhub-card h3')].map(el => el.textContent)).toEqual(['新能力', 'Older']);
    const card = container.querySelector('.cc-skillhub-card');
    expect(card.querySelector('h3').textContent).toBe('新能力');
    expect(card.querySelector('p').textContent).toBe('中文版说明');
    await act(async () => card.querySelector('.cc-skillhub-card-open').click());
    expect(document.body.querySelector('[role="dialog"]').textContent).toContain('tools/newer');
    expect(document.body.querySelector('.cc-skillhub-detail-description').textContent).toBe('中文版说明');
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
  });

  it('normalizes owner bots and SkillHub entries', () => {
    expect(normalizeOwnedBots({ bots: [
      { uid: 1, relation: 'owner' },
      { uid: 2, relation: 'friend' },
    ] }, 10).map((bot) => bot.uid)).toEqual([1]);
    expect(normalizeSkillHubSkills({ items: [{
      id: 'a',
      name: 'A',
      author: { name: 'arrowhaken', displayName: 'arrowhaken1', catsCoUid: '85' },
      latest_version: '1.2.0',
      published_at: '2026-08-20T02:03:04Z',
    }] })[0]).toMatchObject({
      skillId: 'a',
      displayName: 'A',
      author: 'arrowhaken1',
      publisherDisplayName: 'arrowhaken1',
      publisherUid: '85',
      latestVersion: '1.2.0',
      publishedAt: '2026-08-20T02:03:04Z',
    });
    expect(formatSkillHubPublisher({
      author: 'arrowhaken1',
      publisherDisplayName: 'arrowhaken1',
      publisherUid: '85',
    })).toBe('arrowhaken1 · UID 85');
    expect(normalizeLocalSkills({ skills: [{
      name: 'local-demo',
      relative_path: 'local-demo',
      skill_hub: { version: '1.0.0' },
      share_error: 'Skill contains sensitive material.',
    }] })[0]).toMatchObject({
      name: 'local-demo',
      relativePath: 'local-demo',
      skillHub: { version: '1.0.0' },
      shareError: 'Skill contains sensitive material.',
    });
    expect(normalizeLocalSkills({ skills: [{
      name: 'shimo-reader',
      display_name: '石墨文档读取',
    }] })[0]).toMatchObject({
      name: 'shimo-reader',
      displayName: '石墨文档读取',
    });
    expect(isLocalSkillShared({
      canShare: true,
      skillHub: { author: 'alice', version: '1.0.0' },
    })).toBe(false);
    expect(isLocalSkillShared({
      canShare: true,
      skillHub: {
        author: 'legacy-author',
        version: '1.0.0',
        reference: {
          skillId: 'priv_local1',
          version: 'sha256-private',
          contentHash: 'c'.repeat(64),
        },
      },
    })).toBe(false);
    expect(isLocalSkillShared({
      canShare: false,
      skillHub: {
        author: 'alice',
        version: '1.0.0',
        reference: {
          skillId: 'alice/local-demo',
          version: '1.0.0',
          contentHash: 'a'.repeat(64),
        },
      },
    }, {
      skillId: 'alice/local-demo',
      version: '1.0.0',
      contentHash: 'a'.repeat(64),
    })).toBe(true);
    expect(isLocalSkillShared({
      canShare: false,
      shareError: 'Skill contains sensitive material.',
      skillHub: { author: 'alice', version: '1.0.0' },
    })).toBe(false);
    expect(upsertSkillRef([{ skillId: 'a', version: '1' }], { skillId: 'b', version: '2' }))
      .toEqual([{ skillId: 'a', version: '1' }, { skillId: 'b', version: '2' }]);
    expect(upsertSkillRef([{ skillId: 'z' }, { skillId: 'a' }], { skillId: 'b' }))
      .toEqual([{ skillId: 'z' }, { skillId: 'a' }, { skillId: 'b' }]);
    expect(upsertSkillRef([{ skillId: 'z', version: '1' }, { skillId: 'a' }], { skillId: 'z', version: '2' }))
      .toEqual([{ skillId: 'z', version: '2' }, { skillId: 'a' }]);
    expect(resolveSkillHubEntry(
      { skillId: 'a', latestVersion: '2.0.0', contentHash: '' },
      { skill: { id: 'a', latestVersion: '2.0.0' }, versions: [{ id: 'a', version: '2.0.0', contentHash: 'c'.repeat(64) }] },
    )).toMatchObject({ latestVersion: '2.0.0', contentHash: 'c'.repeat(64) });
    expect(normalizeSkillHubDevices({ devices: [
      {
        deviceId: 'ready',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      },
      {
        deviceId: 'partial',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: ['skillhub.localWorkspace.get'],
      },
      {
        deviceId: 'legacy',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: ['read_file'],
      },
      {
        deviceId: 'server-runtime',
        runtimeRole: 'server',
        botUid: 42,
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
        ],
      },
      {
        deviceId: 'unknown-runtime',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      },
    ] }).map((device) => device.deviceId)).toEqual(['ready', 'server-runtime']);
    expect(resolveSkillHubDevicesForBot([
      { deviceId: 'desktop', runtimeRole: 'desktop' },
      { deviceId: 'server-42', runtimeRole: 'server', botUid: 42 },
      { deviceId: 'server-44', runtimeRole: 'server', botUid: 44 },
    ], '42').map(device => device.deviceId)).toEqual(['server-42']);
    expect(resolveSkillHubDevicesForBot([
      { deviceId: 'desktop', runtimeRole: 'desktop' },
      { deviceId: 'server-44', runtimeRole: 'server', botUid: 44 },
    ], '42').map(device => device.deviceId)).toEqual(['desktop']);
    const oldServerRoute = resolveSkillHubRuntimeRouteForBot({ devices: [{
      deviceId: 'desktop',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }, {
      deviceId: 'old-server-42',
      runtimeRole: 'server',
      botUid: 42,
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: ['read_file'],
    }] }, '42');
    expect(oldServerRoute.kind).toBe('server-upgrade-required');
    expect(oldServerRoute.devices).toEqual([]);
    expect(oldServerRoute.blockedServers.map(device => device.deviceId)).toEqual(['old-server-42']);
    expect(resolveSkillHubRuntimeRouteForBot({ devices: [{
      ...oldServerRoute.blockedServers[0], botUid: 44,
    }, {
      deviceId: 'desktop',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] }, '42')).toMatchObject({
      kind: 'binding-unavailable',
      devices: [],
    });
    expect(resolveSkillHubRuntimeRouteForBot({ devices: [{
      deviceId: 'desktop',
      bodyId: 'desktop-body',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] }, '42', {
      bot_uid: 42,
      state: 'unbound',
      active: false,
      bound: false,
    })).toMatchObject({
      kind: 'desktop-fallback',
      devices: [expect.objectContaining({ deviceId: 'desktop' })],
    });
    expect(resolveSkillHubRuntimeRouteForBot({ devices: [{
      ...oldServerRoute.blockedServers[0],
      bodyId: 'server-body-42',
      active: false,
      routeConnected: false,
      routable: false,
    }, {
      deviceId: 'desktop',
      bodyId: 'desktop-body',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] }, '42', {
      bot_uid: 42,
      bound: true,
      body_id: 'server-body-42',
    })).toMatchObject({
      kind: 'server-offline',
      devices: [],
      blockedServers: [expect.objectContaining({ deviceId: 'old-server-42' })],
    });
    expect(resolveSkillHubRuntimeRouteForBot({ devices: [{
      deviceId: 'desktop',
      bodyId: 'desktop-body',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] }, '42', {
      bot_uid: 42,
      bound: true,
      body_id: 'server-body-42',
    })).toMatchObject({
      kind: 'runtime-offline',
      devices: [],
    });
    expect(resolveSkillHubRuntimeRouteForBot({ devices: [{
      deviceId: 'desktop',
      bodyId: 'desktop-body',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] }, '42', {
      bot_uid: 42,
      bound: true,
      body_id: 'desktop-body',
    })).toMatchObject({
      kind: 'desktop-fallback',
      devices: [expect.objectContaining({ deviceId: 'desktop' })],
    });
    expect(resolveAutomaticSkillHubDeviceID([{ deviceId: 'device-a' }])).toBe('device-a');
    expect(resolveAutomaticSkillHubDeviceID([
      { deviceId: 'device-a' },
      { deviceId: 'device-b' },
    ])).toBe('');
    expect(resolveSharedSkillHubMetadata({
      skill_hub: { author: 'alice', version: '1.0.0', uploaded_at: '2026-08-05T00:00:00.000Z' },
    }, {})).toEqual({
      author: 'alice',
      version: '1.0.0',
      uploadedAt: '2026-08-05T00:00:00.000Z',
    });
    expect(isPrivateSkillHubReference('priv_0123456789abcdef')).toBe(true);
    expect(isPrivateSkillHubReference('alice/local-demo')).toBe(false);
    expect(resolveAddedSkillPresentation({
      skillId: 'priv_local1',
      version: 'private-v1',
      contentHash: 'a'.repeat(64),
    }, new Map(), new Map([['priv_local1', {
      name: 'stale-local-name',
      skillHub: { reference: {
        skillId: 'priv_local1',
        version: 'private-v1',
        contentHash: 'b'.repeat(64),
      } },
    }]]))).toMatchObject({
      label: '私有能力',
      localDetails: null,
      privateReference: true,
    });
    expect(() => assertSkillHubDeviceResult({ schema: 'legacy', bot_uid: '42' }, {
      toolName: 'skillhub.localWorkspace.get',
      botUID: '42',
    })).toThrow(/不兼容/);
    expect(() => assertSkillHubDeviceResult({
      schema: 'xiaoba.skillhub.local_delete.v1',
      bot_uid: '42',
      local_skill_id: 'local-other',
      deleted: true,
    }, {
      toolName: 'skillhub.localSkill.delete',
      botUID: '42',
      localSkillID: 'local-selected',
    })).toThrow(/未确认删除当前选中的 Skill/);
    expect(() => assertSkillHubDeviceResult({
      schema: 'xiaoba.skillhub.local_delete.v1',
      bot_uid: '42',
      local_skill_id: 'local-selected',
      deleted: false,
    }, {
      toolName: 'skillhub.localSkill.delete',
      botUID: '42',
      localSkillID: 'local-selected',
    })).toThrow(/未确认删除当前选中的 Skill/);
  });

  it('remembers the selected Bot per CatsCo user and ignores stale selections', () => {
    const values = new Map();
    const storage = {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    };
    const bots = [
      { uid: 42, relation: 'owner' },
      { uid: 44, relation: 'owner' },
    ];

    rememberSkillHubBotUID(7, '44', storage);
    expect(readRememberedSkillHubBotUID(7, storage)).toBe('44');
    expect(resolvePreferredSkillHubBotUID(bots, 7, storage)).toBe('44');
    expect(resolvePreferredSkillHubBotUID([bots[0]], 7, storage)).toBe('42');
  });

  it('waits for the selected device route and retries transient switch errors', async () => {
    const readyDevice = {
      deviceId: 'alice-device',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    };
    const getDevices = vi.fn()
      .mockResolvedValueOnce({ devices: [{ ...readyDevice, routeConnected: false, routable: false }] })
      .mockResolvedValue({ devices: [readyDevice] });
    const readWorkspace = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('no route'), { code: 'target_device_unavailable' }))
      .mockResolvedValue({ bot_uid: '44' });
    const waitFor = vi.fn().mockResolvedValue(undefined);

    await expect(waitForSkillHubWorkspaceAfterSwitch({
      deviceId: 'alice-device',
      getDevices,
      readWorkspace,
      waitFor,
      maxAttempts: 3,
    })).resolves.toEqual({ bot_uid: '44' });
    expect(getDevices).toHaveBeenCalledTimes(3);
    expect(readWorkspace).toHaveBeenCalledTimes(2);
    expect(waitFor).toHaveBeenCalledTimes(3);
    expect(isRetryableSkillHubSwitchError({ code: 'target_device_unavailable' })).toBe(true);
    expect(isRetryableSkillHubSwitchError({ code: 'WORKSPACE_SWITCHING' })).toBe(true);
    expect(isSkillHubWorkspaceSwitchingError({
      code: 'SKILLHUB_OPERATION_FAILED',
      message: 'Bot Skill workspace ownership is changing (575 -> 412); retry the write.',
    })).toBe(true);
    expect(isSkillHubWorkspaceSwitchingError({
      code: 'SKILLHUB_OPERATION_FAILED',
      message: 'unrelated failure',
    })).toBe(false);
    expect(isRetryableSkillHubSwitchError({ code: 'OWNER_MISMATCH' })).toBe(false);

    await expect(waitForSkillHubWorkspaceAfterSwitch({
      deviceId: 'alice-device',
      getDevices: vi.fn().mockResolvedValue({ devices: [readyDevice] }),
      readWorkspace: vi.fn().mockRejectedValue(
        Object.assign(new Error('owner mismatch'), { code: 'OWNER_MISMATCH' }),
      ),
      waitFor: vi.fn().mockResolvedValue(undefined),
      maxAttempts: 3,
    })).rejects.toMatchObject({ code: 'OWNER_MISMATCH' });
  });

  it('classifies only transient device-list failures as retryable', () => {
    expect(isRetryableSkillHubDeviceListError({ code: 'NETWORK_ERROR' })).toBe(true);
    expect(isRetryableSkillHubDeviceListError({ code: 'REQUEST_TIMEOUT' })).toBe(true);
    expect(isRetryableSkillHubDeviceListError({ status: 500 })).toBe(true);
    expect(isRetryableSkillHubDeviceListError({ status: 502 })).toBe(true);
    expect(isRetryableSkillHubDeviceListError({ status: 503 })).toBe(true);
    expect(isRetryableSkillHubDeviceListError({ status: 504 })).toBe(true);
    expect(isRetryableSkillHubDeviceListError({ status: 401 })).toBe(false);
    expect(isRetryableSkillHubDeviceListError({ status: 403 })).toBe(false);
    expect(isRetryableSkillHubDeviceListError({ status: 404 })).toBe(false);
    expect(isRetryableSkillHubDeviceListError({ status: 501 })).toBe(false);
    expect(isRetryableSkillHubDeviceListError({ code: 'REQUEST_ABORTED' })).toBe(false);
    expect(isRetryableSkillHubDeviceListError({
      code: 'NETWORK_ERROR',
      status: 403,
    })).toBe(false);
  });

  it('retries transient device-list failures before reading the workspace', async () => {
    const readyDevice = {
      deviceId: 'alice-device',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    };
    const getDevices = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' }))
      .mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }))
      .mockResolvedValue({ devices: [readyDevice] });
    const readWorkspace = vi.fn().mockResolvedValue({ bot_uid: '44' });
    const waitFor = vi.fn().mockResolvedValue(undefined);

    await expect(waitForSkillHubWorkspaceAfterSwitch({
      deviceId: 'alice-device',
      getDevices,
      readWorkspace,
      waitFor,
      maxAttempts: 3,
    })).resolves.toEqual({ bot_uid: '44' });
    expect(getDevices).toHaveBeenCalledTimes(3);
    expect(readWorkspace).toHaveBeenCalledTimes(1);
    expect(waitFor).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403])('stops immediately when the device list returns HTTP %s', async (status) => {
    const permanentError = Object.assign(new Error(`HTTP ${status}`), { status });
    const getDevices = vi.fn().mockRejectedValue(permanentError);
    const readWorkspace = vi.fn();
    const waitFor = vi.fn().mockResolvedValue(undefined);

    await expect(waitForSkillHubWorkspaceAfterSwitch({
      deviceId: 'alice-device',
      getDevices,
      readWorkspace,
      waitFor,
      maxAttempts: 3,
    })).rejects.toBe(permanentError);
    expect(getDevices).toHaveBeenCalledTimes(1);
    expect(readWorkspace).not.toHaveBeenCalled();
    expect(waitFor).toHaveBeenCalledTimes(1);
  });

  it('stops at the absolute deadline when the device list never settles', async () => {
    vi.useFakeTimers();
    const getDevices = vi.fn(() => new Promise(() => {}));
    const readWorkspace = vi.fn();

    const result = waitForSkillHubWorkspaceAfterSwitch({
      deviceId: 'alice-device',
      getDevices,
      readWorkspace,
      timeoutMs: 250,
      initialDelayMs: 25,
      retryDelayMs: 25,
      deviceListTimeoutMs: 50,
    }).catch((error) => error);

    await vi.advanceTimersByTimeAsync(251);

    await expect(result).resolves.toMatchObject({
      code: 'skillhub_device_switch_timeout',
      message: expect.stringContaining('目标 XiaoBa 切换超时'),
      cause: { code: 'REQUEST_TIMEOUT' },
    });
    expect(getDevices).toHaveBeenCalledTimes(3);
    expect(getDevices.mock.calls.map(([options]) => options.timeoutMs)).toEqual([50, 50, 50]);
    expect(readWorkspace).not.toHaveBeenCalled();
  });

  it('caps repeated workspace attempts to the remaining absolute deadline', async () => {
    const readyDevice = {
      deviceId: 'alice-device',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    };
    let clock = 0;
    const waitFor = vi.fn(async (delayMs) => { clock += delayMs; });
    const readWorkspace = vi.fn(async (requestTimeoutMs) => {
      clock += requestTimeoutMs;
      throw Object.assign(new Error('workspace timeout'), { code: 'skillhub_device_timeout' });
    });

    await expect(waitForSkillHubWorkspaceAfterSwitch({
      deviceId: 'alice-device',
      getDevices: vi.fn().mockResolvedValue({ devices: [readyDevice] }),
      readWorkspace,
      waitFor,
      timeoutMs: 103,
      initialDelayMs: 10,
      retryDelayMs: 10,
      deviceListTimeoutMs: 20,
      workspaceTimeoutMs: 20,
      now: () => clock,
    })).rejects.toMatchObject({
      code: 'skillhub_device_switch_timeout',
      cause: { code: 'skillhub_device_timeout' },
    });
    expect(readWorkspace.mock.calls.map(([requestTimeoutMs]) => requestTimeoutMs))
      .toEqual([20, 20, 20, 3]);
    expect(clock).toBe(103);
  });

  it('builds one library with local abilities first and preserves online metadata', () => {
    const library = buildSkillLibrary({
      catalogue: [{
        skillId: 'online/writer',
        displayName: 'Online Writer',
        description: 'Cloud ability',
        author: 'alice',
        latestVersion: '1.0.0',
        publishedAt: '2026-08-20T02:03:04Z',
        contentHash: 'b'.repeat(64),
      }],
      localSkills: [{
        localSkillId: 'local-writer',
        name: 'Local Writer',
        description: 'Local ability',
        source: 'user',
        canShare: true,
      }],
    });

    expect(library.map((skill) => skill.displayName)).toEqual(['Local Writer', 'Online Writer']);
    expect(library.map((skill) => skill.sourceLabel)).toEqual(['本机', undefined]);
    expect(library[0]).toMatchObject({ isLocalSkill: true, canBind: false });
    expect(library[1]).toMatchObject({ latestVersion: '1.0.0', author: 'alice' });
  });

  it('uses verified SkillHub details for Runtime metadata when the local catalogue entry is filtered', () => {
    const presentation = resolveRuntimeSkillPresentation({
      name: 'Local Writer',
      skillHub: { reference: { skillId: 'alice/writer', version: '1.0.5' } },
    }, new Map(), {
      'alice/writer': {
        skillId: 'alice/writer',
        displayName: 'Online Writer',
        latestVersion: '1.0.6',
        publisherDisplayName: 'Alice',
        publisherUid: '7',
      },
    });

    expect(presentation).toMatchObject({
      displayName: 'Online Writer',
      publisher: 'Alice · UID 7',
      version: 'v1.0.5',
    });
  });

  it('calibrates the current publisher profile before loading the catalogue and tolerates sync failure', async () => {
    const sync = deferred();
    api.syncSkillHubPublisherProfile.mockReturnValueOnce(sync.promise);
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
    });
    expect(api.syncSkillHubPublisherProfile).toHaveBeenCalledTimes(1);
    expect(api.searchSkillHubSkills).toHaveBeenCalledWith('', { searchMode: 'name' });

    await act(async () => {
      sync.reject(new Error('SkillHub unavailable'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.searchSkillHubSkills).toHaveBeenCalledWith('', { searchMode: 'name' });
  });

  it('shows the stable version, CatsCo publisher, and publication time on catalogue cards', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();

    const card = [...container.querySelectorAll('.cc-skillhub-card')]
      .find(candidate => candidate.textContent.includes('Summarize'));
    const source = card?.querySelector('.cc-skillhub-card-source');
    const expectedTime = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).format(new Date('2026-08-20T02:03:04Z'));
    expect(source?.textContent).toBe(`发布人：arrowhaken1 · UID 85${expectedTime}版本：v2.0.0`);
    expect(source?.getAttribute('title')).toBe(`发布人：arrowhaken1 · UID 85 · ${expectedTime} · 版本：v2.0.0`);
    expect(source?.querySelector('time')?.getAttribute('datetime')).toBe('2026-08-20T02:03:04.000Z');
  });

  it('keeps catalogue metadata placeholders visible when an old response omits fields', async () => {
    api.searchSkillHubSkills.mockResolvedValueOnce({
      skills: [{ id: 'tools/legacy', name: 'Legacy Tool', description: 'Legacy response' }],
    });
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();

    const card = [...container.querySelectorAll('.cc-skillhub-card')]
      .find(candidate => candidate.textContent.includes('Legacy Tool'));
    expect(card?.querySelector('.cc-skillhub-card-source')?.textContent)
      .toBe('发布人：发布者待确认发布时间待确认版本：待确认');
  });

  it('opens the full catalogue description without installing or requesting Agent version history', async () => {
    const description = '第一段能力说明。\n'.repeat(15) + '这是安装前必须读到的最后一段。';
    api.searchSkillHubSkills.mockResolvedValue({ skills: [{
      id: 'tools/long-description', name: 'Long Description', description,
      author: { displayName: '作者', catsCoUid: '85' }, latestVersion: '3.0.0',
    }] });
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    const trigger = container.querySelector('button[aria-label="查看 Long Description 详情"]');
    await act(async () => { trigger.focus(); Simulate.click(trigger); });
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog.querySelector('.cc-skillhub-detail-description').textContent).toBe(description);
    expect(dialog.textContent).toContain('最新版本');
    expect(dialog.textContent).toContain('v3.0.0');
    expect(dialog.querySelector('.cc-skillhub-detail-meta').textContent).toContain('发布者作者 · UID 85');
    expect(dialog.querySelector('.cc-skillhub-history')).toBeNull();
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(api.getSkillHubVersions).not.toHaveBeenCalled();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('explains account sync before adding a local-only ability from the library', async () => {
    api.getLocalSkills.mockResolvedValue({
      skills: [{
        local_skill_id: 'local-writer',
        name: 'Local Writer',
        description: 'Local ability',
        source: 'user',
      }],
    });
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }, {
        deviceId: 'cloud-bot-runtime',
        displayName: 'XiaoBa Doubao Runtime',
        runtimeRole: 'server',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      skills: [{
        local_skill_id: 'local-writer',
        name: 'Local Writer',
        description: 'Local ability',
        source: 'user',
        can_share: true,
      }],
    });

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();

    const cards = [...container.querySelectorAll('.cc-skillhub-card')].sort((a, b) => Number(b.textContent.includes('Local Writer')) - Number(a.textContent.includes('Local Writer')));
    expect(cards[0].textContent).toContain('Local Writer');
    expect(cards[0].textContent).toContain('本机');
    expect(cards[1].textContent).not.toContain('在线');
    expect(cards[1].textContent).toContain('arrowhaken1 · UID 85');
    expect(cards[1].textContent).toContain('版本：v2.0.0');
    expect(cards[1].querySelector('time')).toBeTruthy();

    await chooseCategory(cards[0]);
    await act(async () => {
      Simulate.click(cards[0].querySelector('.cc-skillhub-card-actions button'));
      await Promise.resolve();
    });
    await confirmPublishCategory();

    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation?.textContent).toContain('此能力目前只在本机');
    expect(confirmation?.textContent).toContain('需要同步到你的账号');
    expect(confirmation?.textContent).toContain('继续添加');
    expect(requestSkillHubDeviceTool.mock.calls.filter(([request]) => request.toolName === 'skillhub.localSkill.share')).toHaveLength(0);

    await act(async () => {
      Simulate.click(confirmation.querySelector('.cc-confirm-cancel'));
      await Promise.resolve();
    });
  });

  it('keeps local abilities visible and explains a sync failure', async () => {
    api.getLocalSkills.mockResolvedValue({
      skills: [{
        local_skill_id: 'local-writer',
        name: 'Local Writer',
        description: 'Local ability',
        source: 'user',
        can_share: true,
      }],
    });
    api.shareLocalSkill.mockRejectedValue(new Error('无法连接本地 Skill 服务。'));

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();

    const localCard = [...container.querySelectorAll('.cc-skillhub-card')]
      .find((card) => card.textContent.includes('Local Writer'));
    await chooseCategory(localCard);
    await act(async () => {
      Simulate.click(localCard.querySelector('.cc-skillhub-card-actions button'));
      await Promise.resolve();
    });
    await confirmPublishCategory();
    const confirmation = document.body.querySelector('[role="alertdialog"]');
    await act(async () => {
      Simulate.click([...confirmation.querySelectorAll('button')]
        .find((button) => button.textContent === '继续添加'));
      await Promise.resolve();
      await Promise.resolve();
    });

    const alert = container.querySelector('.cc-skillhub-library-alert');
    expect(alert?.textContent).toContain('“Local Writer”同步失败');
    expect(alert?.textContent).toContain('尚未添加到当前 Agent');
    expect(alert?.textContent).toContain('无法连接本地 Skill 服务');
    expect(container.textContent).toContain('Local Writer');
    expect(localCard.querySelector('button').disabled).toBe(false);
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
  });

  it('waits for an asynchronously published Skill when share initially returns only its ID', async () => {
    const getSkill = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
      .mockResolvedValue({
        skill: {
          id: 'alice/local-demo',
          latestVersion: '1.0.0',
          contentHash: 'd'.repeat(64),
        },
      });
    const getVersion = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
      .mockResolvedValue({
        version: {
          id: 'alice/local-demo',
          version: '1.0.0',
          contentHash: 'd'.repeat(64),
        },
      });
    const waitFor = vi.fn().mockResolvedValue(undefined);

    await expect(waitForPublishedSkillHubEntry({
      skillId: 'alice/local-demo',
      shared: { skill: { id: 'alice/local-demo' } },
      getSkill,
      getVersion,
      waitFor,
    })).resolves.toMatchObject({
      skillId: 'alice/local-demo',
      latestVersion: '1.0.0',
      contentHash: 'd'.repeat(64),
    });
    expect(getSkill).toHaveBeenCalledTimes(2);
    expect(getVersion).toHaveBeenCalledTimes(2);
    expect(waitFor).toHaveBeenCalledTimes(2);
  });

  it('accepts only a durable publication admission response', () => {
    expect(assertSkillHubPublicationAdmission({
      schema_version: 2,
      entry_request_id: `pubentry_${'a'.repeat(32)}`,
      state: 'waiting_runtime',
      replay: false,
    }, '42')).toMatchObject({ state: 'waiting_runtime' });
    expect(() => assertSkillHubPublicationAdmission({
      schema_version: 2,
      entry_request_id: `pubentry_${'a'.repeat(32)}`,
      state: 'published',
      replay: false,
    }, '42')).toThrow(/有效的持久发布受理结果/);
  });

  it('requires an explicit UI rollout before changing the publish button contract', () => {
    expect(shouldUseDurablePublicationUI({ workspaceDurableCreateEnabled: true })).toBe(false);
    expect(shouldUseDurablePublicationUI({
      workspaceDurableCreateEnabled: true,
      workspaceDurablePublishUiEnabled: true,
    })).toBe(true);
    expect(shouldUseDurablePublicationCommitUI({
      workspaceDurableCreateEnabled: true,
      workspaceDurablePublishUiEnabled: true,
    })).toBe(false);
    expect(shouldUseDurablePublicationCommitUI({
      workspaceDurableCreateEnabled: true,
      workspaceDurablePublishUiEnabled: true,
      workspaceDurableHumanCommitEnabled: true,
    })).toBe(true);
  });

  it('observes only verified terminal human publication states', async () => {
    const getStatus = vi.fn()
      .mockResolvedValueOnce({ executionState: 'commit_accepted' })
      .mockResolvedValueOnce({ executionState: 'published', result: {
        skillId: 'alice/demo', version: '1.0.0',
      } });
    const waitFor = vi.fn();
    await expect(waitForSkillHubPublicationCommitStatus({
      entryRequestId: `pubentry_${'e'.repeat(32)}`, getStatus, waitFor,
    })).resolves.toMatchObject({ state: 'published' });
    expect(waitFor).toHaveBeenCalledExactlyOnceWith(20_000);
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('recognizes nested publication errors and terminal publish failures', async () => {
    expect(skillHubPublicationErrorCode({ data: {
      error: { code: 'publication.version_confirmation_required' },
    } })).toBe('publication.version_confirmation_required');
    const getStatus = vi.fn().mockResolvedValue({
      executionState: 'publish_failed',
      errorCode: 'skillhub.publication_task_publish_attempts_exhausted',
    });
    await expect(waitForSkillHubPublicationCommitStatus({
      entryRequestId: `pubentry_${'p'.repeat(32)}`, getStatus, waitFor: vi.fn(),
    })).resolves.toMatchObject({ state: 'publish_failed' });
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it('stops commit polling without updating a replaced observation', async () => {
    const getStatus = vi.fn();
    await expect(waitForSkillHubPublicationCommitStatus({
      entryRequestId: `pubentry_${'s'.repeat(32)}`, getStatus, isCurrent: () => false,
    })).resolves.toBeNull();
    expect(getStatus).not.toHaveBeenCalled();
  });

  it('keeps a commit task recoverable when final status polling expires', async () => {
    const getStatus = vi.fn().mockResolvedValue({ executionState: 'commit_accepted' });
    await expect(waitForSkillHubPublicationCommitStatus({
      entryRequestId: `pubentry_${'f'.repeat(32)}`, getStatus, maxAttempts: 2, waitFor: vi.fn(),
    })).resolves.toMatchObject({ state: 'waiting' });
  });

  it('reads a durable source failure report without retrying or mutating the task', async () => {
    const getSourceStatus = vi.fn().mockResolvedValue({
      schemaVersion: 1,
      entryRequestId: `pubentry_${'a'.repeat(32)}`,
      sourceStatus: { stage: 'needs_user_action', code: 'publication.source_changed' },
    });
    const getReport = vi.fn().mockResolvedValue({
      validation: { issues: [{ code: 'metadata.description_missing' }] },
    });
    await expect(waitForSkillHubPublicationSource({
      entryRequestId: `pubentry_${'a'.repeat(32)}`,
      getSourceStatus,
      getReport,
      waitFor: vi.fn(),
    })).resolves.toMatchObject({
      stage: 'needs_user_action',
      report: { validation: { issues: [{ code: 'metadata.description_missing' }] } },
    });
    expect(getSourceStatus).toHaveBeenCalledTimes(1);
    expect(getReport).toHaveBeenCalledTimes(1);
  });

  it('waits through capture and Cloud acceptance before reading the validation report', async () => {
    const id = `pubentry_${'b'.repeat(32)}`;
    const getSourceStatus = vi.fn().mockResolvedValue({ sourceStatus: { stage: 'verified' } });
    const getCaptureStatus = vi.fn().mockResolvedValue({ captureStatus: { stage: 'captured' } });
    const getCloudStatus = vi.fn().mockResolvedValue({ cloudStatus: { stage: 'acceptance_recorded' } });
    const getReport = vi.fn().mockResolvedValue({ validation: { outcome: 'rejected', issues: [] } });
    await expect(waitForSkillHubPublicationSource({
      entryRequestId: id,
      getSourceStatus,
      getCaptureStatus,
      getCloudStatus,
      getReport,
      waitFor: vi.fn(),
    })).resolves.toMatchObject({ stage: 'report', report: { validation: { outcome: 'rejected' } } });
    expect(getSourceStatus).toHaveBeenCalledTimes(1);
    expect(getCaptureStatus).toHaveBeenCalledTimes(1);
    expect(getCloudStatus).toHaveBeenCalledTimes(1);
    expect(getReport).toHaveBeenCalledTimes(1);
  });

  it('surfaces a terminal capture failure instead of converting it to a timeout', async () => {
    const id = `pubentry_${'c'.repeat(32)}`;
    const getSourceStatus = vi.fn().mockResolvedValue({ sourceStatus: { stage: 'verified' } });
    const getCaptureStatus = vi.fn().mockResolvedValue({ captureStatus: {
      stage: 'needs_user_action', code: 'publication.capture_rejected',
    } });
    await expect(waitForSkillHubPublicationSource({
      entryRequestId: id,
      getSourceStatus,
      getCaptureStatus,
      getReport: vi.fn().mockRejectedValue(new Error('not ready')),
      waitFor: vi.fn(),
    })).resolves.toMatchObject({
      stage: 'needs_user_action',
      captureStatus: { captureStatus: { stage: 'needs_user_action' } },
    });
  });

  it('retries a receipt whose validation report is not ready with read-budget headroom', async () => {
    const getReport = vi.fn().mockRejectedValueOnce({ status: 404 })
      .mockResolvedValue({ validation: { outcome: 'passed' } });
    const waitFor = vi.fn();
    const getCloudStatus = vi.fn().mockResolvedValue({ cloudStatus: { stage: 'acceptance_recorded' } });
    await expect(waitForSkillHubPublicationSource({
      entryRequestId: `pubentry_${'d'.repeat(32)}`,
      getSourceStatus: vi.fn().mockResolvedValue({ sourceStatus: { stage: 'verified' } }),
      getCaptureStatus: vi.fn().mockResolvedValue({ captureStatus: { stage: 'captured' } }),
      getCloudStatus, getReport, waitFor,
    })).resolves.toMatchObject({ stage: 'report', report: { validation: { outcome: 'passed' } } });
    expect(waitFor).toHaveBeenCalledExactlyOnceWith(20_000);
    expect(getCloudStatus).toHaveBeenCalledTimes(2);
    expect(getReport).toHaveBeenCalledTimes(2);
  });

  describe('durable workspace publication UI', () => {
    const entryID = `pubentry_${'a'.repeat(32)}`;
    const revision = 'a'.repeat(64);
    const sourceID = `pubsrc-${'b'.repeat(48)}`;
    const sourceGeneration = 'c'.repeat(64);
    const storageKey = 'catsco.skillhub.publication.request.7.alice-device.42.local-1';
    const oldRequestID = 'pubreq_lost-reply';
    let workspace;

    beforeEach(() => {
      api.getSkillHubPublicationCapabilities.mockResolvedValue({
        workspaceDurableCreateEnabled: true, workspaceDurablePublishUiEnabled: true,
      });
      api.getDevices.mockResolvedValue({ devices: [{
        deviceId: 'alice-device', runtimeRole: 'desktop', active: true,
        routeConnected: true, routable: true,
        capabilities: [
          'skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share', 'skillhub.localSkill.finalize', 'skillhub.localBot.switch',
        ],
      }] });
      workspace = {
        schema: 'xiaoba.skillhub.local_workspace.v1', bot_uid: '42', active_bot_uid: '42',
        skills_path: 'C:\\xiaoba\\skills', workspace_revision: revision,
        total_skills: 1, page_offset: 0, next_offset: null,
        skills: [{ local_skill_id: 'local-1', name: 'local-demo', description: 'Local demo',
          publication_source: { local_skill_id: sourceID, workspace_generation: sourceGeneration },
          relative_path: 'local-demo', source: 'user', can_share: true }],
      };
      requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
        if (toolName === 'skillhub.localWorkspace.get') return workspace;
        if (toolName === 'skillhub.publication.createEntry.v2') {
          return { schema_version: 2, entry_request_id: entryID, state: 'waiting_runtime', replay: false };
        }
        throw new Error(`Unexpected mutation: ${toolName}`);
      });
      api.getSkillHubPublicationSourceStatus.mockResolvedValue({ sourceStatus: { stage: 'verified' } });
      api.getSkillHubPublicationCaptureStatus.mockResolvedValue({ captureStatus: { stage: 'captured' } });
      // Absence of this optional API still permits a source-verification notice.
      api.getSkillHubPublicationCloudStatus.mockRejectedValue(new Error('not available'));
      api.getSkillHubPublicationValidationReport.mockRejectedValue(new Error('not ready'));
    });

    function saveRecoveryHint(overrides = {}) {
      sessionStorage.setItem(storageKey, JSON.stringify({
        requestId: oldRequestID, sourceGeneration, ...overrides,
      }));
    }

    function recoveredEntry(overrides = {}) {
      return { schemaVersion: 1, entry: { entryRequestId: entryID, botUid: '42',
        entrypoint: 'workspace', state: 'waiting_runtime', ...overrides } };
    }

    function admissions() {
      return requestSkillHubDeviceTool.mock.calls.map(([args]) => args)
        .filter(args => args.toolName === 'skillhub.publication.createEntry.v2');
    }

    function expectNoLegacyMutations() {
      expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
      expect(requestSkillHubDeviceTool.mock.calls.every(([args]) =>
        ['skillhub.localWorkspace.get', 'skillhub.publication.createEntry.v2'].includes(args.toolName))).toBe(true);
    }

    async function openWorkspace(props = {}) {
      await act(async () => {
        root.render(<SkillHubView user={{ uid: 7 }} {...props} />);
        await Promise.resolve();
      });
      await openPublicationTools();
      expect(container.querySelector('.cc-skillhub-local-card')).toBeTruthy();
    }

    async function openWorkspaceWithFeedback() {
      await act(async () => {
        root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
        await Promise.resolve();
      });
      await openPublicationTools();
      expect(container.querySelector('.cc-skillhub-local-card')).toBeTruthy();
    }

    async function publish() {
      await act(async () => {
        Simulate.click(container.querySelector('.cc-skillhub-local-card button'));
      });
      await confirmPublishCategory();
    }

    it('clicks the gated v2 branch without claiming publication or binding success', async () => {
      api.getSkillHubPublicationCloudStatus.mockResolvedValue({ cloudStatus: {
        stage: 'acceptance_recorded', executionState: 'unknown',
      } });
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ validation: { outcome: 'passed' } });
      await openWorkspace();
      await publish();
      expect(admissions()).toEqual([expect.objectContaining({
        deviceId: 'alice-device', ownerUserId: 7, requestId: expect.stringMatching(/^pubreq_/),
        payload: { bot_uid: '42', local_skill_id: sourceID, workspace_generation: sourceGeneration },
      })]);
      expect(container.textContent).toContain('已通过 SkillHub 发布校验，等待最终发布结果');
      expect(container.textContent).not.toContain('已发布到团队，并添加到当前 Agent');
      expect(JSON.parse(sessionStorage.getItem(storageKey)).requestId).toBe(admissions()[0].requestId);
      api.getSkillHubPublicationEntryByRequest.mockResolvedValue(recoveredEntry());
      await publish();
      expect(admissions()).toHaveLength(1);
      expectNoLegacyMutations();
    });

    it('requires human confirmation and binds only after verified published status', async () => {
      api.getSkillHubPublicationCapabilities.mockResolvedValue({
        workspaceDurableCreateEnabled: true,
        workspaceDurablePublishUiEnabled: true,
        workspaceDurableHumanCommitEnabled: true,
      });
      api.getSkillHubPublicationCloudStatus.mockResolvedValue({ cloudStatus: {
        stage: 'acceptance_recorded', executionState: 'unknown',
      } });
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ validation: { outcome: 'passed' } });
      api.planSkillHubPublicationCommit.mockResolvedValue({ plan: {
        skillId: 'alice/local-demo', version: '1.0.0', confirmationKey: 'd'.repeat(64),
      } });
      api.confirmSkillHubPublicationCommit.mockResolvedValue({ state: 'commit_accepted' });
      api.getSkillHubPublicationCommitStatus.mockResolvedValue({
        executionState: 'published', result: {
          skillId: 'alice/local-demo', version: '1.0.0',
          packageId: 'pkg_12345678-1234-4123-8123-123456789abc',
          checksumSha256: 'e'.repeat(64), publishedAt: '2026-10-22T01:00:00Z',
        },
      });
      api.getSkillHubVersion.mockResolvedValue({ version: {
        id: 'alice/local-demo', version: '1.0.0', contentHash: 'f'.repeat(64),
      } });
      requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
        if (toolName === 'skillhub.localWorkspace.get') return workspace;
        if (toolName === 'skillhub.publication.createEntry.v2') {
          return { schema_version: 2, entry_request_id: entryID, state: 'waiting_runtime', replay: false };
        }
        if (toolName === 'skillhub.localSkill.finalize') return {
          schema: 'xiaoba.skillhub.local_finalize.v1', bot_uid: '42',
          skill_id: 'alice/local-demo', version: '1.0.0', content_hash: 'f'.repeat(64),
        };
        throw new Error(`Unexpected mutation: ${toolName}`);
      });
      await openWorkspaceWithFeedback();
      await publish();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const dialog = document.body.querySelector('.cc-confirm-overlay');
      expect(dialog?.textContent).toContain('确认发布');
      await act(async () => {
        Simulate.click(dialog.querySelector('.cc-confirm-submit'));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(api.planSkillHubPublicationCommit).toHaveBeenCalledWith(entryID, false);
      expect(api.confirmSkillHubPublicationCommit).toHaveBeenCalledWith(entryID, 'd'.repeat(64));
      expect(api.getSkillHubPublicationCommitStatus).toHaveBeenCalledWith(entryID);
      expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, expect.arrayContaining([expect.objectContaining({
        skillId: 'alice/local-demo', version: '1.0.0', contentHash: 'f'.repeat(64),
      })]));
      expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
        toolName: 'skillhub.localSkill.finalize',
        payload: expect.objectContaining({ skill_id: 'alice/local-demo', version: '1.0.0' }),
      }));
      expect(container.textContent).toContain('已发布到团队，并添加到当前 Agent');
    });

    it('confirms a required new version before planning and publishing it', async () => {
      api.getSkillHubPublicationCapabilities.mockResolvedValue({
        workspaceDurableCreateEnabled: true,
        workspaceDurablePublishUiEnabled: true,
        workspaceDurableHumanCommitEnabled: true,
      });
      api.getSkillHubPublicationCloudStatus.mockResolvedValue({ cloudStatus: {
        stage: 'acceptance_recorded', executionState: 'unknown',
      } });
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ validation: { outcome: 'passed' } });
      api.planSkillHubPublicationCommit
        .mockRejectedValueOnce({ status: 409, data: { error: {
          code: 'publication.version_confirmation_required', message: '需要确认新版本',
        } } })
        .mockResolvedValueOnce({ plan: {
          skillId: 'alice/local-demo', version: '1.0.1', confirmationKey: 'e'.repeat(64),
        } });
      api.confirmSkillHubPublicationCommit.mockResolvedValue({ state: 'commit_accepted' });
      api.getSkillHubPublicationCommitStatus.mockResolvedValue({
        executionState: 'published', result: {
          skillId: 'alice/local-demo', version: '1.0.1',
          packageId: 'pkg_12345678-1234-4123-8123-123456789abc',
          checksumSha256: 'e'.repeat(64), publishedAt: '2026-10-22T01:00:00Z',
        },
      });
      api.getSkillHubVersion.mockResolvedValue({ version: {
        id: 'alice/local-demo', version: '1.0.1', contentHash: 'f'.repeat(64),
      } });
      requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
        if (toolName === 'skillhub.localWorkspace.get') return workspace;
        if (toolName === 'skillhub.publication.createEntry.v2') {
          return { schema_version: 2, entry_request_id: entryID, state: 'waiting_runtime', replay: false };
        }
        if (toolName === 'skillhub.localSkill.finalize') return {
          schema: 'xiaoba.skillhub.local_finalize.v1', bot_uid: '42',
          skill_id: 'alice/local-demo', version: '1.0.1', content_hash: 'f'.repeat(64),
        };
        throw new Error(`Unexpected mutation: ${toolName}`);
      });
      await openWorkspaceWithFeedback();
      await publish();
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      let dialog = document.body.querySelector('.cc-confirm-overlay');
      expect(dialog?.textContent).toContain('确认发布');
      expect(dialog?.textContent).toContain('新版本');
      await act(async () => {
        Simulate.click(dialog.querySelector('.cc-confirm-submit'));
        await Promise.resolve(); await Promise.resolve();
      });
      dialog = document.body.querySelector('.cc-confirm-overlay');
      expect(dialog?.textContent).toContain('alice/local-demo');
      await act(async () => {
        Simulate.click(dialog.querySelector('.cc-confirm-submit'));
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      });
      expect(api.planSkillHubPublicationCommit).toHaveBeenNthCalledWith(1, entryID, false);
      expect(api.planSkillHubPublicationCommit).toHaveBeenNthCalledWith(2, entryID, true);
      expect(api.confirmSkillHubPublicationCommit).toHaveBeenCalledWith(entryID, 'e'.repeat(64));
      expect(container.textContent).toContain('已发布到团队，并添加到当前 Agent');
    });

    it('recovers a lost admission reply on the next click instead of creating another entry', async () => {
      const originalTool = requestSkillHubDeviceTool.getMockImplementation();
      requestSkillHubDeviceTool.mockImplementation(async (args) => {
        if (args.toolName === 'skillhub.publication.createEntry.v2') throw new Error('Reply lost');
        return originalTool(args);
      });
      await openWorkspace();
      await publish();
      const requestId = admissions()[0].requestId;
      expect(JSON.parse(sessionStorage.getItem(storageKey)).requestId).toBe(requestId);
      api.getSkillHubPublicationEntryByRequest.mockResolvedValue(recoveredEntry());
      await publish();
      expect(api.getSkillHubPublicationEntryByRequest).toHaveBeenCalledWith(requestId);
      expect(admissions()).toHaveLength(1);
      expect(container.textContent).toContain('来源已核验');
      expectNoLegacyMutations();
    });

    it.each(['cancelled', 'missing', 'changed source'])('starts a new admission after %s recovery', async (kind) => {
      saveRecoveryHint(kind === 'changed source' ? { sourceGeneration: 'b'.repeat(64) } : {});
      if (kind === 'missing') {
        api.getSkillHubPublicationEntryByRequest.mockRejectedValue({ status: 404 });
      } else {
        api.getSkillHubPublicationEntryByRequest.mockResolvedValue(recoveredEntry({ state: 'cancelled' }));
      }
      await openWorkspace();
      await publish();
      expect(admissions()).toHaveLength(1);
      expect(admissions()[0].requestId).not.toBe(oldRequestID);
      if (kind === 'changed source') expect(api.getSkillHubPublicationEntryByRequest).not.toHaveBeenCalled();
      expectNoLegacyMutations();
    });

    it.each(['source failure', 'capture failure', 'report rejection', 'source cancelled', 'capture cancelled'])(
      'clears terminal %s so a repaired Skill can be published again', async (kind) => {
        if (kind === 'source failure' || kind === 'source cancelled') {
          api.getSkillHubPublicationSourceStatus.mockResolvedValue({ sourceStatus: {
            stage: kind === 'source failure' ? 'needs_user_action' : 'cancelled', code: 'publication.source_changed',
          } });
        } else if (kind === 'capture failure' || kind === 'capture cancelled') {
          api.getSkillHubPublicationCaptureStatus.mockResolvedValue({ captureStatus: {
            stage: kind === 'capture failure' ? 'needs_user_action' : 'cancelled', code: 'publication.capture_rejected',
          } });
        } else {
          api.getSkillHubPublicationCloudStatus.mockResolvedValue({ cloudStatus: { stage: 'acceptance_recorded' } });
          api.getSkillHubPublicationValidationReport.mockResolvedValue({ schemaVersion: 1, entryRequestId: entryID, validation: {
            schemaVersion: '1', ruleVersion: 'skillhub-publish-v1.0.1', outcome: 'rejected',
            issues: [{ code: 'metadata.description_missing', category: 'format', blocking: true,
              location: { relativePath: 'SKILL.md', field: 'description', entryIndex: 0 },
              message: '入口缺少 description；可生成草稿，但确认后才能写入发布副本。',
              repairPolicy: 'confirmation_required' }],
          } });
        }
        await openWorkspace();
        await publish();
        expect(sessionStorage.getItem(storageKey)).toBeNull();
        expect(container.querySelector('.cc-skillhub-custom [role="status"]')).toBeNull();
        expect(container.querySelector('.cc-skillhub-custom [role="alert"]')).toBeTruthy();
        if (kind === 'capture failure') expect(container.textContent).toContain('publication.capture_rejected');
        if (kind === 'report rejection') {
          const reportButton = container.querySelector('.cc-skillhub-publication-report-button');
          expect(reportButton).toBeTruthy();
          await act(async () => {
            Simulate.click(reportButton);
            await Promise.resolve();
          });
          const reportDialog = document.body.querySelector('.cc-skillhub-publication-report-dialog');
          expect(reportDialog?.textContent).toContain('metadata.description_missing');
          expect(reportDialog?.textContent).toContain('SKILL.md · description · 条目索引 0');
          expect(reportDialog?.textContent).toContain('需确认后修改');
          expect(reportDialog?.textContent).not.toContain('[object Object]');
          await act(async () => {
            Simulate.click(reportDialog.querySelector('button[aria-label="关闭发布报告"]'));
            await Promise.resolve();
          });
        }
        await publish();
        expect(admissions()).toHaveLength(2);
        expect(admissions()[0].requestId).not.toBe(admissions()[1].requestId);
        expectNoLegacyMutations();
      },
    );

    it.each(['wrong bot', 'wrong schema', 'wrong entrypoint', 'unavailable'])(
      'preserves the recovery hint and refuses fallback for %s recovery', async (kind) => {
        saveRecoveryHint();
        if (kind === 'unavailable') api.getSkillHubPublicationEntryByRequest.mockRejectedValue({ status: 503 });
        else {
          const recovered = recoveredEntry(kind === 'wrong bot' ? { botUid: '43' }
            : kind === 'wrong entrypoint' ? { entrypoint: 'chat' } : {});
          if (kind === 'wrong schema') recovered.schemaVersion = 2;
          api.getSkillHubPublicationEntryByRequest.mockResolvedValue(recovered);
        }
        await openWorkspace();
        await publish();
        expect(admissions()).toHaveLength(0);
        expect(JSON.parse(sessionStorage.getItem(storageKey)).requestId).toBe(oldRequestID);
        expect(container.querySelector('[role="alert"]')).toBeTruthy();
        expectNoLegacyMutations();
      },
    );

    it('recovers a report reference after remount and reads without creating a publication', async () => {
      const reportKey = `catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`;
      sessionStorage.setItem(reportKey, JSON.stringify({ entryRequestId: entryID }));
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ schemaVersion: 1, entryRequestId: entryID, validation: {
        schemaVersion: '1', outcome: 'rejected', issues: [{ code: 'package.unsafe', category: 'package_safety',
          location: {}, message: '请检查包内容', blocking: true, repairPolicy: 'manual' }], truncated: true,
      } });
      await openWorkspace();
      const reportButton = container.querySelector('.cc-skillhub-publication-report-button');
      expect(reportButton).toBeTruthy();
      expect(api.getSkillHubPublicationValidationReport).not.toHaveBeenCalled();
      await act(async () => { Simulate.click(reportButton); await Promise.resolve(); });
      const dialog = document.body.querySelector('.cc-skillhub-publication-report-dialog');
      expect(dialog.textContent).toContain('请检查包内容');
      expect(dialog.textContent).toContain('需人工处理');
      expect(dialog.textContent).toContain('报告已截断');
      expect(admissions()).toHaveLength(0);
      expectNoLegacyMutations();
      await act(async () => { Simulate.click(dialog.querySelector('[aria-label="关闭发布报告"]')); });
      expect(document.activeElement).toBe(reportButton);
    });

    it('offers a same-Bot repair handoff only after reading a rejected report and blocks duplicate clicks', async () => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ schemaVersion: 1, entryRequestId: entryID,
        validation: { schemaVersion: '1', outcome: 'rejected', issues: [] } });
      const pending = deferred();
      const onStartPublicationRepair = vi.fn(() => pending.promise);
      await openWorkspace({ onStartPublicationRepair });
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const dialog = document.querySelector('.cc-skillhub-publication-report-dialog');
      const repair = [...dialog.querySelectorAll('button')].find(button => button.textContent.includes('新建修复对话'));
      expect(repair).toBeTruthy();
      expect(dialog.textContent).toContain('自动修复尚未启用');
      await act(async () => { Simulate.click(repair); Simulate.click(repair); });
      expect(onStartPublicationRepair).toHaveBeenCalledTimes(1);
      const args = onStartPublicationRepair.mock.calls[0][0];
      expect(String(args.agent.uid)).toBe('42');
      expect(args.entryRequestId).toBe(entryID);
      expect(args.isCurrent()).toBe(true);
      expect(repair.disabled).toBe(true);
      await act(async () => pending.reject(new Error('private upstream error')));
      expect(dialog.textContent).toContain('无法创建修复对话');
      expect(dialog.textContent).not.toContain('private upstream error');
      expect(repair.disabled).toBe(false);
      expectNoLegacyMutations();
    });

    it.each(['resolved', 'rejected'])('restores repair and reread buttons after a refreshed handoff is %s', async (settlement) => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ schemaVersion: 1, entryRequestId: entryID,
        validation: { schemaVersion: '1', outcome: 'rejected', issues: [] } });
      const pending = deferred();
      const onStartPublicationRepair = vi.fn(() => pending.promise);
      await openWorkspace({ onStartPublicationRepair });
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const dialog = document.querySelector('.cc-skillhub-publication-report-dialog');
      await act(async () => Simulate.click([...dialog.querySelectorAll('button')].find(button => button.textContent.includes('新建修复对话'))));
      const args = onStartPublicationRepair.mock.calls[0][0];
      await act(async () => Simulate.click(dialog.querySelector('[aria-label="关闭发布报告"]')));
      await act(async () => Simulate.click([...container.querySelectorAll('.cc-skillhub-local-actions button')]
        .find(button => button.textContent.includes('刷新'))));
      expect(args.isCurrent()).toBe(false);
      await act(async () => settlement === 'resolved' ? pending.resolve() : pending.reject(new Error('private stale error')));
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const reopened = document.querySelector('.cc-skillhub-publication-report-dialog');
      const repair = [...reopened.querySelectorAll('button')].find(button => button.textContent.includes('新建修复对话'));
      const reread = [...reopened.querySelectorAll('button')].find(button => button.textContent === '重新读取');
      expect(repair.disabled).toBe(false);
      expect(reread.disabled).toBe(false);
      expect(reopened.textContent).not.toContain('正在创建');
      expect(reopened.textContent).not.toContain('private stale error');
      const retry = deferred();
      onStartPublicationRepair.mockReturnValueOnce(retry.promise);
      await act(async () => Simulate.click(repair));
      expect(onStartPublicationRepair).toHaveBeenCalledTimes(2);
      expect(onStartPublicationRepair.mock.calls[1][0].isCurrent()).toBe(true);
      expect(repair.disabled).toBe(true);
      await act(async () => retry.resolve());
      expect(repair.disabled).toBe(false);
      expectNoLegacyMutations();
    });

    it.each(['resolved', 'rejected'])('rereading recovers a still-pending handoff and its late %s result cannot clear the retry', async (settlement) => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ schemaVersion: 1, entryRequestId: entryID,
        validation: { schemaVersion: '1', outcome: 'rejected', issues: [] } });
      const pending = deferred();
      const retry = deferred();
      const onStartPublicationRepair = vi.fn().mockReturnValueOnce(pending.promise).mockReturnValueOnce(retry.promise);
      await openWorkspace({ onStartPublicationRepair });
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const dialog = document.querySelector('.cc-skillhub-publication-report-dialog');
      await act(async () => Simulate.click([...dialog.querySelectorAll('button')].find(button => button.textContent === '新建修复对话')));
      const oldRequest = onStartPublicationRepair.mock.calls[0][0];
      await act(async () => Simulate.click(dialog.querySelector('[aria-label="关闭发布报告"]')));
      await act(async () => Simulate.click([...container.querySelectorAll('.cc-skillhub-local-actions button')]
        .find(button => button.textContent.includes('刷新'))));
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const reopened = document.querySelector('.cc-skillhub-publication-report-dialog');
      const repair = [...reopened.querySelectorAll('button')].find(button => button.textContent === '新建修复对话');
      const reread = [...reopened.querySelectorAll('button')].find(button => button.textContent === '重新读取');
      expect(repair.disabled).toBe(false);
      expect(reread.disabled).toBe(false);
      await act(async () => Simulate.click(repair));
      expect(onStartPublicationRepair).toHaveBeenCalledTimes(2);
      const newRequest = onStartPublicationRepair.mock.calls[1][0];
      expect(newRequest.isCurrent()).toBe(true);
      await act(async () => settlement === 'resolved' ? pending.resolve() : pending.reject(new Error('private stale error')));
      expect(oldRequest.isCurrent()).toBe(false);
      expect(newRequest.isCurrent()).toBe(true);
      expect(repair.disabled).toBe(true);
      expect(reread.disabled).toBe(true);
      expect(reopened.textContent).not.toContain('private stale error');
      await act(async () => retry.resolve());
      expect(repair.disabled).toBe(false);
      expect(reread.disabled).toBe(false);
      expectNoLegacyMutations();
    });

    it.each(['resolved', 'rejected'])('does not let an invalidated report read that is %s clear a newer read', async (settlement) => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      const pending = deferred();
      api.getSkillHubPublicationValidationReport.mockReturnValueOnce(pending.promise);
      await openWorkspace();
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const dialog = document.querySelector('.cc-skillhub-publication-report-dialog');
      expect(dialog.textContent).toContain('正在读取发布报告');
      await act(async () => Simulate.click(dialog.querySelector('[aria-label="关闭发布报告"]')));
      await act(async () => Simulate.click([...container.querySelectorAll('.cc-skillhub-local-actions button')]
        .find(button => button.textContent.includes('刷新'))));
      const retry = deferred();
      api.getSkillHubPublicationValidationReport.mockReturnValueOnce(retry.promise);
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      const reopened = document.querySelector('.cc-skillhub-publication-report-dialog');
      const reread = [...reopened.querySelectorAll('button')].find(button => button.textContent === '重新读取');
      await act(async () => settlement === 'resolved' ? pending.resolve({ schemaVersion: 1, entryRequestId: entryID,
        validation: { schemaVersion: '1', outcome: 'rejected', issues: [] } }) : pending.reject(new Error('private stale error')));
      expect(reread.disabled).toBe(true);
      expect(reopened.textContent).toContain('正在读取发布报告');
      await act(async () => retry.resolve({ schemaVersion: 1, entryRequestId: entryID,
        validation: { schemaVersion: '1', outcome: 'rejected', issues: [] } }));
      expect(reread.disabled).toBe(false);
      expect(reopened.textContent).not.toContain('正在读取发布报告');
      expect(reopened.textContent).not.toContain('private stale error');
      expectNoLegacyMutations();
    });

    it.each(['passed', 'unreadable'])('does not offer repair for a %s report', async (outcome) => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      if (outcome === 'passed') api.getSkillHubPublicationValidationReport.mockResolvedValue({
        schemaVersion: 1, entryRequestId: entryID, validation: { schemaVersion: '1', outcome, issues: [] },
      });
      const onStartPublicationRepair = vi.fn();
      await openWorkspace({ onStartPublicationRepair });
      await act(async () => Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')));
      expect(document.querySelector('.cc-skillhub-publication-report-dialog').textContent).not.toContain('新建修复对话');
      expect(onStartPublicationRepair).not.toHaveBeenCalled();
    });

    it('keeps runtime failures distinct from report-read failures and allows a read retry', async () => {
      api.getSkillHubPublicationSourceStatus.mockResolvedValue({ sourceStatus: {
        stage: 'needs_user_action', code: 'publication.source_changed',
      } });
      await openWorkspace();
      await publish();
      api.getSkillHubPublicationValidationReport.mockRejectedValue({ status: 503, message: 'private upstream error' });
      await act(async () => { Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')); await Promise.resolve(); });
      let dialog = document.body.querySelector('.cc-skillhub-publication-report-dialog');
      expect(dialog.textContent).toContain('运行环境检查');
      expect(dialog.textContent).toContain('publication.source_changed');
      expect(dialog.textContent).toContain('暂时无法读取发布报告');
      expect(dialog.textContent).not.toContain('校验未通过');
      expect(dialog.textContent).not.toContain('private upstream error');
      api.getSkillHubPublicationValidationReport.mockResolvedValue({ schemaVersion: 1, entryRequestId: entryID, validation: {
        schemaVersion: '1', outcome: 'rejected', issues: [{ code: 'metadata.description_missing',
          location: { relativePath: 'SKILL.md', field: 'description' }, message: '需确认草稿',
          blocking: true, repairPolicy: 'confirmation_required' }],
      } });
      await act(async () => { Simulate.click([...dialog.querySelectorAll('button')].find(button => button.textContent === '重新读取')); await Promise.resolve(); });
      dialog = document.body.querySelector('.cc-skillhub-publication-report-dialog');
      expect(dialog.textContent).toContain('需确认草稿');
      expect(admissions()).toHaveLength(1);
      expectNoLegacyMutations();
    });

    it('does not attach a recovered report to changed source bytes', async () => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      workspace.skills[0].publication_source.workspace_generation = 'e'.repeat(64);
      await openWorkspace();
      expect(container.querySelector('.cc-skillhub-publication-report-button')).toBeNull();
      expect(api.getSkillHubPublicationValidationReport).not.toHaveBeenCalled();
    });

    it('ignores an old report read after the workspace is refreshed', async () => {
      sessionStorage.setItem(`catsco.skillhub.publication.report.7.alice-device.42.local-1.${sourceGeneration}`,
        JSON.stringify({ entryRequestId: entryID }));
      const pendingReport = deferred();
      api.getSkillHubPublicationValidationReport.mockReturnValueOnce(pendingReport.promise);
      await openWorkspace();
      await act(async () => { Simulate.click(container.querySelector('.cc-skillhub-publication-report-button')); });
      const dialog = document.body.querySelector('.cc-skillhub-publication-report-dialog');
      expect(dialog.textContent).toContain('正在读取发布报告');
      await act(async () => { Simulate.click(dialog.querySelector('[aria-label="关闭发布报告"]')); });
      workspace.skills[0].publication_source.workspace_generation = 'e'.repeat(64);
      await act(async () => {
        Simulate.click([...container.querySelectorAll('.cc-skillhub-local-actions button')]
          .find(button => button.textContent.includes('刷新')));
        await Promise.resolve();
      });
      await act(async () => {
        pendingReport.resolve({ schemaVersion: 1, entryRequestId: entryID, validation: {
          schemaVersion: '1', outcome: 'rejected', issues: [{ code: 'metadata.description_missing',
            location: { relativePath: 'SKILL.md' }, message: 'old-source-report', blocking: true,
            repairPolicy: 'confirmation_required' }],
        } });
        await Promise.resolve();
      });
      expect(container.querySelector('.cc-skillhub-publication-report-button')).toBeNull();
      expect(document.body.textContent).not.toContain('old-source-report');
      expect(admissions()).toHaveLength(0);
    });

    it('does not recover another account or device request', async () => {
      const hint = JSON.stringify({ requestId: oldRequestID, sourceGeneration });
      sessionStorage.setItem(storageKey.replace('.7.', '.8.'), hint);
      sessionStorage.setItem(storageKey.replace('alice-device', 'old-device'), hint);
      await openWorkspace();
      await publish();
      expect(api.getSkillHubPublicationEntryByRequest).not.toHaveBeenCalled();
      expect(admissions()).toHaveLength(1);
    });

    it('shows the real Cloud execution field when the report API is unavailable', async () => {
      api.getSkillHubPublicationCloudStatus.mockResolvedValue({ cloudStatus: { stage: 'not_observed', executionState: 'unknown' } });
      await openWorkspace();
      await publish();
      expect(container.textContent).toContain('云端状态：unknown');
      expectNoLegacyMutations();
    });

    it.each(['missing', 'legacy selector', 'invalid generation'])('rejects %s source descriptors without legacy fallback', async (kind) => {
      if (kind === 'missing') delete workspace.skills[0].publication_source;
      if (kind === 'legacy selector') workspace.skills[0].publication_source.local_skill_id = 'local-1';
      if (kind === 'invalid generation') workspace.skills[0].publication_source.workspace_generation = 'invalid';
      await openWorkspace();
      await publish();
      expect(container.textContent).toContain('没有可核验的发布来源');
      expect(admissions()).toHaveLength(0);
      expect(sessionStorage.getItem(storageKey)).toBeNull();
      expectNoLegacyMutations();
    });

    it('stops an obsolete observer when the same request is recovered again', async () => {
      const oldRead = deferred();
      api.getSkillHubPublicationSourceStatus.mockImplementationOnce(() => oldRead.promise);
      await openWorkspace();
      await publish();
      api.getSkillHubPublicationEntryByRequest.mockResolvedValue(recoveredEntry());
      await publish();
      expect(container.textContent).toContain('来源已核验');
      await act(async () => {
        oldRead.resolve({ sourceStatus: { stage: 'cancelled' } });
      });
      expect(container.textContent).not.toContain('发布请求已取消');
      expect(sessionStorage.getItem(storageKey)).not.toBeNull();
      expect(api.getSkillHubPublicationSourceStatus).toHaveBeenCalledTimes(2);
      expect(admissions()).toHaveLength(1);
    });

    it('does not continue polling after the view is unmounted', async () => {
      const source = deferred();
      api.getSkillHubPublicationSourceStatus.mockImplementationOnce(() => source.promise);
      await openWorkspace();
      await publish();
      await act(async () => { root.render(null); });
      await act(async () => { source.resolve({ sourceStatus: { stage: 'verified' } }); });
      expect(api.getSkillHubPublicationCaptureStatus).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(storageKey)).not.toBeNull();
    });

    it('reports exhausted polling and retains the in-flight request without fallback', async () => {
      const source = deferred();
      api.getSkillHubPublicationSourceStatus.mockImplementation(() => source.promise);
      await openWorkspace();
      await publish();
      vi.useFakeTimers();
      await act(async () => {
        source.resolve({ sourceStatus: { stage: 'waiting_runtime' } });
        await vi.advanceTimersByTimeAsync(12 * 20_000);
      });
      expect(container.textContent).toContain('当前页面轮询已结束');
      expect(container.querySelector('.cc-skillhub-custom [role="status"]')).toBeNull();
      expect(sessionStorage.getItem(storageKey)).not.toBeNull();
      expect(admissions()).toHaveLength(1);
      expectNoLegacyMutations();
    });

    it('clears a terminal hint even after switching to a different Bot', async () => {
      const source = deferred();
      api.getSkillHubPublicationSourceStatus.mockImplementation(() => source.promise);
      await openWorkspace();
      await publish();
      await act(async () => {
        Simulate.change(container.querySelector('.cc-skillhub-agent-native-select'), { target: { value: '43' } });
      });
      await act(async () => {
        source.resolve({ sourceStatus: { stage: 'cancelled' } });
      });
      expect(sessionStorage.getItem(storageKey)).toBeNull();
      expect(container.textContent).not.toContain('发布请求已取消');
      expectNoLegacyMutations();
    });
  });

  it('opens with the simplified Agent capability workspace', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('h1')?.textContent).toBe('Agent 能力');
    expect(container.querySelector('#skillhub-added-tab')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(container.querySelector('.cc-skillhub-installed')).toBeNull();
    expect(container.querySelector('#skillhub-custom-tab')).toBeNull();
    expect(container.querySelector('.cc-skillhub-publication-tools > button').getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('#skillhub-added-tab')?.textContent).not.toContain('Agent');
    expect(container.querySelector('.cc-skillhub-availability')).toBeNull();
    expect(container.textContent).not.toContain('已配置，等待运行环境应用');
    expect(container.textContent).not.toContain('已开启');
    expect(container.querySelector('button[aria-label="复制 tools/review"]')).toBeNull();
    expect(container.querySelector('button[aria-label="删除 tools/review"]')).toBeTruthy();
    expect(container.querySelector('button[aria-label="查看 tools/review 详情"]')).toBeTruthy();
    expect(container.querySelector('button[aria-label="从当前 Agent 移除 tools/review"]')).toBeFalsy();

    await openCatalogue();
    expect(container.querySelector('.cc-skillhub-agent-context')).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-bot-picker select').value).toBe('42');
    await openAdded();
    expect(container.querySelector('.cc-skillhub-agent-context')).toBeTruthy();

    expect(container.querySelector('#skillhub-custom-panel')).toBeNull();
    expect(container.textContent).not.toContain('运行目录');
  });

  it('orders overview cards by addition time and uses names for undated legacy references', async () => {
    const reference = (skillId, addedAt) => ({ source: 'skillhub', skillId, version: '1.0.0', contentHash: 'a'.repeat(64), ...(addedAt ? { addedAt } : {}) });
    api.getBotDefinitionSkills.mockResolvedValue({ botId: '42', revision: 3, skills: [
      reference('tools/old', '2026-09-01'), reference('tools/new', '2026-10-01'),
      reference('tools/legacy-old'), reference('tools/legacy-new'),
    ] });
    api.searchSkillHubSkills.mockResolvedValue({ skills: [
      { id: 'tools/old', uploadedAt: '2026-10-08' },
      { id: 'tools/new', uploadedAt: '2026-08-01' },
    ] });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    expect([...container.querySelectorAll('.cc-skillhub-card h3')].map(el => el.textContent))
      .toEqual(['tools/new', 'tools/old', 'tools/legacy-new', 'tools/legacy-old']);
    expect(container.querySelector('.cc-skillhub-addition-notice')).toBeNull();
    await act(async () => { Simulate.click(container.querySelector('.cc-skillhub-sort-trigger')); });
    await act(async () => { Simulate.click([...document.querySelectorAll('[role="option"]')].find(el => el.textContent.includes('最早添加'))); });
    expect([...container.querySelectorAll('.cc-skillhub-card h3')].map(el => el.textContent))
      .toEqual(['tools/old', 'tools/new', 'tools/legacy-new', 'tools/legacy-old']);
    expect(container.querySelector('.cc-skillhub-card-runtime')).toBeNull();
  });

  it('sorts an undated Agent inventory without showing a technical notice', async () => {
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    const names = () => [...container.querySelectorAll('.cc-skillhub-card h3')].map(card => card.textContent);
    const initialNames = names();
    expect(initialNames.length).toBeGreaterThan(0);
    expect(container.querySelector('.cc-skillhub-addition-notice')).toBeNull();
    await act(async () => { Simulate.click(container.querySelector('.cc-skillhub-sort-trigger')); });
    await act(async () => { Simulate.click([...document.querySelectorAll('[role="option"]')].find(el => el.textContent.includes('最早添加'))); });
    expect(names()).toEqual(initialNames);
    expect(container.querySelector('.cc-skillhub-addition-notice')).toBeNull();
  });

  it('moves the guided visit to the installed skill only after the save succeeds', async () => {
    const step = vi.fn();
    const save = deferred();
    api.updateBotDefinitionSkills.mockReturnValueOnce(save.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} tourStep="add" onTourStep={step} />));
    await openCatalogue();
    await act(async () => Simulate.click(addButton(container)));
    expect(step).not.toHaveBeenCalled();
    await act(async () => save.resolve({
      botId: '42', revision: 4, skills: [
        { source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'b'.repeat(64) },
      ],
    }));
    expect(step.mock.calls).toEqual([['added']]);
    expect(container.querySelector('#skillhub-added-tab').getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.cc-skillhub-card h3')?.textContent).toBe('Summarize');
  });

  it('persists successful additions and shows them first after returning to the overview', async () => {
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    await openCatalogue();
    await act(async () => {
      Simulate.click(addButton(container));
      await Promise.resolve();
      await Promise.resolve();
    });
    await openAdded();
    expect(container.querySelector('.cc-skillhub-card h3')?.textContent).toBe('Summarize');
    const dates = JSON.parse(localStorage.getItem('catsco.skillhub.added-at.7.42'));
    expect(Number.isFinite(Date.parse(dates['tools/summarize']))).toBe(true);
    expect(dates['tools/review']).toBeUndefined();
    api.getBotDefinitionSkills.mockResolvedValue(await api.updateBotDefinitionSkills.mock.results[0].value);
    await act(async () => { root.render(null); });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} />); });
    expect(container.querySelector('.cc-skillhub-card h3')?.textContent).toBe('Summarize');
  });

  it('filters the current Agent capability list by display name and SkillHub ID', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [
        { source: 'skillhub', skillId: 'tools/review', version: '1.0.0', contentHash: 'a'.repeat(64) },
        { source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'b'.repeat(64) },
      ],
    });
    api.searchSkillHubSkills.mockResolvedValue({ skills: [
      { id: 'tools/review', displayName: 'Review', description: 'Review text', latestVersion: '1.0.0', contentHash: 'a'.repeat(64) },
      { id: 'tools/summarize', displayName: 'Summarize', description: 'Summarize text', latestVersion: '2.0.0', contentHash: 'b'.repeat(64) },
    ] });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    const search = container.querySelector('#cc-skillhub-added-search-input');
    expect(search).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-added-search-count')).toBeNull();
    await act(async () => {
      search.value = 'summarize';
      Simulate.change(search);
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.cc-skillhub-added-item')).toHaveLength(1);
    expect(container.querySelector('.cc-skillhub-added-item h3')?.textContent).toBe('Summarize');
    expect(container.querySelector('.cc-skillhub-added-search-count')?.textContent).toBe('1 / 2');
    expect(container.textContent).not.toContain('Review text');

    await act(async () => {
      search.value = 'tools/review';
      Simulate.change(search);
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.cc-skillhub-added-item')).toHaveLength(1);
    expect(container.querySelector('.cc-skillhub-added-item h3')?.textContent).toBe('Review');

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="清除当前 Agent 能力搜索"]'));
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.cc-skillhub-added-item')).toHaveLength(2);
  });

  it('opens with the Agent requested by the management summary', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [
        { uid: 42, display_name: 'Owner Bot', relation: 'owner', is_owner: true },
        { uid: 44, display_name: 'Design Bot', relation: 'owner', is_owner: true },
      ],
    });

    await act(async () => {
      root.render(<SkillHubView
        user={{ uid: 7 }}
        initialAgent={{ uid: 44, display_name: 'Design Bot' }}
      />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getBotDefinitionSkills).toHaveBeenCalledWith('44');
    expect(container.querySelector('.cc-skillhub-agent-select-trigger')?.textContent)
      .toContain('Design Bot');
  });

  it('presents local-only abilities as unpublished device-local content', async () => {
    api.getBotDefinitionSkills.mockResolvedValueOnce({ botId: '42', revision: 3, skills: [] });
    api.getDevices.mockResolvedValueOnce({
      devices: [{
        deviceId: 'alice-device',
        displayName: 'Alice Laptop',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localSkill.delete',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      skills: [{
        local_skill_id: 'draft-1',
        name: 'web-search',
        description: 'Search the web',
        relative_path: 'tools\\web-search',
        source: 'user',
        can_share: true,
        skill_hub: {},
      }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const localItem = [...container.querySelectorAll('.cc-skillhub-added-item')]
      .find((item) => item.querySelector('h3')?.textContent === 'web-search');
    expect(localItem).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-content-header')).toBeNull();
    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    expect(container.querySelector('.cc-skillhub-navigation #cc-skillhub-added-search-input')).toBeTruthy();
    expect(container.querySelector('[aria-label="已配置能力"]')).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-ability-group-heading')).toBeNull();
    expect(localItem.querySelector('.cc-skillhub-availability')).toBeNull();
    expect(localItem.textContent).toContain('自有能力');
    expect(localItem.querySelector('.cc-skillhub-card-version')).toBeNull();
    expect(localItem.textContent).not.toMatch(/待确认|当前运行工作区/);

    const addedSearch = container.querySelector('#cc-skillhub-added-search-input');
    expect(addedSearch).toBeTruthy();
    await act(async () => {
      addedSearch.value = 'tools/web-search';
      Simulate.change(addedSearch);
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.cc-skillhub-added-item')).toHaveLength(1);
    expect(container.querySelector('.cc-skillhub-added-search-count')?.textContent).toMatch(/^1 \/\s*\d+$/);

    await act(async () => {
      Simulate.click(localItem.querySelector('.cc-skillhub-card-open'));
      await Promise.resolve();
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('本地能力');
    expect(dialog.textContent).toContain('本地能力名web-search');
    expect(dialog.textContent).toContain('云端配置未关联当前助手的配置');
    expect(dialog.textContent).toContain('运行状态尚未核实');
    expect(dialog.textContent).toContain('存放范围当前运行工作区');
    expect(dialog.textContent).toContain('Search the web');
    expect(dialog.textContent).not.toContain('local:draft-1');
    expect(dialog.textContent).not.toContain('版本待确认');
    expect(dialog.textContent).not.toContain('发布者SkillHub');
    expect(api.getAgentSkillVersions).not.toHaveBeenCalled();
    expect(api.getSkillHubVersions).not.toHaveBeenCalled();
  });

  it.each(['linked', 'different', 'unlinked', 'offline'])('rechecks same names once without guessing identity: %s', async result => {
    const name = 'skillhub-format-check';
    const skill = { skillId: 'priv_sample', version: 'private-1', contentHash: 'c'.repeat(64),
      displayName: name, revisionNumber: 1, lastChangedBy: 'Bot 自动同步' };
    api.getBotDefinitionSkills.mockResolvedValue({ botId: '42', revision: 3, skills: [skill] });
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'server', runtimeRole: 'server', botUid: '42', active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share', 'skillhub.localSkill.finalize', 'skillhub.localSkill.delete'],
    }] });
    const page = reference => ({
      schema: 'xiaoba.skillhub.local_workspace.v1', bot_uid: '42', active_bot_uid: '42',
      workspace_revision: (reference ? 'b' : 'a').repeat(64), total_skills: 1,
      page_offset: 0, next_offset: null, truncated: false,
      skills: [{ local_skill_id: 'stable-id', name, description: '检查名称格式', skill_hub: { reference } }],
    });
    requestSkillHubDeviceTool.mockResolvedValueOnce(page());
    if (result === 'offline') requestSkillHubDeviceTool.mockRejectedValueOnce(new Error('offline'));
    else requestSkillHubDeviceTool.mockResolvedValue(page(result === 'linked' ? skill :
      result === 'different' ? { ...skill, skillId: 'priv_other' } : undefined));
    vi.useFakeTimers();
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    const cards = () => [...container.querySelectorAll('.cc-skillhub-added-item')];
    expect(cards()).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(requestSkillHubDeviceTool.mock.calls.map(([req]) => req.toolName)).toEqual([
      'skillhub.localWorkspace.get', 'skillhub.localWorkspace.get',
    ]);
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(result === 'linked' ? 1 : 2);
    expect(container.textContent).not.toContain('Bot 自动同步');
    if (result === 'linked') {
      expect(cards()[0].textContent).toContain('检查名称格式');
      expect(cards()[0].textContent).not.toContain('等待生效');
      await act(async () => cards()[0].querySelector('.cc-skillhub-card-open').click());
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog.textContent).toContain('最近变更Bot 自动同步');
      expect(dialog.textContent).toContain('运行状态已生效');
    } else {
      const configured = cards().find(card => card.textContent.includes('第 1 版'));
      expect(configured.textContent).toContain('等待生效');
      expect(configured.textContent).not.toContain('检查名称格式');
    }
  });

  it('shows mismatches only for verified workspaces and filters workspace-only skills', async () => {
    const workspaceRevision = 'c'.repeat(64);
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [
        {
          source: 'skillhub', skillId: 'tools/applied', version: '1.0.0', contentHash: 'a'.repeat(64),
        },
        {
          source: 'skillhub', skillId: 'tools/pending', version: '1.0.0', contentHash: 'b'.repeat(64),
        },
      ],
    });
    api.getDevices.mockResolvedValueOnce({
      devices: [{
        deviceId: 'alice-device',
        displayName: 'Alice Laptop',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localSkill.delete',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      workspace_revision: workspaceRevision,
      total_skills: 3,
      page_offset: 0,
      page_limit: 200,
      next_offset: null,
      truncated: false,
      skills: [
        {
          local_skill_id: 'applied-1',
          name: 'applied',
          skill_hub: { reference: {
            skillId: 'tools/applied', version: '1.0.0', contentHash: 'a'.repeat(64),
          } },
        },
        {
          local_skill_id: 'pending-1',
          name: 'pending-old-version',
          skill_hub: { reference: {
            skillId: 'tools/pending', version: '0.9.0', contentHash: 'b'.repeat(64),
          } },
        },
        {
          local_skill_id: 'workspace-only-1',
          name: 'workspace-only',
        },
      ],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const itemFor = (label) => [...container.querySelectorAll('.cc-skillhub-added-item')]
      .find((item) => item.querySelector('h3')?.textContent === label);
    expect(itemFor('applied')).toBeTruthy();
    expect(itemFor('tools/pending')).toBeTruthy();
    expect(itemFor('workspace-only')?.textContent).toContain('自有能力');
    expect(itemFor('applied').querySelector('.cc-skill-origin').textContent).toBe('SkillHub');
    expect(itemFor('tools/pending').textContent).toContain('版本不一致');
    expect(itemFor('applied').textContent).not.toContain('版本不一致');
    await act(async () => container.querySelector('.cc-skill-source-trigger').click());
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map(item => item.textContent)).toEqual(['全部来源', 'SkillHub（2）', '自有能力（1）']);
    const workspaceOption = options[2];
    await act(async () => workspaceOption.click());
    expect(itemFor('workspace-only')).toBeTruthy();
    expect(itemFor('applied')).toBeUndefined();
    expect(itemFor('tools/pending')).toBeUndefined();
  });

  it('keeps configured Skills neutral when the Runtime workspace cannot be read', async () => {
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        displayName: 'Alice Laptop',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockRejectedValue(new Error('Runtime unavailable'));

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    });

    const configured = container.querySelector('.cc-skillhub-added-item');
    expect(configured?.querySelector('.cc-skillhub-availability')).toBeNull();
    expect(configured?.querySelector('.cc-skillhub-availability.is-pending')).toBeNull();
    expect(configured?.querySelector('.cc-skillhub-availability.is-applied')).toBeNull();
    expect(configured?.textContent).not.toContain('已配置，等待运行环境应用');
  });

  it('keeps configured Skills neutral when an old Runtime returns a truncated workspace snapshot', async () => {
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'alice-device',
      displayName: 'Alice Laptop',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localSkill.share'],
    }] });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      skills: Array.from({ length: 200 }, (_, index) => ({
        local_skill_id: `legacy-${index}`,
        name: `legacy-${index}`,
      })),
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    });

    const configured = container.querySelector('.cc-skillhub-added-item');
    expect(configured?.querySelector('.cc-skillhub-availability')).toBeNull();
    expect(configured?.textContent).not.toContain('已配置，等待运行环境应用');
  });

  it('opens overview card details and restores keyboard focus when closed', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const trigger = container.querySelector('button[aria-label="查看 tools/review 详情"]');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(container.querySelector('button[aria-label="删除 tools/review"]')).toBeTruthy();
    await act(async () => {
      trigger.focus();
      Simulate.click(trigger);
      await Promise.resolve();
    });

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('tools/review');
    expect(dialog.textContent).toContain('v1.0.0');
    expect(dialog.textContent).toContain('版本历史仅供查看');
    expect(dialog.textContent).toContain('arrowhaken1 · UID 85');
    expect(api.getSkillHubVersions).toHaveBeenCalledWith('tools/review');
    await act(async () => {
      Simulate.click(dialog.querySelector('button[aria-label="关闭能力详情"]'));
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeFalsy();
    expect(document.activeElement).toBe(trigger);
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
  });

  it('confirms before removing an ability and refreshes pending updates after saving', async () => {
    const refreshUpdateSummary = vi.fn();
    api.updateBotDefinitionSkills.mockResolvedValueOnce({ botId: '42', revision: 4, skills: [] });
    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} onRefreshSkillHubUpdateSummary={refreshUpdateSummary} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="删除 tools/review"]'));
      await Promise.resolve();
    });

    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation).toBeTruthy();
    expect(document.body.querySelector('.cc-skillhub-detail-dialog')).toBeNull();
    expect(confirmation.textContent).toContain('从“Owner Bot”移除“tools/review”');
    expect(confirmation.textContent).toContain('技能本身不会从 SkillHub 删除');
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(refreshUpdateSummary).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click([...confirmation.querySelectorAll('button')].find((button) => button.textContent === '从 Agent 移除'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, []);
    expect(refreshUpdateSummary).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('已从 Agent“Owner Bot”移除 tools/review');
  });

  it('deletes a local-only ability from the exact desktop XiaoBa workspace', async () => {
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'alice-device',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localSkill.delete',
        'skillhub.localBot.switch',
      ],
    }] });
    let deleted = false;
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get') return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        skills_path: 'C:\\xiaoba\\skills',
        skills: deleted ? [] : [{
          local_skill_id: 'local-draft-id',
          name: 'local-draft',
          description: 'Local draft ability',
          relative_path: 'local-draft',
          source: 'user',
          can_share: true,
        }],
      };
      if (toolName === 'skillhub.localSkill.delete') {
        expect(payload).toMatchObject({ bot_uid: '42', local_skill_id: 'local-draft-id' });
        deleted = true;
        return {
          schema: 'xiaoba.skillhub.local_delete.v1',
          bot_uid: '42',
          local_skill_id: 'local-draft-id',
          deleted: true,
          backup_expires_at: '2026-09-23T00:00:00.000Z',
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="删除 local-draft"]'));
      await Promise.resolve();
    });
    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation.textContent).toContain('保留 30 天备份（当前需管理员恢复）');
    await act(async () => {
      Simulate.click([...confirmation.querySelectorAll('button')]
        .find(button => button.textContent === '确认删除并备份'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localSkill.delete',
      payload: { bot_uid: '42', local_skill_id: 'local-draft-id' },
    }));
    expect(container.textContent).toContain('已删除 local-draft，并保留 30 天备份（当前需管理员恢复）');
    expect(container.textContent).not.toContain('Local draft ability');
  });

  it('loads and shares from the server Runtime bound to the selected owner Bot without switching', async () => {
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'server-42',
      displayName: 'Saturday Runtime',
      runtimeRole: 'server',
      botUid: 42,
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localSkill.delete',
      ],
    }, {
      deviceId: 'server-44',
      displayName: 'Other Runtime',
      runtimeRole: 'server',
      botUid: 44,
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
      ],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ deviceId, toolName }) => {
      expect(deviceId).toBe('server-42');
      if (toolName === 'skillhub.localWorkspace.get') return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        skills_path: '/srv/xiaoba/private/skills',
        skills: [{
          local_skill_id: 'server-local-id',
          name: 'server-local',
          description: 'Server local ability',
          relative_path: 'server-local',
          source: 'user',
          can_share: true,
        }],
      };
      if (toolName === 'skillhub.localSkill.share') return {
        schema: 'xiaoba.skillhub.local_share.v1',
        bot_uid: '42',
        skill: { id: 'alice/local-demo', name: 'server-local' },
        latest_version: '1.0.0',
        content_hash: 'd'.repeat(64),
      };
      if (toolName === 'skillhub.localSkill.finalize') return {
        schema: 'xiaoba.skillhub.local_finalize.v1',
        bot_uid: '42',
        skill_id: 'alice/local-demo',
        version: '1.0.0',
        content_hash: 'd'.repeat(64),
        direction: 'local_to_cloud',
      };
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openPublicationTools();
    expect(container.textContent).toContain('服务器 · Saturday Runtime');
    expect(container.textContent).not.toContain('/srv/xiaoba/private/skills');
    expect([...container.querySelectorAll('button')].some(button => button.textContent.includes('复制路径'))).toBe(false);

    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-local-card button'));
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await confirmPublishCategory();
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'server-42',
      toolName: 'skillhub.localSkill.share',
      payload: expect.objectContaining({
        bot_uid: '42',
        local_skill_id: 'server-local-id',
      }),
    }));
    expect(requestSkillHubDeviceTool.mock.calls.some(([call]) => (
      call.toolName === 'skillhub.localBot.switch'
    ))).toBe(false);
  });

  it('shows the SkillHub title and published metadata without the runtime directory', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{
        source: 'skillhub',
        skillId: 'arrowhaken/shimo-reader',
        version: '1.0.6',
        contentHash: 'd'.repeat(64),
      }],
    });
    api.searchSkillHubSkills.mockResolvedValue({ skills: [{
      id: 'arrowhaken/shimo-reader',
      displayName: '石墨文档读取',
      description: '读取石墨文档',
      author: { displayName: 'arrowhaken', catsCoUid: '85' },
      latestVersion: '1.0.6',
      contentHash: 'd'.repeat(64),
    }] });
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'server-42',
      displayName: 'David Runtime',
      runtimeRole: 'server',
      botUid: 42,
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1', 'skillhub.localSkill.share', 'skillhub.localSkill.finalize'],
    }] });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: '/srv/xiaoba/skills',
      skills: [{
        local_skill_id: 'runtime-shimo-reader',
        name: 'shimo-reader',
        description: '读取石墨文档',
        relative_path: 'shimo-reader',
        source: 'user',
        can_share: false,
        skill_hub: {
          reference: {
            skillId: 'arrowhaken/shimo-reader',
            version: '1.0.6',
            contentHash: 'd'.repeat(64),
          },
        },
      }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openPublicationTools();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    const card = container.querySelector('.cc-skillhub-local-card');
    expect(card).not.toBeNull();
    expect(card.querySelector('strong')?.textContent).toBe('石墨文档读取');
    expect(card.textContent).not.toContain('目录：shimo-reader');
    expect(card.textContent).toContain('版本 v1.0.6');
    expect(card.textContent).toContain('发布者 arrowhaken · UID 85');
  });

  it('lets the owner explicitly sync a reviewed server Runtime workspace as Bot-private abilities', async () => {
    const workspaceRevision = 'a'.repeat(64);
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'server-42',
      displayName: 'Developer Runtime',
      runtimeRole: 'server',
      botUid: 42,
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localWorkspace.syncToAgent',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
      ],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
      if (toolName === 'skillhub.localWorkspace.get') return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        skills_path: '/srv/xiaoba/skills',
        workspace_revision: workspaceRevision,
        total_skills: 1,
        page_offset: 0,
        page_limit: 200,
        next_offset: null,
        truncated: false,
        skills: [{
          local_skill_id: 'server-private-id',
          name: 'server-private',
          description: 'Private server ability',
          relative_path: 'server-private',
          source: 'user',
          can_share: true,
        }],
      };
      if (toolName === 'skillhub.localWorkspace.syncToAgent') return {
        schema: 'xiaoba.skillhub.workspace_sync.v1',
        bot_uid: '42',
        workspace_revision: workspaceRevision,
        workspace_skills: 1,
        synced_skills: 1,
        private_skills: 1,
        public_skills: 0,
        cloud_revision: 4,
        direction: 'local_to_cloud',
        apply_status: 'applied',
      };
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openPublicationTools();
    const syncButton = [...container.querySelectorAll('button')]
      .find(button => button.textContent.includes('用此工作区覆盖 Agent 配置'));
    expect(syncButton).toBeTruthy();
    expect(syncButton.disabled).toBe(false);

    await act(async () => {
      Simulate.click(syncButton);
      await Promise.resolve();
    });
    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation.textContent).toContain('这是单向覆盖');
    expect(confirmation.textContent).toContain('不会发布到团队能力库');
    expect(confirmation.textContent).toContain('不在当前工作区的能力会被移除');
    await act(async () => {
      Simulate.click([...confirmation.querySelectorAll('button')]
        .find(button => button.textContent === '确认覆盖'));
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'server-42',
      toolName: 'skillhub.localWorkspace.syncToAgent',
      payload: {
        bot_uid: '42',
        workspace_revision: workspaceRevision,
      },
      timeoutMs: 120_000,
    }));
    expect(container.textContent).toContain('未发布内容保持 Bot 私有');
  });

  it('blocks desktop fallback when the selected Bot runs on an older server Runtime', async () => {
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Chandler', relation: 'owner' },
        { id: 44, display_name: 'Monica', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'desktop-7',
      displayName: 'Alice Desktop',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }, {
      deviceId: 'old-server-42',
      displayName: 'Old Monica Runtime',
      runtimeRole: 'server',
      botUid: 44,
      active: true,
      routeConnected: true,
      routable: true,
      // This Runtime supports the original workspace tool but predates the
      // pagination capability marker and would ignore limit: 10.
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
      ],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\chandler\\skills',
          skills: [],
        };
      }
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '44') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '44',
          active_bot_uid: '44',
          skills_path: '/srv/legacy/skills',
          // Simulate the unsafe legacy behavior: ignore limit and return the
          // historical 200-item maximum in one transport message.
          skills: Array.from({ length: 200 }, (_, index) => ({
            local_skill_id: `legacy-${index}`,
            name: `legacy-${index}`,
            description: '旧 Runtime 的大体积能力描述'.repeat(80),
          })),
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(container.textContent).toContain('当前助手的服务器需要升级，暂时无法读取工作区。');
    expect(container.textContent).not.toContain('还没有自定义能力');
    expect(container.textContent).not.toContain('没有检测到支持 SkillHub 的在线 XiaoBa 运行环境');
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localBot.switch',
      payload: expect.objectContaining({ bot_uid: '44' }),
    }));
    expect(requestSkillHubDeviceTool.mock.calls.some(([request]) => (
      request.toolName === 'skillhub.localWorkspace.get'
      && request.payload.bot_uid === '44'
    ))).toBe(false);
  });

  it('keeps background Runtime unavailability inside the workspace and recovers through refresh', async () => {
    const desktop = {
      deviceId: 'desktop-7', bodyId: 'desktop-body', runtimeRole: 'desktop',
      active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1', 'skillhub.localSkill.share', 'skillhub.localSkill.finalize', 'skillhub.localBot.switch'],
    };
    api.getDevices.mockResolvedValue({ devices: [desktop] });
    api.getBotBodyStatus.mockResolvedValue({ bot_uid: 42, bound: true, body_id: 'remote-body' });
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    expect(container.textContent).not.toContain('运行环境暂未连接');
    expect(container.textContent).not.toContain('此能力已写入当前 Agent 的配置。');
    expect(container.querySelector('.cc-skillhub-added-item .cc-skillhub-card-copy p')).toBeNull();
    await openCatalogue();
    expect(container.textContent).not.toContain('运行环境暂未连接');
    expect(container.querySelector('.cc-skillhub-alert.error')).toBeNull();
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalled();

    await openPublicationTools();
    expect(container.querySelector('.cc-skillhub-custom [role="status"]')?.textContent).toContain('当前助手的运行环境暂未连接。');
    expect(container.textContent).not.toContain('还没有自定义能力');
    const refresh = () => [...container.querySelectorAll('.cc-skillhub-local-actions button')].find(button => button.textContent.includes('刷新'));
    await act(async () => Simulate.click(refresh()));
    expect(api.getDevices).toHaveBeenCalledTimes(2);
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalled();

    api.getDevices.mockResolvedValue({ devices: [desktop, {
      ...desktop, deviceId: 'remote-42', bodyId: 'remote-body', runtimeRole: 'server', botUid: 42,
    }] });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1', bot_uid: '42', active_bot_uid: '42',
      skills: [{ local_skill_id: 'recovered', name: 'Recovered skill', relative_path: 'recovered' }],
    });
    await act(async () => Simulate.click(refresh()));
    expect(container.textContent).not.toContain('运行环境暂未连接');
    expect(container.textContent).toContain('Recovered skill');
    expect(requestSkillHubDeviceTool).toHaveBeenCalledTimes(1);
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'remote-42', toolName: 'skillhub.localWorkspace.get',
    }));
  });

  it('keeps an offline server Runtime authoritative instead of switching the desktop Bot', async () => {
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Local Bot', relation: 'owner' },
        { id: 44, display_name: 'Fermi', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getBotBodyStatus.mockImplementation((uid) => Promise.resolve(String(uid) === '44' ? {
      bot_uid: 44,
      state: 'offline',
      active: false,
      bound: true,
      body_id: 'fermi-server-body',
    } : {
      bot_uid: 42,
      state: 'online',
      active: true,
      bound: true,
      body_id: 'desktop-body',
    }));
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'desktop-7',
      bodyId: 'desktop-body',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }, {
      deviceId: 'fermi-server',
      bodyId: 'fermi-server-body',
      displayName: 'Fermi Runtime',
      runtimeRole: 'server',
      botUid: 44,
      active: false,
      routeConnected: false,
      routable: false,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
      ],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\local\\skills',
          skills: [],
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(container.textContent).toContain('当前助手的服务器暂未连接。');
    expect(container.querySelector('.cc-skillhub-custom [role="alert"]')).toBeNull();
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localBot.switch',
      payload: expect.objectContaining({ bot_uid: '44' }),
    }));
  });

  it('fails closed when the Bot body binding cannot be verified', async () => {
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Local Bot', relation: 'owner' },
        { id: 44, display_name: 'Fermi', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getBotBodyStatus.mockRejectedValue(new Error('temporary gateway failure'));
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'desktop-7',
      bodyId: 'desktop-body',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(container.textContent).toContain('暂时无法确认当前助手的运行环境。');
    expect(container.textContent).not.toContain('还没有自定义能力');
    expect(requestSkillHubDeviceTool.mock.calls.some(([request]) => (
      request.toolName === 'skillhub.localBot.switch'
    ))).toBe(false);
  });

  it('explains a server-side Bot switch safety rejection without retrying', async () => {
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Chandler', relation: 'owner' },
        { id: 44, display_name: 'Monica', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'desktop-7',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\chandler\\skills',
          skills: [],
        };
      }
      if (toolName === 'skillhub.localBot.switch' && payload.bot_uid === '44') {
        throw Object.assign(new Error('desktop switch was not performed'), {
          code: 'BOT_ACTIVE_ON_SERVER_RUNTIME',
        });
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(container.textContent).toContain('已停止切换本地 XiaoBa');
    const monicaSwitches = requestSkillHubDeviceTool.mock.calls.filter(([request]) => (
      request.toolName === 'skillhub.localBot.switch'
      && request.payload.bot_uid === '44'
    ));
    expect(monicaSwitches).toHaveLength(1);
  });

  it('uses a matching local name when removing a private ability', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{
        source: 'skillhub',
        skillId: 'priv_local1',
        version: 'private-v1',
        contentHash: 'c'.repeat(64),
      }],
    });
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localSkill.delete',
          'skillhub.localBot.switch',
        ],
      }],
    });
    let deleted = false;
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get') return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        skills_path: 'C:\\xiaoba\\skills',
        skills: deleted ? [] : [{
          local_skill_id: 'local-1',
          name: 'local-demo',
          description: 'Local demo',
          relative_path: 'local-demo',
          source: 'user',
          can_share: true,
          skill_hub: { reference: {
            source: 'skillhub',
            skillId: 'priv_local1',
            version: 'private-v1',
            contentHash: 'c'.repeat(64),
          } },
        }],
      };
      if (toolName === 'skillhub.localSkill.delete') {
        expect(payload).toMatchObject({ bot_uid: '42', local_skill_id: 'local-1' });
        deleted = true;
        return {
          schema: 'xiaoba.skillhub.local_delete.v1',
          bot_uid: '42',
          local_skill_id: 'local-1',
          deleted: true,
          backup_expires_at: '2026-09-23T00:00:00.000Z',
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });
    api.updateBotDefinitionSkills.mockResolvedValueOnce({ botId: '42', revision: 4, skills: [] });

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.querySelector('.cc-skillhub-added-title h3')?.textContent).toBe('local-demo');
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="删除 local-demo"]'));
      await Promise.resolve();
    });

    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation.textContent).toContain('删除“local-demo”的本地能力');
    expect(confirmation.textContent).toContain('保留 30 天备份（当前需管理员恢复）');
    expect(confirmation.textContent).not.toContain('priv_local1');
    await act(async () => {
      Simulate.click([...confirmation.querySelectorAll('button')]
        .find((button) => button.textContent === '确认删除并备份'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, []);
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localSkill.delete',
      payload: { bot_uid: '42', local_skill_id: 'local-1' },
    }));
    expect(container.textContent).toContain('已删除 local-demo，并保留 30 天备份（当前需管理员恢复）；同时已从 Agent“Owner Bot”移除');
    expect(container.textContent).not.toContain('priv_local1');
  });

  it('uses an accessible themed Agent listbox', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const trigger = container.querySelector('.cc-skillhub-agent-select-trigger');
    trigger.getBoundingClientRect = () => ({
      bottom: 104,
      height: 44,
      left: 100,
      right: 276,
      top: 60,
      width: 176,
      x: 100,
      y: 60,
      toJSON: () => ({}),
    });
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(trigger?.title).toBe('Owner Bot');
    await act(async () => {
      Simulate.click(trigger);
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const listbox = document.body.querySelector('[role="listbox"][aria-label="Agent 列表"]');
    expect(listbox).toBeTruthy();
    expect(listbox.style.left).toBe('100px');
    expect(listbox.style.width).toBe('176px');
    expect([...listbox.querySelectorAll('[role="option"]')].map((option) => option.textContent))
      .toEqual(['Owner Bot', 'Friend Bot']);
    expect(document.body.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Owner Bot');
    expect(document.body.querySelector('[role="option"][aria-selected="true"]')?.title).toBe('Owner Bot');

    await act(async () => {
      Simulate.keyDown(trigger, { key: 'Escape' });
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.body.querySelector('[role="listbox"][aria-label="Agent 列表"]')).toBeFalsy();
  });

  it('shows confirmed updates while marking a partially unresolved Agent', async () => {
    await act(async () => {
      root.render(<SkillHubView
        user={{ uid: 7 }}
        skillHubUpdateSummary={{
          total: 1,
          byBot: {
            42: {
              count: 1,
              status: 'partial',
              unavailableSkillIds: ['removed/skill'],
            },
          },
          detailsBySkillID: {},
        }}
      />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-skillhub-updates-filter')).toBeNull();
    expect(container.querySelector('.cc-skillhub-update-uncertain-note')).toBeNull();

    const trigger = container.querySelector('.cc-skillhub-agent-select-trigger');
    await act(async () => {
      Simulate.click(trigger);
    });
    const selectedOption = document.body.querySelector('[role="option"][aria-selected="true"]');
    expect(selectedOption?.textContent).toBe('Owner Bot1');
    expect(selectedOption?.querySelector('.cc-skillhub-agent-update-badge')?.getAttribute('aria-label')).toBe('1 个 Skill 可更新');
    expect(selectedOption?.getAttribute('aria-describedby')).toBeNull();
  });

  it('guides users to the owner with updates without adding an update filter', async () => {
    api.getMyBots.mockResolvedValue({ bots: [
      { uid: 42, display_name: 'David', relation: 'owner', is_owner: true },
      { uid: 44, display_name: '烙馍村村长', relation: 'owner', is_owner: true },
      { uid: 43, display_name: 'Friend Bot', relation: 'friend', is_owner: false, owner_id: 99 },
    ] });
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} skillHubUpdateSummary={{
        total: 2,
        byBot: {
          42: { status: 'ready', count: 0 },
          44: { status: 'ready', count: 2 },
          43: { status: 'ready', count: 99 },
        },
        detailsBySkillID: {},
      }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    expect(container.querySelector('.cc-skillhub-agent-label').textContent).toContain('2');
    expect(container.querySelector('.cc-skillhub-agent-update-hint')).toBeNull();
    expect(container.querySelector('.cc-skillhub-updates-filter')).toBeNull();
    await act(async () => { Simulate.click(container.querySelector('.cc-skillhub-agent-select-trigger')); });
    const options = [...document.body.querySelectorAll('[role="listbox"][aria-label="Agent 列表"] [role="option"]')];
    expect(options[0].querySelector('.cc-skillhub-agent-update-badge')).toBeNull();
    expect(options[1].querySelector('.cc-skillhub-agent-update-badge')?.textContent).toBe('2');
    expect(options[2].querySelector('.cc-skillhub-agent-update-badge')).toBeNull();
    await act(async () => {
      Simulate.click(options[1]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.cc-skillhub-agent-update-hint')).toBeNull();
    expect(container.querySelector('.cc-skillhub-agent-select-trigger').getAttribute('aria-label')).toBe('当前 Agent：烙馍村村长，2 个 Skill 可更新');
    expect(container.querySelector('.cc-skillhub-updates-filter')).toBeNull();
    expect(container.querySelector('#skillhub-catalogue-tab').getAttribute('aria-selected')).toBe('true');
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
  });

  it.each(['ready', 'partial', 'error'])('ignores a legacy update-only snapshot when the summary becomes %s with zero updates', async (status) => {
    const viewStateRef = { current: { userUID: '7', activeSection: 'added', updatesOnly: true } };
    const render = (summary) => <SkillHubView user={{ uid: 7 }} viewStateRef={viewStateRef} skillHubUpdateSummary={{ byBot: { 42: summary } }} />;
    await act(async () => { root.render(render({ status: 'ready', count: 1 })); });
    await act(async () => { root.render(render({ status, count: 0 })); });
    expect(container.querySelector('.cc-skillhub-added-item')).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-updates-filter')).toBeNull();
  });

  it.each([
    { status: 'ready', anotherUpdate: false, failure: false },
    { status: 'ready', anotherUpdate: true, failure: false },
    { status: 'partial', anotherUpdate: false, failure: false },
    { status: 'ready', anotherUpdate: false, failure: true },
  ])('keeps all cards visible and updates their priority only after a successful update: %j', async ({ status, anotherUpdate, failure }) => {
    const old = id => ({ source: 'skillhub', skillId: id, version: '1.0.0', contentHash: 'a'.repeat(64) });
    const installed = [old('tools/summarize'), old('tools/review')];
    api.getBotDefinitionSkills.mockResolvedValue({ botId: '42', revision: 3, skills: installed });
    api.searchSkillHubSkills.mockResolvedValue({ skills: [
      { id: 'tools/summarize', name: 'Summarize', latestVersion: '2.0.0', contentHash: 'b'.repeat(64) },
      { id: 'tools/review', name: 'Review', latestVersion: anotherUpdate ? '2.0.0' : '1.0.0', contentHash: 'a'.repeat(64) },
    ] });
    if (failure) api.updateBotDefinitionSkills.mockRejectedValue(new Error('update failed'));
    else api.updateBotDefinitionSkills.mockResolvedValue({ botId: '42', revision: 4, skills: [
      { ...installed[0], version: '2.0.0', contentHash: 'b'.repeat(64) }, installed[1],
    ] });
    await act(async () => { root.render(<SkillHubView user={{ uid: 7 }} skillHubUpdateSummary={{
      byBot: { 42: { status, count: anotherUpdate ? 2 : 1 } },
    }} />); });
    const summaryCard = () => [...container.querySelectorAll('.cc-skillhub-added-item')].find(card => card.querySelector('h3').textContent === 'Summarize');
    expect(summaryCard().classList.contains('is-updatable')).toBe(true);
    await act(async () => { Simulate.click(summaryCard().querySelector('.cc-skillhub-update-action')); });
    expect(container.querySelector('.cc-skillhub-updates-filter')).toBeNull();
    expect(container.querySelectorAll('.cc-skillhub-added-item')).toHaveLength(2);
    expect(summaryCard().classList.contains('is-updatable')).toBe(failure);
    expect(container.querySelectorAll('.is-updatable')).toHaveLength(Number(anotherUpdate) + Number(failure));
    if (failure) expect(container.textContent).toContain('update failed');
  });

  it('hides update guidance when no accessible owner has confirmed updates', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} skillHubUpdateSummary={{
        total: 9,
        byBot: {
          42: { status: 'error', count: 2 },
          43: { status: 'ready', count: 3 },
          999: { status: 'ready', count: 4 },
        },
      }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.cc-skillhub-agent-update-hint')).toBeNull();
    expect(container.querySelector('.cc-skillhub-agent-label .cc-skillhub-agent-update-badge')).toBeNull();
    await act(async () => { Simulate.click(container.querySelector('.cc-skillhub-agent-select-trigger')); });
    expect(document.body.querySelector('.cc-skillhub-agent-options .cc-skillhub-agent-update-badge')).toBeNull();
  });

  it.each([true, false])('recovers a retired directory snapshot into existing abilities (embedded: %s)', async embedded => {
    const viewStateRef = { current: { userUID: '7', activeSection: 'custom', selectedBotUID: '42' } };
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} embedded={embedded} viewStateRef={viewStateRef} />));
    expect(viewStateRef.current.activeSection).toBe('added');
    expect([...container.querySelectorAll('.cc-skillhub-tabs [role="tab"]')].map(tab => tab.id))
      .toEqual(['skillhub-added-tab', 'skillhub-catalogue-tab']);
    expect(container.querySelector('#skillhub-added-tab').getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('#skillhub-added-panel')).toBeTruthy();
    expect(container.querySelector('#skillhub-custom-panel, .cc-skillhub-local-card')).toBeNull();
    expect(container.textContent).not.toContain('运行目录');
    await openCatalogue({ all: false });
    expect(viewStateRef.current.activeSection).toBe('catalogue');
    expect(container.querySelector('.cc-skillhub-publication-tools')).toBeNull();
  });

  it('loads only owner bots and binds a precise SkillHub reference', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelectorAll('.cc-skillhub-bot-picker:first-child option')).toHaveLength(2);
    expect(container.textContent).toContain('tools/review');
    expect(container.textContent).toContain('Friend Bot');

    await openCatalogue();
    const installButton = addButton(container);
    await act(async () => {
      Simulate.click(installButton);
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, expect.arrayContaining([
      expect.objectContaining({
        source: 'skillhub',
        skillId: 'tools/summarize',
        version: '2.0.0',
        contentHash: 'b'.repeat(64),
      }),
    ]));
  });

  it('automatically applies an added Skill to a Runtime that supports the capability', async () => {
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'alice-device',
      displayName: 'Alice Laptop',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localWorkspace.applyDefinition',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
      if (toolName === 'skillhub.localWorkspace.get') return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: '42',
        active_bot_uid: '42',
        skills_path: 'C:\\xiaoba\\skills',
        skills: [],
      };
      if (toolName === 'skillhub.localWorkspace.applyDefinition') return {
        schema: 'xiaoba.skillhub.local_workspace.apply_definition.v1',
        bot_uid: '42',
        applied: true,
        apply_status: 'applied',
        synced_skills: 2,
      };
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openCatalogue();
    await act(async () => {
      Simulate.click(addButton(container));
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'alice-device',
      toolName: 'skillhub.localWorkspace.applyDefinition',
      payload: { bot_uid: '42' },
    }));
    expect(container.textContent).toContain('运行环境已应用');
  });

  it('keeps the Definition update successful when an old Runtime lacks auto-apply', async () => {
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'legacy-device',
      displayName: 'Legacy Laptop',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    }] });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      skills: [],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await openCatalogue();
    await act(async () => {
      Simulate.click(addButton(container));
      await Promise.resolve();
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalled();
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localWorkspace.applyDefinition',
    }));
    expect(container.textContent).toContain('运行环境等待应用');
  });

  it('loads a friend Bot as read-only metadata without touching local devices', async () => {
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    expect(container.textContent).toContain('用此工作区覆盖 Agent 配置');
    api.getDevices.mockClear();
    await act(async () => {
      Simulate.change(container.querySelector('.cc-skillhub-agent-native-select'), {
        target: { value: '43' },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.getAgentSkills).toHaveBeenCalledWith('43');
    expect(api.getBotDefinitionSkills).toHaveBeenCalledWith('42');
    expect(api.getDevices).not.toHaveBeenCalled();
    expect(container.textContent).toContain('cloud-html-artifact');
    expect(container.querySelector('.cc-skillhub-added-item .cc-skillhub-card-copy p')?.textContent).toBe('把网页发布为可分享的应用。');
    expect(container.textContent).not.toContain('私有能力');
    expect(container.textContent).toContain('第 2 版');
    expect(container.textContent).toContain('自有能力');
    expect(container.textContent).not.toMatch(/最近变更|上传时间待确认|仅当前 Agent/);
    expect(container.textContent).not.toContain('v2');
    expect(container.querySelector('.cc-skillhub-readonly-badge')).toBeNull();
    expect(container.querySelector('.cc-skillhub-content-header')).toBeNull();
    expect(container.querySelector('[aria-label="已同步能力"]')).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-ability-group-heading')).toBeNull();
    expect(container.querySelector('.cc-skillhub-publication-tools')).toBeNull();
    expect(container.textContent).not.toContain('用此工作区覆盖 Agent 配置');
    expect(container.querySelector('.cc-skillhub-availability')).toBeNull();
    expect(container.textContent).not.toContain('已配置，等待运行环境应用');
    expect(container.querySelector('#skillhub-added-tab')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.cc-skillhub-copy-action')).toBeNull();
    expect(container.querySelector('.cc-skillhub-delete-action')).toBeNull();

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="查看 cloud-html-artifact 详情"]'));
      await Promise.resolve();
      await Promise.resolve();
    });
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(api.getAgentSkillVersions).toHaveBeenCalledWith('43', 'private/review', {
      limit: 20,
      beforeRevision: 0,
    });
    expect(dialog.textContent).toContain('版本历史');
    expect(dialog.textContent).toContain('最近变更lin');
    expect(dialog.textContent).not.toContain('运行状态');
    expect(dialog.textContent).toContain('第 2 版');
    expect(dialog.textContent).toContain('当前使用');
    expect(dialog.textContent).toContain('第 1 版');
    expect(dialog.textContent).toContain('Bot 自动同步');
    expect(dialog.textContent).toContain('版本历史仅供查看');
    expect(dialog.textContent).not.toContain('回退到此版本');
  });

  it('discards an open history request when the selected Agent changes', async () => {
    const pendingHistory = deferred();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { uid: 42, display_name: 'Owner Bot', relation: 'owner', is_owner: true },
        { uid: 43, display_name: 'Friend A', relation: 'friend', is_owner: false, owner_id: 98 },
        { uid: 44, display_name: 'Friend B', relation: 'friend', is_owner: false, owner_id: 99 },
      ],
    });
    api.getAgentSkills.mockImplementation(async (uid) => ({
      botId: String(uid),
      skills_visibility: 'owner',
      skills: [{
        source: 'skillhub', skillId: 'private/review', version: `v-${uid}`,
        displayName: `review-${uid}`, revisionNumber: 1,
      }],
    }));
    api.getAgentSkillVersions.mockReturnValueOnce(pendingHistory.promise);

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.change(container.querySelector('.cc-skillhub-agent-native-select'), {
        target: { value: '43' },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="查看 review-43 详情"]'));
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
    expect(api.getAgentSkillVersions).toHaveBeenCalledWith('43', 'private/review', {
      limit: 20,
      beforeRevision: 0,
    });

    await act(async () => {
      Simulate.change(container.querySelector('.cc-skillhub-agent-native-select'), {
        target: { value: '44' },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeFalsy();
    await act(async () => {
      pendingHistory.resolve({ currentVersion: 'v-43', versions: [] });
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeFalsy();
  });

  it('loads a production local workspace and shares through the selected XiaoBa device', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{
        source: 'skillhub',
        skillId: 'priv_local1',
        version: 'sha256-private',
        contentHash: 'c'.repeat(64),
      }],
    });
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        displayName: 'Alice Laptop',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }, {
        deviceId: 'cloud-bot-runtime',
        displayName: 'XiaoBa Doubao Runtime',
        runtimeRole: 'server',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
      if (toolName === 'skillhub.localWorkspace.get') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\skills',
          skills: [{
            local_skill_id: 'local-1',
            name: 'local-demo',
            description: 'Local demo',
            relative_path: 'local-demo',
            source: 'user',
            can_share: true,
            skill_hub: {
              author: 'legacy-author',
              version: '1.0.0',
              reference: {
                source: 'skillhub',
                skillId: 'priv_local1',
                version: 'sha256-private',
                contentHash: 'c'.repeat(64),
              },
            },
          }],
        };
      }
      if (toolName === 'skillhub.localSkill.share') {
        return {
          schema: 'xiaoba.skillhub.local_share.v1',
          bot_uid: '42',
          skill: { id: 'alice/local-demo', name: 'local-demo' },
          latest_version: '1.0.0',
          content_hash: 'd'.repeat(64),
          skill_hub: {
            author: 'alice',
            version: '1.0.0',
            uploaded_at: '2026-08-05T00:00:00.000Z',
          },
        };
      }
      if (toolName === 'skillhub.localSkill.finalize') {
        return {
          schema: 'xiaoba.skillhub.local_finalize.v1',
          bot_uid: '42',
          skill_id: 'alice/local-demo',
          version: '1.0.0',
          content_hash: 'd'.repeat(64),
          direction: 'local_to_cloud',
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });
    api.updateBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 4,
      skills: [{
        source: 'skillhub',
        skillId: 'alice/local-demo',
        version: '1.0.0',
        contentHash: 'd'.repeat(64),
      }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.cc-skillhub-added-title h3')?.textContent).toBe('local-demo');
    expect(container.querySelector('.cc-skill-origin')?.textContent).toBe('自有能力');
    expect(container.textContent).not.toContain('priv_local1');

    expect(container.querySelector('button[aria-label="复制 local-demo"]')).toBeNull();

    await openPublicationTools();
    expect(container.querySelector('.cc-skillhub-device-picker')).toBeNull();
    expect(container.textContent).toContain('local-demo');
    expect(container.textContent).not.toContain('C:\\xiaoba\\skills');
    expect(container.textContent).not.toContain('复制路径');
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'alice-device',
      toolName: 'skillhub.localWorkspace.get',
      payload: expect.objectContaining({ bot_uid: '42', limit: 10 }),
    }));

    const shareButton = container.querySelector('.cc-skillhub-local-card button');
    expect(container.querySelector('.cc-skillhub-local-card')?.textContent).toContain('未发布');
    expect(shareButton.textContent).toContain('发布并添加');
    expect(shareButton.textContent).not.toContain('已发布到团队');
    await act(async () => {
      Simulate.click(shareButton);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await confirmPublishCategory();

    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'alice-device',
      toolName: 'skillhub.localSkill.share',
      payload: expect.objectContaining({
        bot_uid: '42',
        local_skill_id: 'local-1',
        skill_name: 'local-demo',
      }),
    }));
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, [expect.objectContaining({
      skillId: 'alice/local-demo',
      version: '1.0.0',
      contentHash: 'd'.repeat(64),
    })]);
    expect(api.getSkillHubVersion).toHaveBeenCalledWith(
      'alice/local-demo',
      '1.0.0',
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localSkill.finalize',
      payload: expect.objectContaining({
        skill_id: 'alice/local-demo',
        author: 'alice',
        uploaded_at: '2026-08-05T00:00:00.000Z',
      }),
    }));
  });

  it('shows a blocked local Skill without falsely marking it as published', async () => {
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        displayName: 'Alice Laptop',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      skills: [{
        local_skill_id: 'blocked-1',
        name: 'cloud-html-artifact',
        description: 'Publish HTML artifacts',
        relative_path: 'cloud-html-artifact',
        source: 'user',
        can_share: false,
        share_error: 'Skill contains sensitive material and cannot be uploaded: scripts/publish-html-directory.mjs',
        skill_hub: {
          author: 'alice',
          version: '1.0.0',
          uploaded_at: '2026-08-05T00:00:00.000Z',
        },
      }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();

    const card = container.querySelector('.cc-skillhub-local-card');
    expect(card.textContent).toContain('cloud-html-artifact');
    expect(card.textContent).toContain('无法发布');
    expect(card.textContent).toContain('scripts/publish-html-directory.mjs');
    expect(card.textContent).not.toContain('已发布到团队');
    expect(card.querySelector('.cc-skillhub-validation-error')).not.toBeNull();
    expect(card.querySelector('button').disabled).toBe(true);
    expect(card.querySelector('button').textContent).toContain('请先修复此 Skill');
    expect(requestSkillHubDeviceTool).toHaveBeenCalledTimes(1);
  });

  it('keeps local Skill cards visible when publishing one Skill fails', async () => {
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        displayName: 'Alice Laptop',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
      if (toolName === 'skillhub.localWorkspace.get') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\skills',
          skills: [{
            local_skill_id: 'short-description',
            name: 'ocr',
            description: '图片 OCR',
            relative_path: 'ocr',
            source: 'user',
            can_share: true,
          }],
        };
      }
      if (toolName === 'skillhub.localSkill.share') {
        throw new Error('description 校验失败');
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();

    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-local-card button'));
      await Promise.resolve();
      await Promise.resolve();
    });
    await confirmPublishCategory();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('description 校验失败');
    expect(container.querySelector('.cc-skillhub-local-card')?.textContent).toContain('ocr');
    expect(container.querySelector('.cc-skillhub-local-card button')?.disabled).toBe(false);
  });

  it('retries a version share only after confirmation and sends confirm_publish', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{
        source: 'skillhub',
        skillId: 'priv_local1',
        version: 'sha256-private',
        contentHash: 'c'.repeat(64),
      }],
    });
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    let shareAttempts = 0;
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => {
      if (toolName === 'skillhub.localWorkspace.get') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\skills',
          skills: [{
            local_skill_id: 'local-1',
            name: 'local-demo',
            relative_path: 'local-demo',
            source: 'user',
            can_share: true,
          }],
        };
      }
      if (toolName === 'skillhub.localSkill.share') {
        shareAttempts += 1;
        if (shareAttempts === 1) {
          return {
            schema: 'xiaoba.skillhub.local_share.v1',
            bot_uid: '42',
            requires_confirmation: true,
          };
        }
        return {
          schema: 'xiaoba.skillhub.local_share.v1',
          bot_uid: '42',
          skill: { id: 'alice/local-demo', name: 'local-demo' },
          latest_version: '2.0.0',
          content_hash: 'd'.repeat(64),
        };
      }
      if (toolName === 'skillhub.localSkill.finalize') {
        return {
          schema: 'xiaoba.skillhub.local_finalize.v1',
          bot_uid: '42',
          skill_id: 'alice/local-demo',
          version: '2.0.0',
          content_hash: 'd'.repeat(64),
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });
    api.getSkillHubVersion.mockResolvedValue({
      version: {
        id: 'alice/local-demo',
        version: '2.0.0',
        contentHash: 'd'.repeat(64),
      },
    });
    api.updateBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 4,
      skills: [{
        source: 'skillhub',
        skillId: 'alice/local-demo',
        version: '2.0.0',
        contentHash: 'd'.repeat(64),
      }],
    });
    const nativeConfirm = vi.fn(() => true);
    vi.stubGlobal('confirm', nativeConfirm);

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-local-card button'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await confirmPublishCategory();

    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation.textContent).toContain('发布“local-demo”的新版本');
    expect(requestSkillHubDeviceTool.mock.calls.filter(([request]) => request.toolName === 'skillhub.localSkill.share')).toHaveLength(1);
    await act(async () => {
      Simulate.click([...confirmation.querySelectorAll('button')].find(button => button.textContent === '发布新版本'));
      await new Promise(resolve => setTimeout(resolve, 0));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    const shareCalls = requestSkillHubDeviceTool.mock.calls
      .map(([request]) => request)
      .filter((request) => request.toolName === 'skillhub.localSkill.share');
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(shareCalls).toHaveLength(2);
    expect(shareCalls[0].payload.confirm_publish).toBeUndefined();
    expect(shareCalls[1].payload.confirm_publish).toBe(true);
  });

  it('refreshes after a revision conflict instead of overwriting remote changes', async () => {
    api.updateBotDefinitionSkills.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    const installButton = addButton(container);
    await act(async () => {
      Simulate.click(installButton);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.getBotDefinitionSkills).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('已刷新，请再试一次');
  });

  it('shows one capability loading indicator on initial load and manual refresh', async () => {
    const initial = deferred();
    const refresh = deferred();
    api.getBotDefinitionSkills.mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    const expectOneLoader = () => {
      expect(container.querySelectorAll('.cc-loading-state')).toHaveLength(1);
      expect(container.textContent).toContain('正在读取 Agent 能力');
      expect(container.querySelector('.cc-skillhub-progress')).toBeNull();
    };
    expectOneLoader();
    await act(async () => initial.resolve({ botId: '42', revision: 1, skills: [] }));
    expect(container.querySelector('.cc-loading-state')).toBeNull();
    await act(async () => Simulate.click(container.querySelector('[aria-label="刷新当前 Agent 的能力"]')));
    expectOneLoader();
    await act(async () => refresh.resolve({ botId: '42', revision: 2, skills: [] }));
    expect(container.querySelector('.cc-loading-state')).toBeNull();
    expect(container.textContent).toContain('当前没有已配置的能力');
    expect(container.textContent).toContain('尚未核实运行环境');
  });

  it('ignores a late definition response after switching bots', async () => {
    const botA = deferred();
    const botB = deferred();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => (
      String(uid) === '42' ? botA.promise : botB.promise
    ));

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
    });
    await act(async () => {
      botA.resolve({ revision: 1, skills: [{ source: 'skillhub', skillId: 'bot-a/skill', version: '1', contentHash: 'a'.repeat(64) }] });
      await Promise.resolve();
    });
    expect(container.textContent).toContain('正在读取 Agent 能力');
    expect(container.querySelectorAll('.cc-loading-state')).toHaveLength(1);
    expect(container.querySelector('.cc-skillhub-progress')).toBeNull();
    expect(container.textContent).not.toContain('bot-a/skill');
    await act(async () => {
      botB.resolve({ revision: 2, skills: [{ source: 'skillhub', skillId: 'bot-b/skill', version: '1', contentHash: 'b'.repeat(64) }] });
      await Promise.resolve();
    });

    expect(container.textContent).toContain('bot-b/skill');
    expect(container.textContent).not.toContain('bot-a/skill');
  });

  it.each(['loading', 'loaded'])('ignores an old device failure while the new Agent is %s', async phase => {
    const oldDevices = deferred();
    const currentDevices = deferred();
    api.getMyBots.mockResolvedValue({ bots: [
      { uid: 42, display_name: 'Bot A', relation: 'owner' },
      { uid: 44, display_name: 'Bot B', relation: 'owner' },
    ] });
    api.getDevices.mockReturnValueOnce(oldDevices.promise).mockReturnValueOnce(currentDevices.promise);
    requestSkillHubDeviceTool.mockImplementation(async ({ payload }) => ({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: payload.bot_uid,
      active_bot_uid: payload.bot_uid,
      skills: [{ local_skill_id: 'b-skill', name: 'B workspace skill', relative_path: 'b-skill' }],
    }));
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await act(async () => Simulate.change(container.querySelector('.cc-skillhub-bot-picker select'), { target: { value: '44' } }));
    await openPublicationTools();
    const refreshButton = () => [...container.querySelectorAll('.cc-skillhub-local-actions button')].find(button => button.textContent.includes('刷新'));
    expect(refreshButton().disabled).toBe(true);
    if (phase === 'loading') {
      await act(async () => oldDevices.reject(new Error('Old Agent device failure')));
      expect(refreshButton().disabled).toBe(true);
      expect(container.textContent).not.toContain('Old Agent device failure');
    }
    await act(async () => currentDevices.resolve({ devices: [{
      deviceId: 'server-b', runtimeRole: 'server', botUid: 44,
      active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1', 'skillhub.localSkill.share', 'skillhub.localSkill.finalize'],
    }] }));
    if (phase === 'loaded') await act(async () => oldDevices.reject(new Error('Old Agent device failure')));
    expect(container.textContent).toContain('B workspace skill');
    expect(container.textContent).not.toContain('Old Agent device failure');
    expect(refreshButton().disabled).toBe(false);
  });

  it('does not restore an older route after switching away and back to the same Agent', async () => {
    const oldDevices = deferred();
    const server = (botUid, deviceId) => ({
      deviceId, runtimeRole: 'server', botUid,
      active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1', 'skillhub.localSkill.share', 'skillhub.localSkill.finalize'],
    });
    api.getMyBots.mockResolvedValue({ bots: [
      { uid: 42, display_name: 'Bot A', relation: 'owner' },
      { uid: 44, display_name: 'Bot B', relation: 'owner' },
    ] });
    api.getDevices.mockReturnValueOnce(oldDevices.promise)
      .mockResolvedValueOnce({ devices: [server(44, 'server-b')] })
      .mockResolvedValueOnce({ devices: [server(42, 'server-a-new')] });
    requestSkillHubDeviceTool.mockImplementation(async ({ payload }) => ({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: payload.bot_uid, active_bot_uid: payload.bot_uid, skills: [],
    }));
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await act(async () => Simulate.change(container.querySelector('.cc-skillhub-bot-picker select'), { target: { value: '44' } }));
    await act(async () => Simulate.change(container.querySelector('.cc-skillhub-bot-picker select'), { target: { value: '42' } }));
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'server-a-new' }));
    await act(async () => oldDevices.resolve({ devices: [server(42, 'server-a-old')] }));
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'server-a-old' }));
  });

  it('does not discover a workspace from a device response after leaving SkillHub', async () => {
    const pending = deferred();
    api.getDevices.mockReturnValueOnce(pending.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await act(async () => root.render(null));
    await act(async () => pending.resolve({ devices: [{
      deviceId: 'server-old', runtimeRole: 'server', botUid: 42,
      active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1', 'skillhub.localSkill.share', 'skillhub.localSkill.finalize'],
    }] }));
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalled();
  });

  it('opens the workspace SkillHub on the full catalogue with search and recent publications', async () => {
    const viewStateRef = { current: null };
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} embedded viewStateRef={viewStateRef} />));
    expect(container.querySelector('#skillhub-catalogue-tab').getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.cc-skillhub-search-toggle')).toBeTruthy();
    expect(container.querySelector('.cc-skillhub-category-trigger').textContent).toBe('全部分类');
    expect(container.querySelector('.cc-skillhub-sort-trigger').textContent).toBe('最近发布');
    expect(viewStateRef.current.catalogueCategory).toBe('');
  });

  it('restores browsing context and catalogue while revalidating Agent authority, preserving results on refresh failure', async () => {
    const viewStateRef = { current: null };
    api.getMyBots.mockResolvedValue({ bots: [
      { uid: 42, display_name: 'Bot A', relation: 'owner' },
      { uid: 44, display_name: 'Bot B', relation: 'owner' },
    ] });
    api.searchSkillHubSkills.mockResolvedValue({ skills: [{
      id: 'tools/code-helper', name: 'Code helper', primaryCategory: 'development', latestVersion: '1.0.0', contentHash: 'b'.repeat(64),
    }] });
    const view = <SkillHubView user={{ uid: 7 }} viewStateRef={viewStateRef} />;
    await act(async () => root.render(view));
    await act(async () => Simulate.change(container.querySelector('.cc-skillhub-bot-picker select'), { target: { value: '44' } }));
    await openCatalogue();
    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    await act(async () => {
      Simulate.change(container.querySelector('#cc-skillhub-search-input'), { target: { value: 'Code' } });
      Simulate.click([...container.querySelectorAll('.cc-skillhub-category-filter button')].find(button => button.textContent === '开发工具'));
    });
    const page = container.querySelector('.cc-skillhub-page');
    page.scrollTop = 240;
    await act(async () => Simulate.scroll(page));
    await act(async () => container.querySelector('.cc-skillhub-card-open').click());
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => root.render(null));

    const definition = deferred();
    const catalogue = deferred();
    api.getBotDefinitionSkills.mockReturnValue(definition.promise);
    api.searchSkillHubSkills.mockReturnValue(catalogue.promise);
    await act(async () => root.render(view));
    expect(container.querySelector('#skillhub-catalogue-tab').getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.cc-skillhub-bot-picker select').value).toBe('44');
    expect(container.querySelector('#cc-skillhub-search-input').value).toBe('Code');
    expect(container.querySelector('.cc-skillhub-category-filter button[aria-pressed="true"]').textContent).toBe('全部');
    expect(container.querySelector('.cc-skillhub-page').scrollTop).toBe(240);
    await openCatalogue();
    expect(container.querySelector('.cc-skillhub-card h3').textContent).toBe('Code helper');
    expect(addButton(container).disabled).toBe(true);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(api.searchSkillHubSkills).toHaveBeenLastCalledWith('Code', { searchMode: 'name' });
    expect(viewStateRef.current.definition).toBeUndefined();
    expect(viewStateRef.current.devices).toBeUndefined();

    await act(async () => {
      catalogue.reject(new Error('temporarily offline'));
      definition.resolve({ revision: 9, skills: [] });
    });
    expect(container.querySelector('.cc-skillhub-card h3').textContent).toBe('Code helper');
    expect(container.textContent).toContain('已保留上次加载的能力');
    expect(addButton(container).disabled).toBe(false);
    api.searchSkillHubSkills.mockResolvedValue({ skills: [{ id: 'tools/new-code', name: 'Code refreshed', primaryCategory: 'development' }] });
    await act(async () => Simulate.click(container.querySelector('button[aria-label="重新加载能力库"]')));
    expect(container.querySelector('.cc-skillhub-card h3').textContent).toBe('Code refreshed');
    expect(container.textContent).not.toContain('temporarily offline');
  });

  it('does not reuse another account browsing snapshot or catalogue', async () => {
    const viewStateRef = { current: {
      userUID: 'different-user', activeSection: 'catalogue', query: 'private', category: 'development', scrollTop: 240,
      catalogue: [{ skillId: 'private/cached', displayName: 'Private cached skill' }],
    } };
    const pending = deferred();
    api.searchSkillHubSkills.mockReturnValue(pending.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} viewStateRef={viewStateRef} />));
    await openCatalogue();
    expect(container.querySelector('#cc-skillhub-search-input')).toBeNull();
    expect(container.querySelector('.cc-skillhub-search-toggle')).toBeTruthy();
    expect(container.textContent).not.toContain('Private cached skill');
    expect(viewStateRef.current.userUID).toBe('7');
    await act(async () => root.render(null));
    await act(async () => pending.resolve({ skills: [{ id: 'late/skill', name: 'Late skill' }] }));
    expect(viewStateRef.current.catalogue).toEqual([]);
  });

  it.each([401, 403])('clears the preserved legacy catalogue after a %s response', async status => {
    const viewStateRef = { current: {
      userUID: '7', activeSection: 'catalogue', catalogue: [{ skillId: 'private/cached', displayName: 'Private cached skill' }],
    } };
    api.searchSkillHubSkills.mockRejectedValueOnce(Object.assign(new Error('Access denied'), { status }));
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} viewStateRef={viewStateRef} />));
    await openCatalogue();
    expect(container.textContent).not.toContain('Private cached skill');
    expect(container.textContent).toContain('Access denied');
    expect(viewStateRef.current.catalogue).toEqual([]);
  });

  it('restores the remembered Bot without treating page load as a switch request', async () => {
    globalThis.localStorage.setItem('catsco.skillhub.selectedBot.7', '44');
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-skillhub-bot-picker select').value).toBe('44');
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localBot.switch',
    }));
  });

  it('does not switch the fallback Bot until the user explicitly requests it', async () => {
    api.getDevices.mockResolvedValueOnce({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockRejectedValue(
      Object.assign(new Error('Bot is not active'), { code: 'BOT_NOT_ACTIVE' }),
    );

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();

    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localWorkspace.get',
    }));
    expect(requestSkillHubDeviceTool).not.toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localBot.switch',
    }));
    expect(container.textContent).toContain('当前 Bot 尚未在本地 XiaoBa 激活');
  });

  it('uses target XiaoBa wording when the initial workspace request times out', async () => {
    api.getDevices.mockResolvedValueOnce({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockRejectedValue(
      Object.assign(new Error('等待本地 XiaoBa 响应超时'), { code: 'skillhub_device_timeout' }),
    );

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();

    expect(container.textContent).toContain('等待目标 XiaoBa 响应超时');
    expect(container.textContent).not.toContain('等待本地 XiaoBa 响应超时');
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localWorkspace.get',
      payload: expect.objectContaining({ limit: 10 }),
    }));
  });

  it('recovers an unavailable route and workspace handoff during an explicit Bot switch', async () => {
    vi.useFakeTimers();
    const readyDevice = {
      deviceId: 'alice-device',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities: [
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
      ],
    };
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({ devices: [readyDevice] });
    let botBWorkspaceAttempts = 0;
    requestSkillHubDeviceTool.mockImplementation(({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\bot-a\\skills',
          skills: [],
        });
      }
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '44') {
        botBWorkspaceAttempts += 1;
        if (botBWorkspaceAttempts === 1) {
          return Promise.reject(Object.assign(new Error('no route'), { code: 'target_device_unavailable' }));
        }
        if (botBWorkspaceAttempts === 2) {
          return Promise.reject(Object.assign(new Error('Bot is not active'), { code: 'BOT_NOT_ACTIVE' }));
        }
        if (botBWorkspaceAttempts === 3) {
          return Promise.reject(Object.assign(
            new Error('Bot Skill workspace ownership is changing (42 -> 44); retry the write.'),
            { code: 'SKILLHUB_OPERATION_FAILED' },
          ));
        }
        if (botBWorkspaceAttempts === 4) {
          return Promise.reject(Object.assign(new Error('no route'), { code: 'target_device_unavailable' }));
        }
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '44',
          active_bot_uid: '44',
          skills_path: 'C:\\xiaoba\\bot-b\\skills',
          skills: [{ local_skill_id: 'bot-b-test', name: 'Bot B test skill', relative_path: 'bot-b-test' }],
        });
      }
      if (toolName === 'skillhub.localBot.switch') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.bot_switch.v1',
          bot_uid: payload.bot_uid,
          switching: true,
        });
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
    });
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localBot.switch',
      payload: expect.objectContaining({ bot_uid: '44' }),
    }));
    expect(requestSkillHubDeviceTool.mock.calls
      .map(([request]) => request)
      .filter((request) => (
        request.toolName === 'skillhub.localWorkspace.get'
        && request.payload.bot_uid === '44'
      )))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ payload: expect.objectContaining({ limit: 10 }) }),
      ]));

    await act(async () => {
      await vi.runAllTimersAsync();
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-skillhub-local-card')?.textContent).toContain('Bot B test skill');
    expect(container.textContent).not.toContain('no route');
    expect(globalThis.localStorage.getItem('catsco.skillhub.selectedBot.7')).toBe('44');
  });

  it('sends a newer switch intent when the user returns to the currently active Bot', async () => {
    vi.useFakeTimers();
    const capabilities = [
      'skillhub.localWorkspace.get',
      'skillhub.localWorkspace.pagination.v1',
      'skillhub.localSkill.share',
      'skillhub.localSkill.finalize',
      'skillhub.localBot.switch',
    ];
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities,
      }],
    });
    requestSkillHubDeviceTool.mockImplementation(({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: payload.bot_uid,
          active_bot_uid: payload.bot_uid,
          skills_path: `C:\\xiaoba\\bot-${payload.bot_uid}\\skills`,
          skills: [],
        });
      }
      if (toolName === 'skillhub.localBot.switch') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.bot_switch.v1',
          bot_uid: payload.bot_uid,
          switching: true,
        });
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      picker.value = '42';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });

    const switchIntents = requestSkillHubDeviceTool.mock.calls
      .map(([request]) => request)
      .filter((request) => request.toolName === 'skillhub.localBot.switch')
      .map((request) => request.payload.bot_uid);
    expect(switchIntents).toEqual(['44', '42']);
  });

  it('re-submits an accepted switch once without creating a connector restart loop', async () => {
    vi.useFakeTimers();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    let botBWorkspaceAttempts = 0;
    requestSkillHubDeviceTool.mockImplementation(({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\bot-a\\skills',
          skills: [],
        });
      }
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '44') {
        botBWorkspaceAttempts += 1;
        if (botBWorkspaceAttempts <= 4) {
          return Promise.reject(Object.assign(new Error('Bot is not active'), { code: 'BOT_NOT_ACTIVE' }));
        }
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '44',
          active_bot_uid: '44',
          skills_path: 'C:\\xiaoba\\bot-b\\skills',
          skills: [{ local_skill_id: 'bot-b-test', name: 'Bot B test skill', relative_path: 'bot-b-test' }],
        });
      }
      if (toolName === 'skillhub.localBot.switch') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.bot_switch.v1',
          bot_uid: payload.bot_uid,
          switching: true,
        });
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.runAllTimersAsync();
      await Promise.resolve();
    });

    const botBSwitches = requestSkillHubDeviceTool.mock.calls
      .map(([request]) => request)
      .filter((request) => (
        request.toolName === 'skillhub.localBot.switch'
        && request.payload.bot_uid === '44'
      ));
    expect(botBSwitches).toHaveLength(2);
    expect(container.querySelector('.cc-skillhub-local-card')?.textContent).toContain('Bot B test skill');
  });

  it('does not repeat recovery when the one re-submitted switch returns a retryable error', async () => {
    vi.useFakeTimers();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    let botBWorkspaceAttempts = 0;
    let switchAttempts = 0;
    requestSkillHubDeviceTool.mockImplementation(({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '42',
          active_bot_uid: '42',
          skills_path: 'C:\\xiaoba\\bot-a\\skills',
          skills: [],
        });
      }
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '44') {
        botBWorkspaceAttempts += 1;
        if (botBWorkspaceAttempts <= 4) {
          return Promise.reject(Object.assign(new Error('Bot is not active'), { code: 'BOT_NOT_ACTIVE' }));
        }
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '44',
          active_bot_uid: '44',
          skills_path: 'C:\\xiaoba\\bot-b\\skills',
          skills: [{ local_skill_id: 'bot-b-test', name: 'Bot B test skill', relative_path: 'bot-b-test' }],
        });
      }
      if (toolName === 'skillhub.localBot.switch') {
        switchAttempts += 1;
        if (payload.bot_uid === '44' && switchAttempts === 2) {
          return Promise.reject(Object.assign(new Error('Workspace is changing'), {
            code: 'WORKSPACE_SWITCHING',
          }));
        }
        return Promise.resolve({
          schema: 'xiaoba.skillhub.bot_switch.v1',
          bot_uid: payload.bot_uid,
          switching: true,
        });
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.runAllTimersAsync();
      await Promise.resolve();
    });

    const botBSwitches = requestSkillHubDeviceTool.mock.calls
      .map(([request]) => request)
      .filter((request) => (
        request.toolName === 'skillhub.localBot.switch'
        && request.payload.bot_uid === '44'
      ));
    expect(botBSwitches).toHaveLength(2);
    expect(container.querySelector('.cc-skillhub-local-card')?.textContent).toContain('Bot B test skill');
  });

  it('does not switch back to a stale Bot after a late BOT_NOT_ACTIVE response', async () => {
    vi.useFakeTimers();
    const botAWorkspace = deferred();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve({
      botId: String(uid),
      revision: 1,
      skills: [],
    }));
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockImplementation(({ toolName, payload }) => {
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '42') {
        return botAWorkspace.promise;
      }
      if (toolName === 'skillhub.localWorkspace.get' && payload.bot_uid === '44') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: '44',
          active_bot_uid: '44',
          skills_path: 'C:\\xiaoba\\bot-b\\skills',
          skills: [{ local_skill_id: 'bot-b-test', name: 'Bot B test skill', relative_path: 'bot-b-test' }],
        });
      }
      if (toolName === 'skillhub.localBot.switch') {
        return Promise.resolve({
          schema: 'xiaoba.skillhub.bot_switch.v1',
          bot_uid: payload.bot_uid,
        });
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      toolName: 'skillhub.localWorkspace.get',
      payload: expect.objectContaining({ bot_uid: '42' }),
    }));

    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
    });
    await act(async () => {
      botAWorkspace.reject(Object.assign(new Error('Bot is not active'), { code: 'BOT_NOT_ACTIVE' }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const staleSwitches = requestSkillHubDeviceTool.mock.calls
      .map(([request]) => request)
      .filter((request) => (
        request.toolName === 'skillhub.localBot.switch'
        && request.payload.bot_uid === '42'
      ));
    expect(staleSwitches).toHaveLength(0);
    expect(container.querySelector('.cc-skillhub-local-card')?.textContent).toContain('Bot B test skill');
  });

  it('switches the current Bot after one refresh discovers the first desktop XiaoBa', async () => {
    vi.useFakeTimers();
    const capabilities = [
      'skillhub.localWorkspace.get',
      'skillhub.localWorkspace.pagination.v1',
      'skillhub.localSkill.share',
      'skillhub.localSkill.finalize',
      'skillhub.localBot.switch',
    ];
    const device = {
      deviceId: 'device-a',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities,
    };
    api.getDevices
      .mockResolvedValueOnce({ devices: [] })
      .mockResolvedValue({ devices: [device] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName === 'skillhub.localBot.switch') {
        return { schema: 'xiaoba.skillhub.bot_switch.v1', bot_uid: payload.bot_uid };
      }
      if (toolName === 'skillhub.localWorkspace.get') {
        return {
          schema: 'xiaoba.skillhub.local_workspace.v1',
          bot_uid: payload.bot_uid,
          active_bot_uid: payload.bot_uid,
          skills_path: 'C:\\xiaoba\\skills',
          skills: [],
        };
      }
      throw new Error(`unexpected tool ${toolName}`);
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    expect(container.textContent).toContain('没有检测到支持 SkillHub 的在线 XiaoBa 运行环境');

    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-local-actions button:last-child'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestSkillHubDeviceTool).toHaveBeenCalledWith(expect.objectContaining({
      deviceId: 'device-a',
      toolName: 'skillhub.localBot.switch',
    }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.cc-skillhub-custom').textContent).toContain('还没有自定义能力');
    expect(requestSkillHubDeviceTool.mock.calls.filter(([request]) => (
      request.toolName === 'skillhub.localWorkspace.get'
    ))).toHaveLength(1);
  });

  it('clears an automatic route when a second desktop XiaoBa comes online', async () => {
    const capabilities = [
      'skillhub.localWorkspace.get',
      'skillhub.localWorkspace.pagination.v1',
      'skillhub.localSkill.share',
      'skillhub.localSkill.finalize',
      'skillhub.localBot.switch',
    ];
    const deviceA = {
      deviceId: 'device-a',
      displayName: 'Device A',
      runtimeRole: 'desktop',
      active: true,
      routeConnected: true,
      routable: true,
      capabilities,
    };
    const deviceB = {
      ...deviceA,
      deviceId: 'device-b',
      displayName: 'Device B',
    };
    api.getDevices
      .mockResolvedValueOnce({ devices: [deviceA] })
      .mockResolvedValue({ devices: [deviceA, deviceB] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName, payload }) => {
      if (toolName !== 'skillhub.localWorkspace.get') throw new Error(`unexpected tool ${toolName}`);
      return {
        schema: 'xiaoba.skillhub.local_workspace.v1',
        bot_uid: payload.bot_uid,
        active_bot_uid: payload.bot_uid,
        skills_path: 'C:\\xiaoba\\skills',
        skills: [],
      };
    });
    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await openPublicationTools();
    expect(container.querySelector('.cc-skillhub-custom').textContent).toContain('还没有自定义能力');
    expect(requestSkillHubDeviceTool).toHaveBeenCalledTimes(1);

    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-local-actions button:last-child'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-skillhub-device-picker')).toBeNull();
    expect(container.textContent).toContain('检测到多个可用的 XiaoBa 运行环境');
    expect(container.textContent).not.toContain('正在读取本地能力');
    expect(requestSkillHubDeviceTool).toHaveBeenCalledTimes(1);
  });

  it('ignores a late save response after switching bots', async () => {
    const saveBotA = deferred();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve(
      String(uid) === '42'
        ? { revision: 3, skills: [{ source: 'skillhub', skillId: 'bot-a/current', version: '1', contentHash: 'a'.repeat(64) }] }
        : { revision: 8, skills: [{ source: 'skillhub', skillId: 'bot-b/current', version: '1', contentHash: 'c'.repeat(64) }] },
    ));
    api.updateBotDefinitionSkills.mockReturnValueOnce(saveBotA.promise);

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    const installButton = addButton(container);
    await act(async () => {
      Simulate.click(installButton);
      await Promise.resolve();
    });

    await openAdded();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openAdded();
    expect(container.textContent).toContain('bot-b/current');

    await act(async () => {
      saveBotA.resolve({
        revision: 4,
        skills: [{ source: 'skillhub', skillId: 'bot-a/saved', version: '1', contentHash: 'd'.repeat(64) }],
      });
      await Promise.resolve();
    });

    expect(container.textContent).toContain('bot-b/current');
    expect(container.textContent).not.toContain('bot-a/saved');
  });

  it('does not bind while the selected Bot definition is still loading', async () => {
    const botB = deferred();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => (
      String(uid) === '42'
        ? Promise.resolve({ revision: 3, skills: [{ source: 'skillhub', skillId: 'bot-a/current', version: '1', contentHash: 'a'.repeat(64) }] })
        : botB.promise
    ));

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
    });

    await openCatalogue();
    const installButton = addButton(container);
    expect(installButton.disabled).toBe(true);
    await act(async () => {
      Simulate.click(installButton);
      await Promise.resolve();
    });
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();

    await act(async () => {
      botB.resolve({ revision: 8, skills: [] });
      await Promise.resolve();
    });
  });

  function prepareCatalogue() {
    const skills = ['one', 'two', 'three', 'four'].map(name => ({
      id: `tools/${name}`, name, latestVersion: '1.0.0', contentHash: 'e'.repeat(64),
    }));
    api.searchSkillHubSkills.mockResolvedValue({ skills });
    api.updateBotDefinitionSkills.mockImplementation(async (botId, revision, refs) => ({
      botId, revision: revision + 1, skills: refs,
    }));
    return skills;
  }

  it('lets another card queue while saving and uses the returned revision for all later clicks', async () => {
    prepareCatalogue();
    const first = deferred();
    api.updateBotDefinitionSkills.mockReturnValueOnce(first.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await openCatalogue();
    const buttons = [...container.querySelectorAll('.cc-skillhub-card-actions button.primary')];
    await act(async () => buttons[0].click());
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[1].disabled).toBe(false);
    const progress = container.querySelector('.cc-skillhub-navigation + .cc-skill-install-progress');
    expect(progress.nextElementSibling).toBe(container.querySelector('.cc-skillhub-results'));
    await act(async () => progress.querySelector('[aria-expanded]').click());
    expect(progress.querySelector('.cc-skill-bar-row + progress + ul')).toBeTruthy();
    await act(async () => buttons.slice(1).forEach(button => button.click()));
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledTimes(1);
    const initial = api.updateBotDefinitionSkills.mock.calls[0][2];
    await act(async () => first.resolve({ botId: '42', revision: 6, skills: initial }));
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledTimes(2);
    const [bot, revision, refs] = api.updateBotDefinitionSkills.mock.calls[1];
    expect([bot, revision]).toEqual(['42', 6]);
    expect(refs).toEqual(expect.arrayContaining(initial));
    expect(new Set(refs.map(item => item.skillId)).size).toBe(5);
    expect(container.querySelector('.cc-skill-install-bar').textContent).toContain('4 项已保存');
  });

  it('submits selected additions together, retaining the configured skills, and applies once', async () => {
    prepareCatalogue();
    api.getDevices.mockResolvedValue({ devices: [{
      deviceId: 'server', runtimeRole: 'server', botUid: '42', active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1',
        'skillhub.localWorkspace.applyDefinition', 'skillhub.localSkill.share', 'skillhub.localSkill.finalize'],
    }] });
    requestSkillHubDeviceTool.mockImplementation(async ({ toolName }) => toolName.endsWith('applyDefinition')
      ? { schema: 'xiaoba.skillhub.local_workspace.apply_definition.v1', bot_uid: '42', applied: true }
      : { schema: 'xiaoba.skillhub.local_workspace.v1', bot_uid: '42', active_bot_uid: '42', skills: [] });
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await openCatalogue();
    await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent.includes('批量添加')).click());
    const choices = [...container.querySelectorAll('.cc-skill-pick')];
    expect(choices).toHaveLength(4);
    await act(async () => choices.forEach(choice => choice.click()));
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(container.querySelector('.cc-skillhub-results + .cc-skill-selection')).toBeTruthy();
    expect(container.querySelector('.cc-skill-install-progress')).toBeNull();
    vi.useFakeTimers();
    await act(async () => container.querySelector('.cc-skill-selection button.primary').click());
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledTimes(1);
    const [bot, revision, refs] = api.updateBotDefinitionSkills.mock.calls[0];
    expect([bot, revision]).toEqual(['42', 3]);
    expect(refs.map(ref => ref.skillId).sort()).toEqual(['tools/four', 'tools/one', 'tools/review', 'tools/three', 'tools/two']);
    expect(requestSkillHubDeviceTool.mock.calls.filter(([req]) => req.toolName.endsWith('applyDefinition'))).toHaveLength(1);
    expect(container.querySelector('.cc-skill-install-bar').textContent).toContain('已添加 4 项能力');
    expect(container.querySelector('.cc-skill-selection')).toBeNull();
    await act(async () => container.querySelector('.cc-skill-install-progress [aria-expanded]').click());
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(container.querySelector('.cc-skill-install-progress')).toBeNull();
  });

  it('keeps a failed lookup retryable without resubmitting the other addition', async () => {
    const [first, second] = prepareCatalogue();
    api.searchSkillHubSkills.mockResolvedValue({ skills: [first, { ...second, contentHash: '' }] });
    api.getSkillHubSkill.mockRejectedValueOnce(new Error('版本读取失败')).mockResolvedValueOnce(second);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await openCatalogue();
    vi.useFakeTimers();
    await act(async () => container.querySelectorAll('.cc-skillhub-card-actions button.primary').forEach(button => button.click()));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(api.updateBotDefinitionSkills.mock.calls[0][2].map(item => item.skillId)).toEqual(['tools/review', first.id]);
    await act(async () => container.querySelector('.cc-skill-install-bar [aria-expanded]').click());
    expect(container.textContent).toContain('版本读取失败');
    await act(async () => container.querySelector('.cc-skill-install-bar li button').click());
    expect(api.updateBotDefinitionSkills.mock.calls[1][2].map(item => item.skillId)).toEqual(['tools/review', first.id, second.id]);
  });

  it('does not send a queued write after the session changes during lookup', async () => {
    const detail = deferred();
    api.searchSkillHubSkills.mockResolvedValue({ skills: [{ id: 'tools/lookup', name: 'lookup' }] });
    api.getSkillHubSkill.mockReturnValueOnce(detail.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await openCatalogue();
    await act(async () => addButton(container).click());
    isCurrentAuthSession.mockReturnValue(false);
    try {
      await act(async () => detail.resolve({ id: 'tools/lookup', latestVersion: '1', contentHash: 'a'.repeat(64) }));
      expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
      expect(container.querySelector('.cc-skill-install-bar')).toBeNull();
    } finally {
      isCurrentAuthSession.mockReturnValue(true);
    }
  });

  it('groups quick clicks across view unmount without writing a different Agent', async () => {
    prepareCatalogue();
    const queues = new Map();
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} installQueues={queues} />));
    await openCatalogue();
    vi.useFakeTimers();
    const buttons = [...container.querySelectorAll('.cc-skillhub-card-actions button.primary')];
    await act(async () => buttons[0].click());
    await act(async () => vi.advanceTimersByTimeAsync(150));
    await act(async () => buttons[1].click());
    await act(async () => root.render(null));
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledTimes(1);
    expect(api.updateBotDefinitionSkills.mock.calls[0].slice(0, 2)).toEqual(['42', 3]);
    expect(api.updateBotDefinitionSkills.mock.calls[0][2]).toHaveLength(3);
  });

  it('installs once when the device list resolves between the click and the version hash', async () => {
    const detail = deferred();
    const devices = deferred();
    api.getDevices.mockReturnValueOnce(devices.promise);
    api.searchSkillHubSkills.mockResolvedValueOnce({
      skills: [{ id: 'tools/detail-required', name: 'Detail required' }, { id: 'tools/other', name: 'Other' }],
    });
    api.getSkillHubSkill.mockReturnValueOnce(detail.promise);
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    await openCatalogue();
    const add = [...container.querySelectorAll('.cc-skillhub-card-actions button.primary')];
    expect(add).toHaveLength(2);
    await act(async () => add[0].click());
    expect(add[0].disabled).toBe(true);
    expect(add[1].disabled).toBe(false);
    const id = api.getSkillHubSkill.mock.calls.at(-1)[0];
    await act(async () => devices.resolve({ devices: [{
      deviceId: 'desktop', runtimeRole: 'desktop', active: true, routeConnected: true, routable: true,
      capabilities: ['skillhub.localWorkspace.get', 'skillhub.localWorkspace.pagination.v1', 'skillhub.localSkill.share',
        'skillhub.localSkill.finalize', 'skillhub.localSkill.delete', 'skillhub.localBot.switch'],
    }] }));
    await act(async () => detail.resolve({
      skill: { id, latestVersion: '1.0.0' },
      versions: [{ id, version: '1.0.0', contentHash: 'e'.repeat(64) }],
    }));
    expect(api.getBotDefinitionSkills).toHaveBeenCalledTimes(1);
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledTimes(1);
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3,
      expect.arrayContaining([expect.objectContaining({ skillId: id })]));
  });

  it('distinguishes a roster outage from having no assistants and retries that roster', async () => {
    api.getMyBots.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }));
    await act(async () => root.render(<SkillHubView user={{ uid: 7 }} />));
    expect(container.textContent).toContain('暂时无法读取助手列表');
    expect(container.textContent).not.toMatch(/暂无可用助手|请先选择 Agent/);
    await act(async () => container.querySelector('.cc-recovery-button').click());
    expect(container.textContent).not.toContain('暂时无法读取助手列表');
    expect(api.getMyBots).toHaveBeenCalledTimes(2);
  });

  it('ignores late Skill details after switching bots', async () => {
    const detail = deferred();
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => Promise.resolve(
      String(uid) === '42'
        ? { revision: 3, skills: [{ source: 'skillhub', skillId: 'bot-a/current', version: '1', contentHash: 'a'.repeat(64) }] }
        : { revision: 8, skills: [{ source: 'skillhub', skillId: 'bot-b/current', version: '1', contentHash: 'c'.repeat(64) }] },
    ));
    api.searchSkillHubSkills.mockResolvedValueOnce({
      skills: [{ id: 'tools/detail-required', name: 'Detail required' }],
    });
    api.getSkillHubSkill.mockReturnValueOnce(detail.promise);

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    const installButton = addButton(container);
    await act(async () => {
      Simulate.click(installButton);
      await Promise.resolve();
    });

    await openAdded();
    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      detail.resolve({
        skill: { id: 'tools/detail-required', latestVersion: '1.0.0' },
        versions: [{ id: 'tools/detail-required', version: '1.0.0', contentHash: 'e'.repeat(64) }],
      });
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    await openAdded();
    expect(container.textContent).toContain('bot-b/current');
  });

  it('does not show the previous Bot definition when the new Bot fails to load', async () => {
    api.getMyBots.mockResolvedValueOnce({
      bots: [
        { id: 42, display_name: 'Bot A', relation: 'owner' },
        { id: 44, display_name: 'Bot B', relation: 'owner' },
      ],
    });
    api.getBotDefinitionSkills.mockImplementation((uid) => (
      String(uid) === '42'
        ? Promise.resolve({ revision: 3, skills: [{ source: 'skillhub', skillId: 'bot-a/current', version: '1', contentHash: 'a'.repeat(64) }] })
        : Promise.reject(new Error('Bot B unavailable'))
    ));

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('bot-a/current');

    const picker = container.querySelector('.cc-skillhub-bot-picker select');
    await act(async () => {
      picker.value = '44';
      Simulate.change(picker);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Bot B unavailable');
    expect(container.textContent).not.toContain('bot-a/current');
  });

  it('prevents a refresh from racing with an in-flight save', async () => {
    const save = deferred();
    api.updateBotDefinitionSkills.mockReturnValueOnce(save.promise);

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    const installButton = addButton(container);
    await act(async () => {
      Simulate.click(installButton);
      await Promise.resolve();
    });

    await openAdded();
    const refreshButton = container.querySelector('button[aria-label="刷新当前 Agent 的能力"]');
    expect(refreshButton.disabled).toBe(true);
    await act(async () => {
      Simulate.click(refreshButton);
      await Promise.resolve();
    });
    expect(api.getBotDefinitionSkills).toHaveBeenCalledTimes(1);

    await act(async () => {
      save.resolve({
        revision: 4,
        skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'b'.repeat(64) }],
      });
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Summarize');
  });

  it('keeps the latest catalogue search result', async () => {
    const firstSearch = deferred();
    const secondSearch = deferred();
    api.searchSkillHubSkills.mockImplementation((searchQuery) => {
      if (searchQuery === 'first') return firstSearch.promise;
      if (searchQuery === 'second') return secondSearch.promise;
      return Promise.resolve({ skills: [] });
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();
    await act(async () => container.querySelector('.cc-skillhub-search-toggle').click());
    const form = container.querySelector('.cc-skillhub-search');
    const input = form.querySelector('input');
    await act(async () => {
      input.value = 'first';
      Simulate.change(input);
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.submit(form);
      await Promise.resolve();
    });
    await act(async () => {
      input.value = 'second';
      Simulate.change(input);
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.submit(form);
      await Promise.resolve();
    });
    await act(async () => {
      secondSearch.resolve({ skills: [{ id: 'latest/result', name: 'Latest result second' }] });
      await Promise.resolve();
    });
    await act(async () => {
      firstSearch.resolve({ skills: [{ id: 'stale/result', name: 'Stale result first' }] });
      await Promise.resolve();
    });

    expect(container.textContent).toContain('Latest result');
    expect(container.textContent).not.toContain('Stale result');
    expect(api.searchSkillHubSkills).toHaveBeenCalledWith('first', { searchMode: 'name' });
    expect(api.searchSkillHubSkills).toHaveBeenCalledWith('second', { searchMode: 'name' });
    expect(form.querySelector('input').placeholder).toBe('搜索能力名称…');
  });

  it('offers an update for an installed capability whose catalogue entry is newer', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '1.0.0', contentHash: 'a'.repeat(64) }],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'tools/summarize',
        name: 'Summarize',
        description: 'Summarize text',
        author: { displayName: 'arrowhaken1', catsCoUid: '85' },
        latestVersion: '2.0.0',
        publishedAt: '2026-08-20T02:03:04Z',
        contentHash: 'b'.repeat(64),
      }],
    });
    api.updateBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 4,
      skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'b'.repeat(64) }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();

    const card = [...container.querySelectorAll('.cc-skillhub-card')]
      .find((candidate) => candidate.textContent.includes('Summarize'));
    const button = card.querySelector('.cc-skillhub-card-actions button');
    expect(button.textContent).toContain('更新');
    expect(button.textContent).not.toContain('已添加');
    expect(button.className).toContain('update');
    expect(button.getAttribute('aria-label')).toBe('更新 Summarize 到 v2.0.0');
    expect(button.disabled).toBe(false);
    expect(button.title).toBe('更新到 v2.0.0');

    await act(async () => {
      Simulate.click(button);
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, [{
      source: 'skillhub',
      skillId: 'tools/summarize',
      version: '2.0.0',
      contentHash: 'b'.repeat(64),
    }]);
    expect(container.textContent).toContain('已把 Agent“Owner Bot”的 Summarize 更新到 v2.0.0。');
    expect(container.textContent).not.toContain('已为 Agent“Owner Bot”添加 Summarize');
  });

  it('keeps the installed button and flags only newer catalogue entries', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [
        { source: 'skillhub', skillId: 'tools/review', version: '1.0.0', contentHash: 'a'.repeat(64) },
        { source: 'skillhub', skillId: 'tools/summarize', version: '1.0.0', contentHash: 'b'.repeat(64) },
      ],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'tools/review',
        name: 'Review',
        description: 'Review text',
        latestVersion: '1.0.0',
        contentHash: 'a'.repeat(64),
      }, {
        id: 'tools/summarize',
        name: 'Summarize',
        description: 'Summarize text',
        latestVersion: '2.0.0',
        contentHash: 'c'.repeat(64),
      }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openCatalogue();

    const cardFor = (name) => [...container.querySelectorAll('.cc-skillhub-card')]
      .find((candidate) => candidate.textContent.includes(name));
    const currentButton = cardFor('Review').querySelector('.cc-skillhub-card-actions button');
    expect(currentButton.textContent).toContain('已添加');
    expect(currentButton.disabled).toBe(true);

    await openAdded();
    const items = [...container.querySelectorAll('.cc-skillhub-added-item')];
    const itemFor = (name) => items.find((candidate) => candidate.textContent.includes(name));
    const updateButton = itemFor('Summarize').querySelector('.cc-skillhub-update-action');
    expect(updateButton).not.toBeNull();
    expect(updateButton.textContent).toBe('更新');
    expect(updateButton.title).toBe('更新到 v2.0.0');
    const transition = itemFor('Summarize').querySelector('.cc-skillhub-card-version');
    expect(transition.title).toBe('当前版本 v1.0.0，可更新到 v2.0.0');
    expect(transition.querySelector('.cc-skillhub-update-version')?.textContent).toBe('v2.0.0');
    expect(itemFor('Review').querySelector('.cc-skillhub-card-version').textContent).toBe('v1.0.0');
    expect(itemFor('Review').querySelector('.cc-skillhub-availability.is-update')).toBeNull();

    await act(async () => {
      Simulate.click(updateButton);
      await Promise.resolve();
    });
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, [
      { source: 'skillhub', skillId: 'tools/review', version: '1.0.0', contentHash: 'a'.repeat(64) },
      { source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'c'.repeat(64) },
    ]);
  });

  it('resolves complete SkillHub metadata before applying a direct Agent update', async () => {
    const refreshUpdateSummary = vi.fn();
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '1.0.0', contentHash: 'a'.repeat(64) }],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'tools/summarize',
        name: 'Summarize',
        latestVersion: '2.0.0',
      }],
    });
    api.getSkillHubSkill.mockResolvedValue({
      skill: { id: 'tools/summarize', latestVersion: '2.0.0' },
      versions: [{ id: 'tools/summarize', version: '2.0.0', contentHash: 'c'.repeat(64) }],
    });
    api.updateBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 4,
      skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '2.0.0', contentHash: 'c'.repeat(64) }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} onRefreshSkillHubUpdateSummary={refreshUpdateSummary} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openAdded();

    const updateButton = container.querySelector('.cc-skillhub-update-action');
    expect(updateButton?.getAttribute('aria-label')).toBe('更新 Summarize 到 v2.0.0');
    await act(async () => {
      Simulate.click(updateButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getSkillHubSkill).toHaveBeenCalledWith('tools/summarize');
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, [{
      source: 'skillhub',
      skillId: 'tools/summarize',
      version: '2.0.0',
      contentHash: 'c'.repeat(64),
    }]);
    expect(refreshUpdateSummary).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.cc-skillhub-update-action')).toBeNull();
    expect(container.querySelector('.cc-skillhub-card-version').textContent).toBe('v2.0.0');
  });

  it('stops a direct update when the SkillHub detail belongs to another skill', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '1.0.0', contentHash: 'a'.repeat(64) }],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{ id: 'tools/summarize', name: 'Summarize', latestVersion: '2.0.0' }],
    });
    api.getSkillHubSkill.mockResolvedValue({
      skill: { id: 'tools/other', latestVersion: '2.0.0' },
      versions: [{ id: 'tools/other', version: '2.0.0', contentHash: 'c'.repeat(64) }],
    });

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openAdded();
    await act(async () => {
      Simulate.click(container.querySelector('.cc-skillhub-update-action'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(container.textContent).toContain('其他或非公开 Skill');
  });

  it('sends only one direct update when the button is clicked repeatedly', async () => {
    const detail = deferred();
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{ source: 'skillhub', skillId: 'tools/summarize', version: '1.0.0', contentHash: 'a'.repeat(64) }],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{ id: 'tools/summarize', name: 'Summarize', latestVersion: '2.0.0' }],
    });
    api.getSkillHubSkill.mockReturnValue(detail.promise);

    await act(async () => {
      root.render(<SkillHubView user={{ uid: 7 }} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    await openAdded();
    const updateButton = container.querySelector('.cc-skillhub-update-action');
    await act(async () => {
      Simulate.click(updateButton);
      Simulate.click(updateButton);
      await Promise.resolve();
    });
    expect(api.getSkillHubSkill).toHaveBeenCalledTimes(1);
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();
    expect(updateButton.textContent).toBe('更新中…');
    expect(updateButton.disabled).toBe(true);

    await act(async () => {
      detail.resolve({
        skill: { id: 'tools/summarize', latestVersion: '2.0.0' },
        versions: [{ id: 'tools/summarize', version: '2.0.0', contentHash: 'c'.repeat(64) }],
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledTimes(1);
  });

  it('confirms before adding a catalogue capability whose name is already taken', async () => {
    api.getBotDefinitionSkills.mockResolvedValue({
      botId: '42',
      revision: 3,
      skills: [{
        source: 'skillhub',
        skillId: 'priv_local1',
        version: 'v_private',
        contentHash: 'c'.repeat(64),
      }],
    });
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'atridaisuki/cloud-html-artifact',
        name: 'cloud-html-artifact',
        description: 'Render artifacts',
        author: { displayName: 'atridaisuki', catsCoUid: '85' },
        latestVersion: '1.0.2',
        publishedAt: '2026-09-15T02:03:04Z',
        contentHash: 'b'.repeat(64),
      }],
    });
    api.getDevices.mockResolvedValue({
      devices: [{
        deviceId: 'alice-device',
        runtimeRole: 'desktop',
        active: true,
        routeConnected: true,
        routable: true,
        capabilities: [
          'skillhub.localWorkspace.get',
          'skillhub.localWorkspace.pagination.v1',
          'skillhub.localSkill.share',
          'skillhub.localSkill.finalize',
          'skillhub.localBot.switch',
        ],
      }],
    });
    requestSkillHubDeviceTool.mockResolvedValue({
      schema: 'xiaoba.skillhub.local_workspace.v1',
      bot_uid: '42',
      active_bot_uid: '42',
      skills_path: 'C:\\xiaoba\\skills',
      skills: [{
        local_skill_id: 'priv_local1',
        name: 'cloud-html-artifact',
        description: 'Bot-private copy',
        source: 'user',
        can_share: true,
        skill_hub: {
          reference: {
            source: 'skillhub',
            skillId: 'priv_local1',
            version: 'v_private',
            contentHash: 'c'.repeat(64),
          },
        },
      }],
    });

    await act(async () => {
      root.render(<FeedbackProvider><SkillHubView user={{ uid: 7 }} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await openCatalogue();

    const catalogueCard = () => [...container.querySelectorAll('.cc-skillhub-card')]
      .find((candidate) => candidate.textContent.includes('v1.0.2'));
    const addButton = () => catalogueCard().querySelector('.cc-skillhub-card-actions button');
    expect(catalogueCard()).toBeTruthy();
    expect(addButton().textContent).toContain('添加');
    expect(addButton().className).toContain('primary');
    expect(addButton().className).not.toContain('update');

    await act(async () => {
      Simulate.click(addButton());
      await Promise.resolve();
    });

    const confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation?.textContent).toContain('已存在同名能力“cloud-html-artifact”');
    expect(confirmation?.textContent).toContain('私有能力');
    expect(confirmation?.textContent).toContain('如果只是想升级到 v1.0.2');
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click(confirmation.querySelector('.cc-confirm-cancel'));
      await Promise.resolve();
    });
    expect(api.updateBotDefinitionSkills).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click(addButton());
      await Promise.resolve();
    });
    const confirmedDialog = document.body.querySelector('[role="alertdialog"]');
    await act(async () => {
      Simulate.click([...confirmedDialog.querySelectorAll('button')]
        .find((button) => button.textContent === '仍然添加'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith('42', 3, expect.arrayContaining([
      expect.objectContaining({
        skillId: 'atridaisuki/cloud-html-artifact',
        version: '1.0.2',
        contentHash: 'b'.repeat(64),
      }),
      expect.objectContaining({ skillId: 'priv_local1' }),
    ]));
  });
});
