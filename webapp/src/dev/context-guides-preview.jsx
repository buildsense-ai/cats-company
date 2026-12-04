import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../views/workspace-styles';
import '../css/auth-critical.css';
import { api } from '../api';
import { FeedbackProvider } from '../components/feedback-system';
import MessagesView from '../views/messages-view';
import SkillHubView from '../views/skillhub-view';
import DesktopConnectModal from '../widgets/desktop-connect-modal';
import './context-guides-preview.css';

const user = { uid: 97002501, display_name: '体验用户' };
const topicId = 'grp_73001';
const page = location.pathname.split('/').filter(Boolean).at(-1);
const query = new URLSearchParams(location.search);
const previewTheme = query.get('theme') === 'light' ? 'light' : 'dark';

function installFixtures(agent, skills) {
  const device = { deviceId: 'demo-laptop', displayName: '工作电脑', ownerUserId: 'usr' + user.uid, routable: true, runtimeRole: 'desktop' };
  const devices = query.get('devices') === 'none' ? [] : [device];
  const members = [{ user_id: user.uid, display_name: user.display_name }, { user_id: 502, display_name: '小林' }, { user_id: agent.uid, display_name: agent.display_name, is_bot: true }];
  const definitions = new Map();
  const selections = new Map();
  const grants = new Map();
  api.getMyBots = async () => ({ bots: [agent, { ...agent, uid: 503, id: 503, user_id: 503, display_name: '写作助手' }] });
  api.getBotDefinitionSkills = async uid => definitions.get(uid) || { botId: uid, revision: 1, skills: [] };
  api.updateBotDefinitionSkills = async (uid, revision, nextSkills) => {
    const result = { botId: uid, revision: revision + 1, skills: nextSkills };
    definitions.set(uid, result);
    return result;
  };
  api.searchSkillHubSkills = async () => ({ skills });
  api.getDevices = async () => ({ devices });
  api.getGroupInfo = async () => ({ group: {id: 73001, name: '周末安排'}, members });
  api.getConversationDevice = async (topic, agentId) => ({
    status: 'selected', agent_name: agent.display_name, devices, revision: 1,
    ...selections.get(topic + '/' + agentId),
  });
  api.confirmConversationDevice = async (topic, agentId, selected, revision) => {
    selections.set(topic + '/' + agentId, { selected_device_id: selected, revision: revision + 1 });
    return api.getConversationDevice(topic, agentId);
  };
  api.getGroupDeviceShares = async () => ({
    actor_uid: user.uid, members, devices: [], shares: [...grants.values()],
    share_operations: { [device.deviceId]: ['read_file'] },
  });
  api.setGroupDeviceShare = async change => {
    grants.set(change.grantee_uid, { ...change, owner_uid: user.uid, revision: change.expected_revision + 1, status: change.action === 'share' ? 'active' : 'revoked' });
    return {};
  };
}

function DragPreview() {
  const [width, setWidth] = useState(window.innerWidth);
  const workspace = useRef(null);
  const [request, setRequest] = useState(() => ({
    requestId: 1, agentUid: 501, topicId,
    file: { name: '教学分析报告.html', url: '/demo-artifacts/teaching-report.html', mime_type: 'text/html', type: 'file' },
  }));
  const consumeRequest = useCallback(() => setRequest(null), []);
  const miniature = width < 1025 && !query.has('desktop');
  useEffect(() => {
    const root = workspace.current;
    if (miniature || !root) return;
    // Start this example at the moment the normal expand action completes.
    const observer = new MutationObserver(expand);
    function expand() {
      const trigger = root.querySelector('button[aria-label="全屏查看应用"]');
      if (trigger) { observer.disconnect(); trigger.click(); }
    }
    observer.observe(root, { childList: true, subtree: true });
    expand();
    return () => observer.disconnect();
  }, [miniature]);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  if (miniature) {
    const scale = width / 1060;
    return <div className="cc-guide-desktop-frame"><iframe title="桌面应用拖动体验" src={`/guide-preview/drag?desktop=1&theme=${previewTheme}`}
      style={{ width: 1060, height: (window.innerHeight / scale), transform: `scale(${scale})` }} /></div>;
  }
  return <div className="cc-guide-app-workspace" ref={workspace}><MessagesView user={user} topic={topicId} topicName="教学分析报告" isGroup groupId={73001}
    cloudArtifactsRequest={request} onCloudArtifactsRequestConsumed={consumeRequest} /></div>;
}

function SkillsPreview() {
  const [picker, setPicker] = useState(null);
  return <><header className="cc-guide-heading"><h1>能力库</h1><div ref={setPicker} /></header>
    <SkillHubView user={user} embedded agentPickerContainer={picker} /></>;
}

function DevicesPreview({ agent }) {
  const [mode, setMode] = useState(query.has('group') ? 'group-devices' : 'computers');
  return <section className="cc-guide-device-home"><h1>设备</h1>
    <div><button className="oc-btn oc-btn-default" onClick={() => setMode('computers')}>任务设备</button>
      <button className="oc-btn oc-btn-default" onClick={() => setMode('group-devices')}>群设备与授权</button></div>
    {mode && <DesktopConnectModal key={mode} userId={user.uid} activeAgent={agent}
      topicId={mode === 'computers' ? 'p2p_97002501_501' : topicId} initialMode={mode} onClose={() => setMode('')} />}</section>;
}

export function mountPreview(agent, skills) {
  document.title = ({ drag: '应用输入框', skills: '添加能力', devices: '设备与授权' })[page] + ' · CatsCo';
  document.documentElement.dataset.theme = previewTheme;
  installFixtures(agent, skills);
  // Reopening an example starts a fresh walkthrough for this fixture user only.
  const features = { drag: ['app-dock'], skills: ['skill-add'], devices: ['task-device', 'group-device'] };
  for (const feature of features[page]) localStorage.removeItem(`cc_tip_v1:${feature}:${user.uid}`);
  createRoot(document.getElementById('root')).render(<FeedbackProvider><div className={'cc-guide-preview is-' + page}>
    {page === 'drag' ? <DragPreview /> : page === 'skills' ? <SkillsPreview /> : <DevicesPreview agent={agent} />}
  </div></FeedbackProvider>);
}
