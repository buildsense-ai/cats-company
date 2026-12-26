import { taskModelEnabled, setTaskModel } from '../utils/tide-model-policy';
import { readJournal, journalKey, saveJournal, siteURL } from '../utils/tide-journal';
import { JournalFields, AndroidPass, TideDevices } from './tide-lazy';
import React, { useEffect, useRef, useState } from 'react';
import { saveDraft, useSessionOperations } from '../utils/session-operations';
import { api } from '../api';
import t from '../i18n';
import Avatar from './avatar';
import PasswordResetForm from './password-reset-form';
import NotificationSettings from './notification-settings';
import AgentSettingsMenu from './agent-settings-menu';
import UserReferralsPanel from './user-referrals-panel';
import { IMAGE_UPLOAD_ACCEPT, validateImageUpload } from '../utils/upload-rules';
import { setShowThinkingPreference, useShowThinkingPreference } from '../utils/show-thinking-preference';
import useDialogBehavior from '../utils/use-dialog-behavior';
import {
  ArrowLeft,
  ArrowRightLeft,
  BellRing,
  BookOpen,
  CalendarRange,
  Compass,
  BrainCircuit,
  Check,
  ChevronRight,
  CreditCard,
  Download,
  Droplets,
  Fingerprint,
  Frown,
  KeyRound,
  Laptop,
  LockKeyhole,
  LogOut,
  Moon,
  Pencil,
  ShieldCheck,
  CloudSun,
  Sun,
  UserRound,
  UserRoundPlus,
  X,
} from 'lucide-react';

const THEME_OPTIONS = [
  { id: 'light', label: '浅色', description: '明亮、克制的工作界面。', Icon: Sun },
  { id: 'dark', label: '深色', description: '低亮度的专注工作界面。', Icon: Moon },
  { id: 'tide', label: '晴间', description: '暖纸色工作台，可切换天气与夜空。', Icon: CloudSun },
  { id: 'liquid', label: '液态浅色', description: '浅色玻璃、蓝紫折射的通透界面。', Icon: Droplets },
  { id: 'liquid-green', label: '液态绿色', description: '深色玻璃、绿色高光的经典界面。', Icon: Droplets },
];

const isLiquidThemeOption = (theme) => theme === 'liquid' || theme === 'liquid-green';
const MOBILE_PANE_LABELS = {
  home: '设置',
  profile: '个人资料',
  account: '账号安全',
  appearance: '外观',
  notifications: '消息通知',
  behavior: 'AI 行为',
};

export default function ProfileEditor({
  user,
  theme = 'light', tideStart = 'appearance',
  onThemeChange,
  christmas = false,
  onChristmasChange,
  liquidThemeAccess = { loading: false, unlocked: false },
  onUnlockLiquidTheme,
  onClose,
  returnFocusRef,
  onSaved,
  onOpenRelay,
  onOpenYearReview,
  onOpenFeedback,
  onOpenDownload,
  onOpenDesktopConnect,
  onOpenOnboardingGuide,
  onOpenFeatureGuide,
  onOpenAgentManager,
  onAddAssistant,
  onSwitchAccount,
  onLogout,
}) {
  const fileInputRef = useRef(null);
  const modalRef = useRef(null);
  const mobileBackRef = useRef(null);
  const draftKey = 'profile-draft:' + (user?.uid || user?.id);
  const draft = useSessionOperations().get(draftKey);
  const [pictureBusy, setPictureBusy] = useState(false);
  const [originalJournal] = useState(() => readJournal(theme === 'tide' ? journalKey(user) : null));
  const [journal, changeJournal] = useState(() => draft?.journal || originalJournal);
  const [displayName, setDisplayName] = useState(draft?.displayName ?? user?.display_name ?? '');
  const [avatarUrl, setAvatarUrl] = useState(draft?.avatarUrl ?? user?.avatar_url ?? '');
  const [uploading, setUploading] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState(null);
  const uploadId = useRef(0);
  const unlockInput = useRef(null);
  const showThinking = useShowThinkingPreference();
  const [preferenceError, setPreferenceError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [showPasswordReset, setShowPasswordReset] = useState(false);
  const [showLiquidUnlock, setShowLiquidUnlock] = useState(false);
  const [pendingLiquidTheme, setPendingLiquidTheme] = useState('liquid');
  const [liquidPassword, setLiquidPassword] = useState('');
  const [liquidPasswordLoading, setLiquidPasswordLoading] = useState(false);
  const [liquidPasswordError, setLiquidPasswordError] = useState('');
  const tide = theme === 'tide';
  const standalone = tide && tideStart === 'profile';
  const icons = {devices:Laptop,profile:UserRound,account:ShieldCheck,appearance:Sun,notifications:BellRing,support:BookOpen};
  const identity = ['devices','profile','account'].includes(tideStart);
  const [pane, setPane] = useState(tideStart);
  const headings = identity ? {devices:'我的设备', profile:'个人资料', account:'账号安全'}
    : {appearance:'外观与主题', notifications:'消息通知', support:'帮助与反馈'};
  const [mobilePane, setMobilePane] = useState('home');
  const [showReferrals, setShowReferrals] = useState(false);
  const referralsOpen = showReferrals || mobilePane === 'referrals';
  const resetEmail = user?.email || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user?.username || '') ? user.username : '');
  const userUID = user?.uid || user?.id || '';
  const currentThemeLabel = THEME_OPTIONS.find(({ id }) => id === theme)?.label || '浅色';

  const dirty = displayName !== (user.display_name ?? '') || avatarUrl !== (user.avatar_url ?? '')
    || (tide && journal !== originalJournal && JSON.stringify(journal) !== JSON.stringify(originalJournal));
  const closeEditor = () => {
    if (saving || uploading || pictureBusy) return;
    saveDraft(draftKey, dirty ? { displayName, avatarUrl, journal } : null);
    onClose();
  };
  useDialogBehavior(modalRef, { onClose: closeEditor, returnFocusRef, initialFocus: 'heading' });

  useEffect(() => {
    if (window.matchMedia?.('(max-width: 768px)').matches) {
      if (mobilePane === 'home') modalRef.current?.focus({ preventScroll: true });
      else mobileBackRef.current?.focus({ preventScroll: true });
    }
  }, [mobilePane]);

  const uploadAvatar = async (file) => {
    if (!file || saving) return;
    const validationError = validateImageUpload(file);
    if (validationError) {
      setError(validationError);
      return;
    }
    const id = ++uploadId.current;
    setError('');
    setFailedAvatar(null);
    setUploading(true);
    try {
      const uploaded = await api.uploadFile(file, 'image');
      if (!uploaded?.url) throw new Error('未收到头像地址，请重试。');
      if (id === uploadId.current) setAvatarUrl(uploaded.url);
    } catch (err) {
      if (id !== uploadId.current) return;
      setFailedAvatar(file);
      setError(err.message || t('error_server'));
    } finally {
      if (id === uploadId.current) setUploading(false);
    }
  };

  const handleSelectAvatar = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void uploadAvatar(file);
  };

  const handleCopyUID = async () => {
    if (!userUID) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(String(userUID));
      setCopyStatus('已复制 UID');
    } catch {
      setCopyStatus(`UID：${userUID}`);
    }
  };

  const handleSave = async () => {
    if (saving || uploading || pictureBusy || failedAvatar) return;
    if (tide && pane === 'profile' && journal.site.trim() && !siteURL(journal.site)) return setError('请填写以 https:// 或 http:// 开头的网址');
    setSaving(true);
    setError('');
    try {
      const editJournal = tide && pane === 'profile';
      const changed = displayName.trim() !== (user.display_name || '') || avatarUrl !== (user.avatar_url || '');
      const updated = !editJournal || changed ? await api.updateMe(displayName.trim(), avatarUrl || '') : null;
      if (updated && onSaved) onSaved(updated);
      if (editJournal) {
        try {
          saveJournal(journalKey(user), {...journal, title:journal.title.trim() || '晴间手记',
            nickname:journal.nickname.trim(), site:journal.site.trim()});
        } catch {
          setError((updated ? '账号资料已更新。' : '') + '名片保存失败，请检查浏览器存储空间。');
          return;
        }
      }
      saveDraft(draftKey, null);

      onClose();
    } catch (err) {
      setError(err.message || t('error_server'));
    } finally {
      setSaving(false);
    }
  };

  const handleThinkingChange = () => {
    const saved = setShowThinkingPreference(!showThinking);
    setPreferenceError(saved ? '' : '当前浏览器无法保存偏好，请检查存储权限后重试。');
  };

  const handleThemeChoice = (nextTheme) => {
    if (isLiquidThemeOption(nextTheme) && !liquidThemeAccess.unlocked) {
      setPendingLiquidTheme(nextTheme);
      setShowLiquidUnlock(true);
      setLiquidPasswordError('');
      return;
    }
    setShowLiquidUnlock(false);
    setLiquidPassword('');
    onThemeChange?.(nextTheme);
  };

  useEffect(() => {
    if (showLiquidUnlock && !liquidPasswordLoading) unlockInput.current?.focus();
  }, [showLiquidUnlock, liquidPasswordLoading, liquidPasswordError, pendingLiquidTheme]);

  const navigateThemes = event => {
    const movement = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
    if (!(event.key in movement) && !['Home', 'End'].includes(event.key)) return;
    const choices = [...event.currentTarget.querySelectorAll('[role="radio"]:not(:disabled)')];
    if (!choices.length) return;
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
      : (choices.indexOf(event.target) + movement[event.key] + choices.length) % choices.length;
    choices[index].focus();
    choices[index].click();
  };

  const handleLiquidUnlock = async (event) => {
    event.preventDefault();
    const password = liquidPassword.trim();
    if (!password) {
      setLiquidPasswordError('请输入液态主题密码。');
      return;
    }

    setLiquidPasswordLoading(true);
    setLiquidPasswordError('');
    try {
      if (!onUnlockLiquidTheme) throw new Error('密码验证暂不可用。');
      await onUnlockLiquidTheme(password, pendingLiquidTheme);
      setLiquidPassword('');
      setShowLiquidUnlock(false);
      modalRef.current?.querySelector('[data-theme-choice="' + pendingLiquidTheme + '"]')?.focus();
    } catch (err) {
      setLiquidPasswordError(err.message || '密码验证失败，请稍后重试。');
    } finally {
      setLiquidPasswordLoading(false);
    }
  };

  const openMobileDestination = (callback) => {
    if (saving || uploading || pictureBusy) return;
    closeEditor();
    callback?.();
  };

  return (
    <div className="oc-modal-overlay oc-profile-editor-overlay" onClick={closeEditor}>
      <div
        ref={modalRef}
        className="oc-modal oc-profile-editor-modal cc-settings-secondary-surface"
        role="dialog"
        tabIndex={-1}
        data-mobile-pane={tide ? pane : mobilePane} data-tide-pane={tide ? pane : undefined} data-standalone={standalone || undefined}
        aria-modal="true"
        aria-labelledby="profile-editor-dialog-title"
        aria-describedby="profile-editor-dialog-description"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="oc-profile-editor-header cc-settings-secondary-header">
          <div className="cc-settings-secondary-header-copy">
            <h3 id="profile-editor-dialog-title" tabIndex={-1} className="cc-dialog-reading-focus">{standalone ? '编辑个人资料' : tide ? identity ? '账号与设备' : '设置' : '设置与资料'}</h3>
            <p id="profile-editor-dialog-description">{standalone ? '修改头像、昵称和个人主页。' : tide && identity ? '管理个人资料、运行设备与账号安全。' : tide ? '管理主题、通知与帮助。' : '资料需保存，外观与使用偏好即时生效。'}</p>
          </div>
          <button
            type="button"
            className="oc-profile-editor-close"
            onClick={closeEditor} disabled={saving || uploading}
            aria-label="关闭"
          >
            <X size={18} strokeWidth={1.8} />
          </button>
        </div>
        <div className="oc-profile-mobile-page-header">
          {mobilePane !== 'home' && (
            <button
              ref={mobileBackRef}
              type="button"
              className="oc-profile-mobile-back"
              onClick={() => setMobilePane('home')}
              aria-label="返回设置"
            >
              <ArrowLeft size={24} aria-hidden="true" />
            </button>
          )}
          <strong>{mobilePane === 'referrals' ? t('referrals_title') : MOBILE_PANE_LABELS[mobilePane]}</strong>
        </div>
        {tide && !standalone && <nav className="tide-switch tide-pref-nav" aria-label={identity?'账号与设备':'设置'}>
          {Object.entries(headings).map(([key,label]) => {
            const Icon = icons[key];
            return <button key={key} type="button" aria-pressed={key === pane} onClick={() => setPane(key)}>
              <Icon size={17} aria-hidden="true"/>{label}</button>;
          })}</nav>}
        <div className="oc-profile-editor-scroll" key={tide ? pane : 'default'}>
          {tide && pane === 'devices' && <TideDevices user={user} edit={() => setPane('profile')}
            connect={() => openMobileDestination(onOpenDesktopConnect)}
            upgrade={() => openMobileDestination(() => window.dispatchEvent(new CustomEvent('cc:open-cloud-worker-manager', { detail: {showAll:true} })))}/>}
          {tide && pane === 'support' && <div className="tide-support">
            <AndroidPass/>
            {onOpenDownload && <><h3>桌面客户端</h3><p>下载桌面端，连接工作电脑并管理本地任务。</p>
            <button className="oc-btn oc-btn-default" onClick={()=>openMobileDestination(onOpenDownload)}><Download size={16}/> 下载客户端</button></>}
            <h3>意见反馈</h3><p>遇到问题或有新的想法？可以附上截图，把细节告诉我们。</p>
            <button className="oc-btn oc-btn-primary" onClick={() => openMobileDestination(onOpenFeedback)}>写反馈</button>
            <a href="/privacy.html" target="_blank" rel="noreferrer">隐私政策 ↗</a>
          </div>}
          <div className="oc-profile-mobile-home">
            <section className="oc-profile-mobile-home-section" aria-labelledby="mobile-settings-account-title">
              <h4 id="mobile-settings-account-title">账户</h4>
              <div className="oc-profile-mobile-home-card">
                <button type="button" onClick={() => setMobilePane('profile')}>
                  <span className="oc-profile-mobile-home-icon" aria-hidden="true"><UserRound size={24} /></span>
                  <span>个人资料</span>
                  <ChevronRight size={21} aria-hidden="true" />
                </button>
                <button type="button" onClick={() => setMobilePane('account')}>
                  <span className="oc-profile-mobile-home-icon" aria-hidden="true"><ShieldCheck size={24} /></span>
                  <span>账号安全</span>
                  <ChevronRight size={21} aria-hidden="true" />
                </button>
                {onSwitchAccount && (
                  <button type="button" onClick={() => openMobileDestination(onSwitchAccount)}>
                    <span className="oc-profile-mobile-home-icon" aria-hidden="true"><ArrowRightLeft size={24} /></span>
                    <span>切换账号</span>
                    <ChevronRight size={21} aria-hidden="true" />
                  </button>
                )}
                {onOpenRelay && (
                  <button type="button" onClick={() => openMobileDestination(onOpenRelay)}>
                    <span className="oc-profile-mobile-home-icon" aria-hidden="true"><KeyRound size={24} /></span>
                    <span>套餐与权益</span>
                    <ChevronRight size={21} aria-hidden="true" />
                  </button>
                )}
                {theme !== 'tide' && onOpenYearReview && (
                  <button type="button" onClick={() => openMobileDestination(onOpenYearReview)}>
                    <span className="oc-profile-mobile-home-icon" aria-hidden="true"><CalendarRange size={24} /></span>
                    <span>2026 年度总结</span>
                    <ChevronRight size={21} aria-hidden="true" />
                  </button>
                )}
                {theme !== 'tide' && (
                <button type="button" onClick={() => setMobilePane('referrals')}>
                  <span className="oc-profile-mobile-home-icon" aria-hidden="true"><UserRoundPlus size={24} /></span>
                  <span>{t('referrals_title')}</span>
                  <ChevronRight size={21} aria-hidden="true" />
                </button>
                )}
              </div>
            </section>

            <section className="oc-profile-mobile-home-section" aria-labelledby="mobile-settings-app-title">
              <h4 id="mobile-settings-app-title">应用</h4>
              <div className="oc-profile-mobile-home-card">
                <button type="button" onClick={() => setMobilePane('notifications')}>
                  <span className="oc-profile-mobile-home-icon" aria-hidden="true"><BellRing size={24} /></span>
                  <span>消息通知</span>
                  <ChevronRight size={21} aria-hidden="true" />
                </button>
                {onThemeChange && (
                  <button type="button" onClick={() => setMobilePane('appearance')}>
                    <span className="oc-profile-mobile-home-icon" aria-hidden="true"><Sun size={24} /></span>
                    <span>外观</span>
                    <span className="oc-profile-mobile-home-value">{currentThemeLabel}</span>
                    <ChevronRight size={21} aria-hidden="true" />
                  </button>
                )}
                <button type="button" onClick={() => setMobilePane('behavior')}>
                  <span className="oc-profile-mobile-home-icon" aria-hidden="true"><BrainCircuit size={24} /></span>
                  <span>AI 行为</span>
                  <ChevronRight size={21} aria-hidden="true" />
                </button>
                {onOpenAgentManager && onAddAssistant && (
                  <AgentSettingsMenu inMenu={false}
                    onManage={() => openMobileDestination(onOpenAgentManager)}
                    onAdd={() => openMobileDestination(onAddAssistant)}
                  />
                )}
              </div>
            </section>

            {(onOpenDesktopConnect || onOpenDownload || onOpenFeedback || onOpenOnboardingGuide || onOpenFeatureGuide) && (
              <section className="oc-profile-mobile-home-section" aria-labelledby="mobile-settings-support-title">
                <h4 id="mobile-settings-support-title">连接与支持</h4>
                <div className="oc-profile-mobile-home-card">
                  {onOpenOnboardingGuide && (
                    <button type="button" onClick={() => openMobileDestination(onOpenOnboardingGuide)}>
                      <span className="oc-profile-mobile-home-icon" aria-hidden="true"><BookOpen size={24} /></span>
                      <span>新手指引</span>
                      <ChevronRight size={21} aria-hidden="true" />
                    </button>
                  )}
                  {onOpenFeatureGuide && (
                    <button type="button" onClick={() => openMobileDestination(onOpenFeatureGuide)}>
                      <span className="oc-profile-mobile-home-icon" aria-hidden="true"><Compass size={24} /></span>
                      <span>功能引导</span>
                      <ChevronRight size={21} aria-hidden="true" />
                    </button>
                  )}
                  {onOpenDesktopConnect && (
                    <button type="button" onClick={() => openMobileDestination(onOpenDesktopConnect)}>
                      <span className="oc-profile-mobile-home-icon" aria-hidden="true"><Laptop size={24} /></span>
                      <span>连接我的电脑助手</span>
                      <ChevronRight size={21} aria-hidden="true" />
                    </button>
                  )}
                  {onOpenDownload && (
                    <button type="button" onClick={() => openMobileDestination(onOpenDownload)}>
                      <span className="oc-profile-mobile-home-icon" aria-hidden="true"><Download size={24} /></span>
                      <span>下载 CatsCo 桌面端</span>
                      <ChevronRight size={21} aria-hidden="true" />
                    </button>
                  )}
                  {onOpenFeedback && (
                    <button type="button" onClick={() => openMobileDestination(onOpenFeedback)}>
                      <span className="oc-profile-mobile-home-icon" aria-hidden="true"><Frown size={24} /></span>
                      <span>意见反馈</span>
                      <ChevronRight size={21} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </section>
            )}

            {onLogout && (
              <button
                type="button"
                className="oc-profile-mobile-logout"
                onClick={() => openMobileDestination(onLogout)}
              >
                <LogOut size={24} aria-hidden="true" />
                <span>退出登录</span>
              </button>
            )}
          </div>

          <div className="oc-profile-mobile-pane oc-profile-mobile-pane-profile">
            {draft && dirty && <div className="oc-profile-draft-note">
              <span role="status">已保留上次未保存的资料</span>
              <button type="button" className="oc-btn oc-btn-default" disabled={saving || uploading || pictureBusy}
                onClick={() => {
                  setDisplayName(user.display_name ?? '');
                  setAvatarUrl(user.avatar_url ?? '');
                  setFailedAvatar(null);
                  setError('');
                  changeJournal(originalJournal);
                  saveDraft(draftKey, null);
                }}>还原</button>
            </div>}
            <div className="oc-settings-avatar-block">
              <div className="oc-profile-avatar-wrap">
                <Avatar name={displayName || user?.username} src={avatarUrl} size={96} identityFallback className="oc-profile-hero-avatar" />
                <button
                  type="button"
                  className="oc-profile-avatar-edit"
                  disabled={saving}
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="选择头像"
                >
                  <Pencil size={18} aria-hidden="true" />
                </button>
              </div>
              <strong className="oc-profile-mobile-name">{displayName || user?.username || 'CatsCo 用户'}</strong>
              <button
                className="oc-btn oc-btn-default oc-profile-avatar-desktop-action"
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? '头像上传中…' : t('me_avatar_pick')}
              </button>
              <input
                ref={fileInputRef} disabled={saving}
                type="file"
                accept={IMAGE_UPLOAD_ACCEPT}
                style={{ display: 'none' }}
                onChange={handleSelectAvatar}
              />
            </div>
            <div className="oc-profile-details-section">
              <div className="oc-settings-section-title oc-profile-mobile-section-title">个人资料</div>
              <div className="oc-profile-mobile-group-card">
                <div className="oc-profile-name-field oc-profile-mobile-settings-row">
                  <span className="oc-profile-mobile-row-icon" aria-hidden="true"><UserRound size={22} /></span>
                  <div className="oc-profile-mobile-row-copy">
                    <label className="oc-settings-section-title" htmlFor="profile-display-name">姓名</label>
                    <input
                      id="profile-display-name"
                      className="oc-auth-input"
                      placeholder="显示昵称（可选）"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                    />
                  </div>
                </div>
                {!standalone && <div className="oc-profile-identity-card oc-profile-mobile-settings-row">
                  <span className="oc-profile-mobile-row-icon" aria-hidden="true"><Fingerprint size={22} /></span>
                  <div className="oc-profile-mobile-row-copy">
                    <div className="oc-profile-identity-label">我的 UID</div>
                    <div className="oc-profile-identity-value">{userUID || '-'}</div>
                    <div className="oc-settings-secondary">{tide ? '此编号用于识别你的账号。' : '别人按 UID 搜索时，用这个数字加你或你的虚拟员工。'}</div>
                  </div>
                  <button type="button" className="oc-btn oc-btn-default" onClick={handleCopyUID} disabled={!userUID}>
                    复制
                  </button>
                </div>}
              </div>
            </div>
            {tide && pane === 'profile' && <JournalFields onBusy={setPictureBusy} page={journal} change={changeJournal} name={displayName || user.username}/>}
            {copyStatus && <div className="oc-settings-secondary" style={{ marginTop: -6, marginBottom: 12 }}>{copyStatus}</div>}
          </div>
          {onThemeChange && (
            <div className="oc-settings-section oc-profile-theme-section oc-profile-mobile-pane oc-profile-mobile-pane-appearance">
              <div className="oc-settings-section-title">外观</div>
              <p className="oc-settings-secondary">选择后即时生效，关闭设置不会撤回。</p>
              <div className="oc-theme-picker" role="radiogroup" onKeyDown={navigateThemes} aria-label="界面主题">
                {THEME_OPTIONS.map(({ id, label, description, Icon }) => {
                  const locked = isLiquidThemeOption(id) && !liquidThemeAccess.unlocked;
                  const selected = theme === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`oc-theme-option${selected ? ' is-selected' : ''}${locked ? ' is-locked' : ''}`}
                      role="radio"
                      data-theme-choice={id}
                      tabIndex={selected ? 0 : -1}
                      aria-checked={selected}
                      aria-label={`${label}主题${locked ? '，需要密码' : ''}`}
                      disabled={isLiquidThemeOption(id) && liquidThemeAccess.loading}
                      onClick={() => handleThemeChoice(id)}
                    >
                      <span className={`oc-theme-preview oc-theme-preview-${id}`} aria-hidden="true">
                        <Icon size={18} strokeWidth={1.8} />
                      </span>
                      <span className="oc-theme-option-copy">
                        <strong>{label}</strong>
                        <span>{description}</span>
                      </span>
                      <span className="oc-theme-option-state" aria-hidden="true">
                        {selected ? <Check size={16} /> : locked ? <LockKeyhole size={15} /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
              {onChristmasChange && (
                <div className="oc-profile-thinking-toggle">
                  <span className="oc-profile-thinking-label">圣诞氛围</span>
                  <button type="button" className="oc-settings-switch" role="switch" aria-checked={christmas}
                    aria-label="圣诞氛围" onClick={() => onChristmasChange(!christmas)}>
                    <span aria-hidden="true" />
                  </button>
                </div>
              )}
              {tide && <label className="q-model-option" key={user.uid}>
                <input type="checkbox" defaultChecked={taskModelEnabled(user.uid)} onChange={event => {
                  if (!setTaskModel(user.uid, event.target.checked)) {
                    event.target.checked = !event.target.checked;
                    setError('无法保存模型偏好，请检查浏览器存储设置。');
                  }
                }}/>
                <span>使用模型命名和整理任务
                  <small>仅本机当前账号生效。新任务命名和点击整理时会发送对话片段，可能消耗模型额度，并与助手试答共用限流。关闭后使用本地规则。</small>
                </span>
              </label>}
              {showLiquidUnlock && !liquidThemeAccess.unlocked && (
                <form className="oc-liquid-unlock" onSubmit={handleLiquidUnlock}>
                  <div className="oc-liquid-unlock-heading">
                    <span className="oc-liquid-unlock-icon" aria-hidden="true"><Droplets size={17} /></span>
                    <span>
                      <strong>解锁液态主题</strong>
                      <small>密码验证成功后，当前浏览器会保存解锁状态。</small>
                    </span>
                  </div>
                  <div className="oc-liquid-unlock-row">
                    <input
                      type="password"
                      ref={unlockInput}
                      value={liquidPassword}
                      onChange={(event) => setLiquidPassword(event.target.value)}
                      placeholder="输入液态主题密码"
                      aria-label="液态主题密码"
                      autoComplete="off"
                      spellCheck="false"
                      disabled={liquidPasswordLoading}
                    />
                    <button type="submit" disabled={liquidPasswordLoading}>
                      {liquidPasswordLoading ? '验证中' : '验证并解锁'}
                    </button>
                  </div>
                  {liquidPasswordError && <div className="oc-liquid-unlock-error" role="alert">{liquidPasswordError}</div>}
                </form>
              )}
            </div>
          )}
          <div className="oc-profile-mobile-pane oc-profile-mobile-pane-notifications">
            {(!tide || pane === 'notifications') && <NotificationSettings user={user} />}
          </div>
          <div className="oc-profile-account-section oc-profile-mobile-pane oc-profile-mobile-pane-account">
            <div className="oc-settings-section-title oc-profile-mobile-section-title">账号</div>
            <div className="oc-profile-mobile-group-card">
              <div className="oc-settings-section oc-profile-account-item">
                <div className="oc-settings-section-title">账号安全</div>
                {showPasswordReset ? (
                  <PasswordResetForm defaultEmail={resetEmail} />
                ) : (
                  <button type="button" className="oc-settings-list-item oc-settings-list-button" onClick={() => setShowPasswordReset(true)}>
                    <span className="oc-profile-mobile-row-icon" aria-hidden="true"><ShieldCheck size={22} /></span>
                    <div className="oc-settings-list-text">
                      <div>重置登录密码</div>
                      <div className="oc-settings-secondary">通过注册邮箱验证码设置新密码。</div>
                    </div>
                    <ChevronRight className="oc-profile-mobile-row-chevron" size={20} aria-hidden="true" />
                  </button>
                )}
              </div>
              {!tide && onOpenRelay && (
                <div className="oc-settings-section oc-profile-account-item">
                  <div className="oc-settings-section-title">开发者工具</div>
                  <button
                    type="button"
                    className="oc-settings-list-item oc-settings-list-button"
                    disabled={saving || uploading}
                    onClick={() => openMobileDestination(onOpenRelay)}
                  >
                    <span className="oc-profile-mobile-row-icon" aria-hidden="true"><CreditCard size={22} /></span>
                    <div className="oc-settings-list-text">
                      <div>套餐与权益</div>
                      <div className="oc-settings-secondary">查看当前权益、用量、套餐和订单记录。</div>
                    </div>
                    <ChevronRight className="oc-profile-mobile-row-chevron" size={20} aria-hidden="true" />
                  </button>
                </div>
              )}
              {!tide && onOpenYearReview && (
                <div className="oc-settings-section oc-profile-account-item">
                  <div className="oc-settings-section-title">年度档案</div>
                  <button
                    type="button"
                    className="oc-settings-list-item oc-settings-list-button"
                    disabled={saving || uploading}
                    onClick={() => openMobileDestination(onOpenYearReview)}
                  >
                    <span className="oc-profile-mobile-row-icon" aria-hidden="true"><CalendarRange size={22} /></span>
                    <div className="oc-settings-list-text">
                      <div>2026 年度总结</div>
                      <div className="oc-settings-secondary">回顾这一年与 AI 员工的协作、执行与交付记录。</div>
                    </div>
                    <ChevronRight className="oc-profile-mobile-row-chevron" size={20} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </div>
          {theme !== 'tide' && (
          <section className="oc-settings-section oc-profile-mobile-pane oc-profile-mobile-pane-referrals">
            <div className="oc-referrals-entry">
              <div id="profile-referrals-title" className="oc-settings-section-title">{t('referrals_title')}</div>
              <button
                type="button"
                className="oc-settings-list-item oc-settings-list-button"
                aria-expanded={referralsOpen}
                aria-controls="profile-referrals"
                aria-labelledby="profile-referrals-title"
                aria-describedby="profile-referrals-description"
                onClick={() => {
                  setMobilePane('home');
                  setShowReferrals(!referralsOpen);
                }}
              >
                <span id="profile-referrals-description" className="oc-settings-list-text oc-settings-secondary">
                  {t('referrals_summary')}
                </span>
                <ChevronRight size={16} aria-hidden="true" style={{ rotate: referralsOpen ? '-90deg' : '90deg' }} />
              </button>
            </div>
            <div id="profile-referrals">
              {referralsOpen && <UserReferralsPanel />}
            </div>
          </section>
          )}
          <div className="oc-profile-behavior-section oc-profile-mobile-pane oc-profile-mobile-pane-behavior">
            <div className="oc-settings-section-title oc-profile-mobile-section-title">AI 行为</div>
            <p className="oc-settings-secondary">显示偏好即时生效，并保存在当前浏览器。</p>
            <div className="oc-profile-mobile-group-card">
              <div className="oc-profile-thinking-toggle oc-profile-mobile-settings-row">
                <span className="oc-profile-mobile-row-icon" aria-hidden="true"><BrainCircuit size={22} /></span>
                <span className="oc-profile-thinking-label">显示 AI 思考过程</span>
                <button
                  type="button"
                  className="oc-settings-switch"
                  role="switch"
                  aria-checked={showThinking}
                  aria-label="显示 AI 思考过程"
                  onClick={handleThinkingChange}
                >
                  <span aria-hidden="true" />
                </button>
              </div>
            </div>
            {preferenceError && <div className="oc-form-error" role="alert">{preferenceError}</div>}
          </div>
          {error && <div className="oc-form-error" role="alert">{error}
            {failedAvatar && <button type="button" className="oc-btn oc-btn-default" onClick={() => uploadAvatar(failedAvatar)}>重新上传头像</button>}
          </div>}
        </div>
        <div className="oc-settings-actions oc-profile-editor-actions">
          {tide && pane === 'account' && <div className="tide-settings-links">
            {onSwitchAccount && <button type="button" onClick={() => openMobileDestination(onSwitchAccount)}>切换账号</button>}
            <button type="button" onClick={() => openMobileDestination(onLogout)}>退出登录</button>
          </div>}
          <button className="oc-btn oc-btn-default" onClick={closeEditor} disabled={saving || uploading}>关闭</button>
          {(!tide || pane === 'profile') && <button className="oc-btn oc-btn-primary" onClick={handleSave} disabled={saving || uploading || pictureBusy || !!failedAvatar}>
            {saving ? '保存中…' : uploading ? '头像上传中…' : '保存资料'}
          </button>}
        </div>
      </div>
    </div>
  );
}
