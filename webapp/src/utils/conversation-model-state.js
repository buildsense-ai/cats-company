const HIDDEN_MODEL_STATE = Object.freeze({
  isBot: false,
  state: 'hidden',
  summary: null,
});

export function applyScopedModelUpdate(current, { activeTopicId, topicId, modelState }) {
  if (!topicId || topicId !== activeTopicId) return current;
  return { topicId, modelState };
}

export function resolveScopedModelState(activeTopic, scopedModelState) {
  const topicId = activeTopic?.topicId || '';
  if (!topicId) return null;
  if (scopedModelState?.topicId === topicId) {
    return scopedModelState.modelState;
  }
  return HIDDEN_MODEL_STATE;
}

export function conversationModelSwitchingAvailable(config) {
  return Boolean(
    config
    && config.session_model_switching_enabled === true
    && config.runtime_conversation_model_supported === true,
  );
}

export function conversationModelFallback(config) {
  if (!config || typeof config !== 'object') return null;
  if (config.session_model_switching_enabled !== true) return { kind: 'plan' };
  if (config.runtime_conversation_model_supported !== true) {
    return {
      kind: 'runtime',
      runtimeVersion: config.runtime_version || '',
      minVersion: config.runtime_conversation_model_min_version || '1.8.5',
    };
  }
  return null;
}

export function isConversationOverrideActive(config) {
  return Boolean(
    config
    && (config.conversation_override === true || config.source === 'conversation'),
  );
}
