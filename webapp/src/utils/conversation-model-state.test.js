import {
  applyScopedModelUpdate,
  conversationModelFallback,
  conversationModelSwitchingAvailable,
  isConversationOverrideActive,
  resolveScopedModelState,
} from './conversation-model-state';

const ready = (model) => ({
  isBot: true,
  state: 'ready',
  summary: { source: 'relay', model, remaining_percent: 80 },
});

describe('conversation model state isolation', () => {
  test('hides a group immediately while its members are loading', () => {
    expect(resolveScopedModelState({ topicId: 'grp_1', isGroup: true }, null)).toEqual({
      isBot: false,
      state: 'hidden',
      summary: null,
    });
  });

  test('does not carry a single-Agent model into another group', () => {
    const first = { topicId: 'grp_1', modelState: ready('gpt-5.6-terra') };
    expect(resolveScopedModelState({ topicId: 'grp_2', isGroup: true }, first)?.state).toBe('hidden');
  });

  test('hides a direct conversation until its participant type is resolved', () => {
    const first = { topicId: 'grp_1', modelState: ready('gpt-5.6-terra') };
    expect(resolveScopedModelState({ topicId: 'p2p_1_2', isGroup: false }, first)?.state).toBe('hidden');
  });

  test('accepts only updates for the currently active topic', () => {
    const current = { topicId: 'grp_2', modelState: ready('MiniMax-M3') };
    expect(applyScopedModelUpdate(current, {
      activeTopicId: 'grp_2',
      topicId: 'grp_1',
      modelState: ready('gpt-5.6-terra'),
    })).toBe(current);
    expect(applyScopedModelUpdate(current, {
      activeTopicId: 'grp_2',
      topicId: 'grp_2',
      modelState: { isBot: false, state: 'hidden', summary: null },
    })).toEqual({
      topicId: 'grp_2',
      modelState: { isBot: false, state: 'hidden', summary: null },
    });
  });

  test('keeps a rapid single-multi-single sequence scoped to the last task', () => {
    let scoped = applyScopedModelUpdate(null, {
      activeTopicId: 'grp_1',
      topicId: 'grp_1',
      modelState: ready('gpt-5.6-terra'),
    });
    expect(resolveScopedModelState({ topicId: 'grp_1', isGroup: true }, scoped).summary.model)
      .toBe('gpt-5.6-terra');

    expect(resolveScopedModelState({ topicId: 'grp_2', isGroup: true }, scoped).state).toBe('hidden');
    scoped = applyScopedModelUpdate(scoped, {
      activeTopicId: 'grp_2',
      topicId: 'grp_1',
      modelState: ready('stale-model'),
    });
    expect(resolveScopedModelState({ topicId: 'grp_2', isGroup: true }, scoped).state).toBe('hidden');

    scoped = applyScopedModelUpdate(scoped, {
      activeTopicId: 'grp_3',
      topicId: 'grp_3',
      modelState: ready('MiniMax-M3'),
    });
    expect(resolveScopedModelState({ topicId: 'grp_3', isGroup: true }, scoped).summary.model)
      .toBe('MiniMax-M3');
  });
});

describe('conversation model switching capability', () => {
  const supported = {
    topic_id: 'p2p_7_43',
    session_model_switching_enabled: true,
    runtime_conversation_model_supported: true,
    runtime_version: '1.8.5',
    runtime_conversation_model_min_version: '1.8.5',
  };

  test('requires both session switching support and a XiaoBa 1.8.5+ runtime', () => {
    expect(conversationModelSwitchingAvailable(supported)).toBe(true);
    expect(conversationModelSwitchingAvailable({
      ...supported,
      session_model_switching_enabled: false,
    })).toBe(false);
    expect(conversationModelSwitchingAvailable({
      ...supported,
      runtime_conversation_model_supported: false,
    })).toBe(false);
    expect(conversationModelSwitchingAvailable({ ...supported, runtime_conversation_model_supported: undefined })).toBe(false);
  });

  test('explains why a conversation falls back to the bot-level selector', () => {
    expect(conversationModelFallback(supported)).toBeNull();
    expect(conversationModelFallback({
      ...supported,
      session_model_switching_enabled: false,
    })).toEqual({ kind: 'plan' });
    expect(conversationModelFallback({
      ...supported,
      runtime_conversation_model_supported: false,
      runtime_version: '1.8.4',
    })).toEqual({
      kind: 'runtime',
      runtimeVersion: '1.8.4',
      minVersion: '1.8.5',
    });
    expect(conversationModelFallback({ session_model_switching_enabled: true })).toEqual({
      kind: 'runtime',
      runtimeVersion: '',
      minVersion: '1.8.5',
    });
  });

  test('recognizes only an explicit conversation override', () => {
    expect(isConversationOverrideActive({ source: 'bot', desired: { model_id: 'deepseek-flash' } })).toBe(false);
    expect(isConversationOverrideActive({ source: 'conversation' })).toBe(true);
    expect(isConversationOverrideActive({ conversation_override: true })).toBe(true);
  });
});
