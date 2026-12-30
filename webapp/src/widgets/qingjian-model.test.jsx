import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import BotModelSelector, { describeModelConfigRequestError } from './bot-model-selector';
import { api } from '../api';

vi.mock('../api', () => ({ api: {
  getBotModelConfig: vi.fn(),
  updateBotModelConfig: vi.fn(),
  getConversationModelConfig: vi.fn(),
  updateConversationModelConfig: vi.fn(),
} }));
const config = {
  uid: 43, runtime_supported: true, status: 'applied', management_enabled: true,
  desired: { kind: 'local', model_id: 'local' },
  models: [
    { id: 'new', label: 'New', reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium', vision: true },
    { id: 'basic', label: 'Basic' },
  ],
};
const conversationConfig = {
  uid: 43, topic_id: 'p2p_7_43', runtime_supported: true, status: 'applied', management_enabled: true,
  session_model_switching_enabled: true, runtime_conversation_model_supported: true,
  runtime_version: '1.8.5', runtime_conversation_model_min_version: '1.8.5',
  source: 'bot', conversation_override: false, conversation_revision: 0,
  desired: { kind: 'catalog', model_id: 'deepseek-flash', reasoning_effort: 'high', revision: 3 },
  applied: { kind: 'catalog', model_id: 'deepseek-flash', reasoning_effort: 'high', revision: 3 },
  models: [
    { id: 'deepseek-flash', label: 'DeepSeek Flash', billing_mode: 'credits', reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'high' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', billing_mode: 'credits', reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium' },
  ],
};
let root, host;
const render = async (activeAgent = { id: 43, relation: 'owner' }, onSkills) => {
  await act(async () => root.render(<BotModelSelector tide activeAgent={activeAgent}
    agentModelState={{state:'hidden'}} onSkills={onSkills}/>));
};
const renderConversation = async (props = {}) => {
  await act(async () => root.render(
    <BotModelSelector
      tide
      activeAgent={{ id: 43, relation: 'owner' }}
      topicId="p2p_7_43"
      agentModelState={{ state: 'hidden' }}
      {...props}
    />,
  ));
};
const click = async selector => act(async () => document.querySelector(selector).click());
const menu = '.q-model-panel';
const trigger = '.v3-model-status-button';

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.getBotModelConfig.mockReset().mockResolvedValue(config);
  api.updateBotModelConfig.mockReset().mockImplementation(async (uid, desired) => ({...config, uid, desired}));
  api.getConversationModelConfig.mockReset().mockResolvedValue(conversationConfig);
  api.updateConversationModelConfig.mockReset().mockResolvedValue(conversationConfig);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('a hidden summary still allows owner selection and changing effort without hover', async () => {
  await render();
  await click(trigger);
  expect(host.querySelector(menu)).toBeNull();
  await click('.q-model-options');
  expect(document.querySelector(menu).textContent).toContain('图片输入自动启用');
  expect(api.updateBotModelConfig).not.toHaveBeenCalled();
  await click('.v3-model-reasoning-item:nth-of-type(2)');
  expect(api.updateBotModelConfig).toHaveBeenCalledWith(43, {kind:'catalog', model_id:'new', reasoning_effort:'high'});
  expect(document.querySelector(menu)).toBeNull();
  await click(trigger);
  await click('.v3-model-menu-branch:nth-of-type(3) .v3-model-menu-item');
  expect(api.updateBotModelConfig).toHaveBeenLastCalledWith(43, {kind:'catalog', model_id:'basic', reasoning_effort:''});
});

test('a failed account configuration read can recover and the skills button stays available', async () => {
  api.getBotModelConfig.mockRejectedValue(new Error('offline'));
  const skills = vi.fn();
  await render({ uid:43, is_owner:true }, skills);
  await click(trigger);
  expect(document.querySelector(menu).textContent).toContain('重新读取');
  api.getBotModelConfig.mockResolvedValue(config);
  await click('.v3-model-menu-message button');
  expect(document.querySelector('.q-model-options')).toBeTruthy();
  await click('.q-model-head button');
  expect(skills).toHaveBeenCalledOnce();
});

test('switching assistants closes the previous menu and cannot write to a shared or unsupported bot', async () => {
  await render();
  await click(trigger);
  await render({uid:44, relation:'friend', isOwner:false});
  expect(document.querySelector(menu)).toBeNull();
  await click(trigger);
  expect(document.querySelector(menu).textContent).toContain('所有者');
  expect(document.querySelector('.q-model-options')).toBeNull();
  api.getBotModelConfig.mockResolvedValue({...config, runtime_supported:false, runtime_unavailable_reason:'请更新设备'});
  await render();
  await click(trigger);
  expect(document.querySelector(menu).textContent).toContain('请更新设备');
  expect(document.querySelector('.v3-model-menu-item')).toBeNull();
  expect(api.updateBotModelConfig).not.toHaveBeenCalled();
});

test('switches only the current conversation and keeps bot-level options in a separate section', async () => {
  const updated = {
    ...conversationConfig,
    source: 'conversation',
    conversation_override: true,
    conversation_revision: 1,
    desired: { kind: 'catalog', model_id: 'gpt-6.2-sol', reasoning_effort: 'medium', revision: 1 },
    applied: { kind: 'catalog', model_id: 'gpt-6.2-sol', reasoning_effort: 'medium', revision: 1 },
  };
  api.updateConversationModelConfig.mockResolvedValue(updated);
  await renderConversation();
  expect(api.getConversationModelConfig).toHaveBeenCalledWith(43, 'p2p_7_43');
  expect(api.getBotModelConfig).not.toHaveBeenCalled();

  await click(trigger);
  const menuText = document.querySelector(menu).textContent;
  expect(menuText).toContain('仅作用于当前会话');
  expect(menuText).toContain('跟随机器人默认模型');
  expect(menuText).toContain('员工默认 · 旧套餐与其他');
  expect(menuText).toContain('设备本地配置');
  expect(menuText).toContain('自定义模型');

  const gpt = [...document.querySelectorAll('.q-model-panel .v3-model-menu-item')]
    .find((item) => item.textContent.includes('GPT-6.2 Sol'));
  expect(gpt).toBeTruthy();
  await act(async () => gpt.click());
  expect(api.updateConversationModelConfig).toHaveBeenCalledWith(43, 'p2p_7_43', {
    kind: 'catalog',
    model_id: 'gpt-6.2-sol',
    reasoning_effort: 'medium',
  });
  expect(api.updateBotModelConfig).not.toHaveBeenCalled();
  expect(document.querySelector(menu)).toBeNull();
  expect(host.textContent).toContain('GPT-6.2 Sol');
  expect(host.textContent).toContain('本会话');
});

test('inherit resets the current conversation override through the conversation endpoint', async () => {
  api.getConversationModelConfig.mockResolvedValue({
    ...conversationConfig,
    source: 'conversation',
    conversation_override: true,
    conversation_revision: 1,
    desired: { kind: 'catalog', model_id: 'gpt-6.2-sol', reasoning_effort: 'medium', revision: 1 },
    applied: { kind: 'catalog', model_id: 'gpt-6.2-sol', reasoning_effort: 'medium', revision: 1 },
  });
  await renderConversation();
  await click(trigger);
  const inherit = [...document.querySelectorAll('.q-model-panel .v3-model-menu-item')]
    .find((item) => item.textContent.includes('跟随机器人默认模型'));
  expect(inherit).toBeTruthy();
  await act(async () => inherit.click());
  expect(api.updateConversationModelConfig).toHaveBeenCalledWith(43, 'p2p_7_43', { kind: 'inherit' });
  expect(api.updateBotModelConfig).not.toHaveBeenCalled();
  expect(document.querySelector(menu)).toBeNull();
});

test('an old XiaoBa runtime falls back to the bot default menu with an upgrade hint', async () => {
  api.getConversationModelConfig.mockResolvedValue({
    ...conversationConfig,
    runtime_conversation_model_supported: false,
    runtime_version: '1.8.4',
  });
  api.getBotModelConfig.mockResolvedValue(config);
  await renderConversation();
  expect(api.getConversationModelConfig).toHaveBeenCalledWith(43, 'p2p_7_43');
  expect(api.getBotModelConfig).toHaveBeenCalledWith(43, { includeUsage: true });

  await click(trigger);
  const menuText = document.querySelector(menu).textContent;
  expect(menuText).toContain('1.8.4');
  expect(menuText).toContain('暂不支持按会话切换');
  expect(menuText).toContain('设备本地配置');
  expect(menuText).not.toContain('仅作用于当前会话');

  const basic = [...document.querySelectorAll('.q-model-panel .v3-model-menu-item')]
    .find((item) => item.textContent.includes('Basic'));
  expect(basic).toBeTruthy();
  await act(async () => basic.click());
  expect(api.updateBotModelConfig).toHaveBeenCalledWith(43, {
    kind: 'catalog',
    model_id: 'basic',
    reasoning_effort: '',
  });
  expect(api.updateConversationModelConfig).not.toHaveBeenCalled();
});

const mixedConversationConfig = {
  ...conversationConfig,
  configured: true,
  bot_desired: { kind: 'catalog', model_id: 'deepseek-flash', reasoning_effort: 'max', revision: 99 },
  bot_models: [
    {
      id: 'minimax-m3', label: 'MiniMax M3', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'high',
    },
    {
      id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium',
    },
    {
      id: 'deepseek-flash', label: 'DeepSeek Flash', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'high',
    },
    {
      id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium',
    },
  ],
};

test('mixed legacy and credit account keeps legacy models visible and sets them as bot default', async () => {
  api.getConversationModelConfig.mockResolvedValue(mixedConversationConfig);
  await renderConversation();
  await click(trigger);
  const menuText = document.querySelector(menu).textContent;
  expect(menuText).toContain('员工默认 · 旧套餐与其他');
  expect(menuText).toContain('MiniMax M3');
  expect(menuText).toContain('剩余 75%');
  expect(menuText).toContain('GPT-6.1 Sol');
  expect(menuText).toContain('设备本地配置');
  expect(menuText).toContain('自定义模型');

  const legacy = [...document.querySelectorAll('.q-model-panel .v3-model-menu-item')]
    .find((item) => item.textContent.includes('MiniMax M3'));
  expect(legacy).toBeTruthy();
  await act(async () => legacy.click());
  expect(api.updateBotModelConfig).toHaveBeenCalledWith(43, {
    kind: 'catalog',
    model_id: 'minimax-m3',
    reasoning_effort: 'high',
  });
  expect(api.getConversationModelConfig).toHaveBeenCalledTimes(3);
  expect(api.updateConversationModelConfig).not.toHaveBeenCalled();
});

test('choosing a legacy model while a conversation override is active returns the conversation to inherit', async () => {
  const overridden = {
    ...mixedConversationConfig,
    source: 'conversation',
    conversation_override: true,
    conversation_revision: 1,
    desired: { kind: 'catalog', model_id: 'gpt-6.2-sol', reasoning_effort: 'medium', revision: 1 },
    applied: { kind: 'catalog', model_id: 'gpt-6.2-sol', reasoning_effort: 'medium', revision: 1 },
  };
  api.getConversationModelConfig.mockResolvedValue(overridden);
  api.updateConversationModelConfig.mockResolvedValue(mixedConversationConfig);
  await renderConversation();
  await click(trigger);
  const legacy = [...document.querySelectorAll('.q-model-panel .v3-model-menu-item')]
    .find((item) => item.textContent.includes('MiniMax M3'));
  expect(legacy).toBeTruthy();
  await act(async () => legacy.click());
  expect(api.updateBotModelConfig).toHaveBeenCalledWith(43, {
    kind: 'catalog',
    model_id: 'minimax-m3',
    reasoning_effort: 'high',
  });
  expect(api.updateConversationModelConfig).toHaveBeenCalledWith(43, 'p2p_7_43', { kind: 'inherit' });
});

const legacyConversationConfig = {
  ...conversationConfig,
  configured: true,
  bot_desired: { kind: 'catalog', model_id: 'minimax-m3', reasoning_effort: 'high', revision: 4 },
  models: [
    {
      id: 'deepseek-flash', label: 'DeepSeek Flash', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'high',
    },
    {
      id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium',
    },
  ],
  bot_models: [
    {
      id: 'minimax-m3', label: 'MiniMax M3', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'high',
    },
    {
      id: 'deepseek-flash', label: 'DeepSeek Flash', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'high',
    },
    {
      id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', billing_mode: 'legacy', available: true,
      quota: { quota_configured: true, remaining_percent: 75, status: 'normal' },
      reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium',
    },
  ],
};

test('legacy and mixed accounts switch Responses models per conversation without changing the bot default', async () => {
  const overridden = {
    ...legacyConversationConfig,
    source: 'conversation',
    conversation_override: true,
    conversation_revision: 1,
    desired: { kind: 'catalog', model_id: 'gpt-6.1-sol', reasoning_effort: 'medium', revision: 1 },
    applied: { kind: 'catalog', model_id: 'gpt-6.1-sol', reasoning_effort: 'medium', revision: 1 },
  };
  api.getConversationModelConfig.mockResolvedValue(legacyConversationConfig);
  api.updateConversationModelConfig.mockResolvedValue(overridden);
  await renderConversation();
  await click(trigger);
  const menuText = document.querySelector(menu).textContent;
  expect(menuText).toContain('仅作用于当前会话');
  expect(menuText).toContain('OpenAI Responses');
  expect(menuText).toContain('MiniMax M3');
  expect(menuText).toContain('GPT-6.1 Sol');

  const topGPT = [...document.querySelectorAll('.q-model-panel .v3-model-menu-item')]
    .filter((item) => item.textContent.includes('GPT-6.1 Sol'))[0];
  expect(topGPT).toBeTruthy();
  await act(async () => topGPT.click());
  expect(api.updateConversationModelConfig).toHaveBeenCalledWith(43, 'p2p_7_43', {
    kind: 'catalog',
    model_id: 'gpt-6.1-sol',
    reasoning_effort: 'medium',
  });
  expect(api.updateBotModelConfig).not.toHaveBeenCalled();
  expect(host.textContent).toContain('GPT-6.1 Sol');
  expect(host.textContent).toContain('本会话');
});

test('explains that non-Responses models stay at the employee default level', () => {
  expect(describeModelConfigRequestError({
    status: 400,
    data: { code: 'conversation_model_unsupported' },
  })).toContain('OpenAI Responses');
});
