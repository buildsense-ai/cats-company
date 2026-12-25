import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import BotModelSelector from './bot-model-selector';
import { api } from '../api';

vi.mock('../api', () => ({ api: { getBotModelConfig: vi.fn(), updateBotModelConfig: vi.fn() } }));
const config = {
  uid: 43, runtime_supported: true, status: 'applied', management_enabled: true,
  desired: { kind: 'local', model_id: 'local' },
  models: [
    { id: 'new', label: 'New', reasoning_efforts: ['medium', 'high'], default_reasoning_effort: 'medium', vision: true },
    { id: 'basic', label: 'Basic' },
  ],
};
let root, host;
const render = async (activeAgent = { id: 43, relation: 'owner' }, onSkills) => {
  await act(async () => root.render(<BotModelSelector tide activeAgent={activeAgent}
    agentModelState={{state:'hidden'}} onSkills={onSkills}/>));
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
