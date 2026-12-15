import { afterEach, describe, expect, test } from 'vitest';
import { createComposerQueueStore } from '../widgets/composer-queue';
import {
  COMPOSER_DRAFT_STORAGE_PREFIX,
  clearPersistedComposerDrafts,
  createComposerDraftStore,
  invalidateComposerDraftRevision,
  isComposerDraftRevisionCurrent,
  readComposerPhoneUploadSession,
  readComposerTaskContextDraft,
  readComposerReplyDraft,
  writeComposerReplyDraft,
  readComposerDraftMutationRevision,
  readComposerDraftRevision,
  subscribeComposerDraftStore,
  writeComposerPhoneUploadSession,
  writeComposerTaskContextDraft,
  writeComposerInputDraft,
} from './composer-draft-storage';

describe('composer draft storage', () => {
  test('independent tabs only write their own topics, including deletes', () => {
    const one = createComposerDraftStore(74);
    const two = createComposerDraftStore(74);
    one.setInputDraft('a', '甲');
    one.persist();
    two.setInputDraft('b', '乙');
    two.persist();
    sessionStorage.clear();
    const read = createComposerDraftStore(74);
    expect(read.getInputDraft('a')).toBe('甲');
    expect(read.getInputDraft('b')).toBe('乙');
    one.setInputDraft('a', '');
    one.persist();
    two.setInputDraft('b', '新乙');
    two.persist();
    sessionStorage.clear();
    expect(createComposerDraftStore(74).getInputDraft('a')).toBe('');
    expect(createComposerDraftStore(74).getInputDraft('b')).toBe('新乙');
    expect(createComposerDraftStore(75).getInputDraft('b')).toBe('');
  });

  test('restores both conflicting edits in their original windows without mixing files', () => {
    const key = COMPOSER_DRAFT_STORAGE_PREFIX + '31';
    const one = createComposerDraftStore(31);
    const two = createComposerDraftStore(31);
    one.setInputDraft('a', '第一版');
    one.setAttachmentDraft('a', [{ name: 'first.txt' }]);
    one.persist();
    const firstTab = sessionStorage.getItem(key);
    two.setInputDraft('a', '第二版');
    two.persist();
    expect(createComposerDraftStore(31).getInputDraft('a')).toBe('第二版');
    sessionStorage.setItem(key, firstTab);
    expect(createComposerDraftStore(31).getInputDraft('a')).toBe('第一版');
    expect(createComposerDraftStore(31).getAttachmentDraft('a')).toEqual([{ name: 'first.txt' }]);
    clearPersistedComposerDrafts();
    expect(createComposerDraftStore(31).getInputDraft('a')).toBe('');
  });

  test.each(['topic-a', 'new-task'])('clearing an old %s draft keeps a newer draft from a closed tab', key => {
    const first = createComposerDraftStore(32);
    first.setInputDraft(key, '第一版');
    first.persist();
    sessionStorage.clear();
    const second = createComposerDraftStore(32);
    second.setInputDraft(key, '未发出的第二版');
    second.setAttachmentDraft(key, [{ name: 'second.txt' }]);
    second.persist();
    sessionStorage.clear();

    first.setInputDraft(key, '');
    first.persist();
    expect(first.getInputDraft(key)).toBe('');
    const restored = createComposerDraftStore(32);
    expect(restored.getInputDraft(key)).toBe('未发出的第二版');
    expect(restored.getAttachmentDraft(key)).toEqual([{ name: 'second.txt' }]);

    clearPersistedComposerDrafts();
    const signedInAgain = createComposerDraftStore(32);
    expect(signedInAgain.getInputDraft(key)).toBe('');
    expect(signedInAgain.getAttachmentDraft(key)).toEqual([]);
  });

  test.each(['topic-a', 'new-task'])('can save identical text to %s again after deleting it', key => {
    const store = createComposerDraftStore(33);
    store.setInputDraft(key, '重复内容');
    store.persist();
    store.setInputDraft(key, '');
    store.persist();
    expect(createComposerDraftStore(33).getInputDraft(key)).toBe('');
    store.setInputDraft(key, '重复内容');
    store.persist();
    sessionStorage.clear();
    expect(createComposerDraftStore(33).getInputDraft(key)).toBe('重复内容');
  });

  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  test('clears every account draft when the auth session ends', () => {
    sessionStorage.setItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}1`, '{"inputDrafts":[]}');
    sessionStorage.setItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}2`, '{"inputDrafts":[]}');
    localStorage.setItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}1`, '{"inputDrafts":[]}');
    sessionStorage.setItem('unrelated-session-state', 'keep');

    expect(clearPersistedComposerDrafts()).toBe(2);
    expect(sessionStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}1`)).toBeNull();
    expect(sessionStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}2`)).toBeNull();
    expect(localStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}1`)).toBeNull();
    expect(sessionStorage.getItem('unrelated-session-state')).toBe('keep');
  });

  test('logout clears pending messages and recovery data for inactive accounts in this tab', () => {
    const topic = 'grp_91';
    const first = createComposerQueueStore(1);
    const item = { id: 'one', clientId: 'one', text: '待发送', status: 'queued' };
    first.update(topic, () => ({ items: [item], waitFor: { task: { topic_id: topic } } }));
    first.updateRecovery(topic, { failedFiles: [{ name: 'brief.pdf' }] });
    first.retainFailure({ topic, clientId: 'two', fingerprint: 'two', input: '失败', mentions: [], attachments: [] });

    const current = createComposerQueueStore(2);
    expect(current.read(topic).items).toEqual([]);
    const restored = createComposerQueueStore(1);
    expect(restored.read(topic).items).toEqual([item]);
    expect(restored.readRecovery(topic).failedFiles).toHaveLength(1);
    expect(restored.failures()).toHaveLength(1);
    localStorage.setItem('cc.composerQueue.v1.1', 'shared');
    current.clear();
    clearPersistedComposerDrafts();

    const signedInAgain = createComposerQueueStore(1);
    expect(signedInAgain.read(topic).items).toEqual([]);
    expect(signedInAgain.readRecovery(topic).failedFiles).toEqual([]);
    expect(signedInAgain.failures()).toEqual([]);
    expect(localStorage.getItem('cc.composerQueue.v1.1')).toBe('shared');
  });

  test('restores a quote only for its owner and topic, and removes it after cancellation', () => {
    const reply = { id: 4, anchorId: 12, author: '助手', excerpt: '结论', source: { start: 2, end: 4 } };
    const store = createComposerDraftStore('11');
    writeComposerReplyDraft(store, 'topic-a', reply);
    store.persist();
    const restored = createComposerDraftStore('11');
    expect(readComposerReplyDraft(restored, 'topic-a')).toEqual(reply);
    expect(readComposerReplyDraft(restored, 'topic-b')).toBeNull();
    expect(readComposerReplyDraft(createComposerDraftStore('12'), 'topic-a')).toBeNull();
    writeComposerReplyDraft(restored, 'topic-a', null);
    restored.persist();
    expect(readComposerReplyDraft(createComposerDraftStore('11'), 'topic-a')).toBeNull();
  });

  test('round-trips text, mentions, and attachments through the public store API', () => {
    const store = createComposerDraftStore(' 42 ');
    store.setInputDraft('new-task', '未发送的任务');
    store.setStructuredMentionDraft('p2p_1_2', [{ target: 'usr7' }]);
    store.setAttachmentDraft('new-task', [{ name: 'brief.pdf', type: 'file' }]);
    store.persist();

    const restored = createComposerDraftStore('42');
    expect(restored.getInputDraft('new-task')).toBe('未发送的任务');
    expect(restored.getStructuredMentionDraft('p2p_1_2')).toEqual([{ target: 'usr7' }]);
    expect(restored.getAttachmentDraft('new-task')).toEqual([{ name: 'brief.pdf', type: 'file' }]);
  });

  test('hydrates a fresh SkillHub context from the mirrored draft', () => {
    const store = createComposerDraftStore('skillhub-handoff');
    writeComposerInputDraft(store, 'new-task', '跨 SkillHub 的草稿');
    store.setAttachmentDraft('new-task', [{ name: 'brief.pdf', type: 'file' }]);
    store.persist();

    sessionStorage.clear();
    const restored = createComposerDraftStore('skillhub-handoff');
    expect(restored.getInputDraft('new-task')).toBe('跨 SkillHub 的草稿');
    expect(restored.getAttachmentDraft('new-task')).toEqual([
      { name: 'brief.pdf', type: 'file' },
    ]);
  });

  test('invalidates async callbacks per draft key without persisting the revision', () => {
    const store = createComposerDraftStore('42');
    const initialRevision = readComposerDraftRevision(store, 'new-task');

    expect(initialRevision).toBe(0);
    expect(isComposerDraftRevisionCurrent(store, 'new-task', initialRevision)).toBe(true);

    const nextRevision = invalidateComposerDraftRevision(store, 'new-task');

    expect(nextRevision).toBe(1);
    expect(isComposerDraftRevisionCurrent(store, 'new-task', initialRevision)).toBe(false);
    expect(isComposerDraftRevisionCurrent(store, 'new-task', nextRevision)).toBe(true);
    expect(sessionStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}42`)).toBeNull();
  });

  test('tracks writes separately from callback invalidation', () => {
    const store = createComposerDraftStore('42');
    const initialMutation = readComposerDraftMutationRevision(store, 'new-task');

    // Public write helpers are the mutation boundary used by both composers.
    // The callback revision remains unchanged until an async operation is
    // explicitly invalidated.
    writeComposerInputDraft(store, 'new-task', 'written through helper');
    expect(readComposerDraftMutationRevision(store, 'new-task')).toBe(initialMutation + 1);
    writeComposerInputDraft(store, 'new-task', 'written again');
    expect(readComposerDraftMutationRevision(store, 'new-task')).toBe(initialMutation + 2);
    expect(readComposerDraftRevision(store, 'new-task')).toBe(0);
  });

  test('round-trips an in-progress phone upload session with the draft', () => {
    const store = createComposerDraftStore('42');
    const session = {
      session_id: 'mobile-session-1',
      upload_url: '/upload/mobile-session-1',
      topic: 'new-task',
    };

    writeComposerPhoneUploadSession(store, 'new-task', session);
    store.persist();

    const restored = createComposerDraftStore('42');
    expect(readComposerPhoneUploadSession(restored, 'new-task')).toEqual(session);
  });

  test('round-trips the selected Agent context with the draft', () => {
    const store = createComposerDraftStore('task-context');
    writeComposerTaskContextDraft(store, 'new-task', {
      agent: { uid: 22, display_name: '运营助手' },
      projectId: 12,
      projectName: 'Website',
    });
    store.persist();

    const restored = createComposerDraftStore('task-context');
    expect(readComposerTaskContextDraft(restored, 'new-task')).toEqual({
      agent: { uid: 22, display_name: '运营助手' },
      projectId: 12,
      projectName: 'Website',
    });
  });

  test('notifies subscribers when a draft is changed through the public helpers', () => {
    const store = createComposerDraftStore('42');
    const changes = [];
    const unsubscribe = subscribeComposerDraftStore(store, (change) => changes.push(change));

    writeComposerInputDraft(store, 'new-task', 'draft');
    writeComposerPhoneUploadSession(store, 'new-task', { session_id: 'mobile-session-1' });
    unsubscribe();
    writeComposerInputDraft(store, 'new-task', 'draft after unsubscribe');

    expect(changes).toEqual([
      expect.objectContaining({ key: 'new-task' }),
      expect.objectContaining({ key: 'new-task' }),
    ]);
  });

  test('forwards late writes from a deactivated store to its remounted replacement', () => {
    const staleStore = createComposerDraftStore('42');
    writeComposerInputDraft(staleStore, 'p2p_1_2', 'draft before remount');
    staleStore.persist();
    staleStore.deactivate();

    const activeStore = createComposerDraftStore('42');
    writeComposerInputDraft(staleStore, 'p2p_1_2', 'late callback draft');
    writeComposerPhoneUploadSession(staleStore, 'p2p_1_2', { session_id: 'mobile-session-2' });
    staleStore.persist();

    expect(activeStore.getInputDraft('p2p_1_2')).toBe('late callback draft');
    expect(readComposerPhoneUploadSession(activeStore, 'p2p_1_2')).toEqual({
      session_id: 'mobile-session-2',
    });
    expect(JSON.parse(sessionStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}42`)))
      .toMatchObject({
        inputDrafts: [['p2p_1_2', 'late callback draft']],
        phoneUploadSessions: [['p2p_1_2', { session_id: 'mobile-session-2' }]],
      });
  });

  test('does not forward callbacks after the store is cleared for logout', () => {
    const staleStore = createComposerDraftStore('42');
    staleStore.persist();
    staleStore.deactivate();
    const activeStore = createComposerDraftStore('42');
    staleStore.clearPersisted();

    writeComposerInputDraft(staleStore, 'p2p_1_2', 'must not resurrect');
    staleStore.persist();

    expect(activeStore.getInputDraft('p2p_1_2')).toBe('');
    expect(sessionStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}42`)).toBeNull();
  });

  test('keeps a callback chain pointed at the latest remounted store', () => {
    const firstStore = createComposerDraftStore('42');
    firstStore.deactivate();
    const secondStore = createComposerDraftStore('42');
    secondStore.deactivate();
    const latestStore = createComposerDraftStore('42');

    writeComposerInputDraft(firstStore, 'p2p_1_2', 'latest store draft');
    expect(latestStore.getInputDraft('p2p_1_2')).toBe('latest store draft');
    expect(readComposerDraftMutationRevision(latestStore, 'p2p_1_2')).toBe(1);
    expect(readComposerDraftMutationRevision(firstStore, 'p2p_1_2')).toBe(1);
  });

  test('closes stores without snapshots so logout cannot resurrect a late draft', () => {
    const staleStore = createComposerDraftStore('42');
    staleStore.deactivate();

    expect(clearPersistedComposerDrafts()).toBe(0);
    writeComposerInputDraft(staleStore, 'p2p_1_2', 'must stay cleared');
    staleStore.persist();

    expect(sessionStorage.getItem(`${COMPOSER_DRAFT_STORAGE_PREFIX}42`)).toBeNull();
  });
});
