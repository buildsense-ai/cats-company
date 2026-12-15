import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { authApi, getToken, isTokenExpired, setToken } from '../auth-session';
import { InlineFeedback, useFeedback } from '../components/feedback-system';
import AuthFlowBackground from '../components/auth-flow-background';
import t from '../i18n';
import { credentialsError, localizedAuthError, useFormError, useVerificationCode } from '../utils/use-verification-code';
import { describePlanInviteError, redeemRelayInvite } from '../utils/plan-invite';
import { normalizeUserProfile, writeStoredUserProfile } from '../utils/user-profile';
import { writeStorageValue } from '../utils/storage-access';
import { WORKSPACE_ONBOARDING_REFERRED, WORKSPACE_ONBOARDING_INVITE_REDEEMED, workspaceOnboardingStorageKey } from '../utils/workspace-onboarding';
import {
  authModeForLocation,
  authPathForMode,
  authenticationRedirectPath,
  nameOnboardingPathForNext,
  navigateBrowserPath,
  postAuthenticationPathFromSearch,
  referralCodeFromSearch,
} from '../utils/auth-routes';
import PasswordResetForm from '../widgets/password-reset-form';

const passwordToggleStyle = {
  position: 'absolute',
  right: -4,
  top: '40%',
  transform: 'translateY(-50%)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 48,
  height: 48,
  margin: 0,
  padding: 0,
  border: 0,
  background: 'transparent',
  color: '#888',
  cursor: 'pointer',
  userSelect: 'none',
};

export function formatAuthError(message) {
  const text = String(message || '').toLowerCase();
  if (text.includes('user not found')) return '账号不存在，请检查用户名或邮箱';
  if (text.includes('password mismatch')) return '密码错误，请重试';
  if (text.includes('username taken')) return '登录名称已被占用，请换一个';
  if (text.includes('email already')) return '该邮箱已经注册，请直接登录';
  if (text.includes('username min 3')) return '登录名称至少 3 个字符';
  if (text.includes('invalid email format')) return '邮箱格式无效，请检查域名拼写（如 qq.com）';
  if (text === 'invalid or unavailable referral code') return t('referrals_registration_unavailable');
  if (text === 'could not register with referral code') return t('referrals_registration_retry');
  return localizedAuthError(message);
}

export function PasswordField({ autoComplete, name, placeholder, value, onChange }) {
  const [showPassword, setShowPassword] = useState(false);
  const toggleLabel = showPassword ? '隐藏密码' : '显示密码';

  return (
    <div style={{ position: 'relative' }}>
      <input
        className="oc-auth-input"
        type={showPassword ? 'text' : 'password'}
        name={name}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete={autoComplete}
        value={value}
        onChange={onChange}
        style={{ paddingRight: 48 }}
      />
      <button
        type="button"
        aria-label={toggleLabel}
        aria-pressed={showPassword}
        title={toggleLabel}
        onClick={() => setShowPassword((current) => !current)}
        style={passwordToggleStyle}
      >
        {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
}

export function AuthView(props) {
  const [account, setAccount] = useState('');
  const [referralDraft, setReferralDraft] = useState(null);
  const codeRequests = useRef({ register: new Map(), reset: new Map() });
  return <AuthForm key={props.mode} {...props} account={account} onResetDone={setAccount}
    referralDraft={referralDraft} setReferralDraft={setReferralDraft} codeRequests={codeRequests.current} />;
}

function AuthForm({
  account,
  onResetDone,
  referralDraft,
  setReferralDraft,
  codeRequests,
  registeredEmail,
  mode,
  nextPath = '/',
  referral = '',
  onAuthenticationIntent,
  onNavigate,
  onLogin,
  onRegister,
}) {
  const [username, setUsername] = useState(account || registeredEmail || '');
  const firstVisitDemo = import.meta.env.DEV && import.meta.env.MODE === 'first-visit' && mode === 'register';
  const [email, setEmail] = useState(firstVisitDemo ? 'guest@example.com' : '');
  const [password, setPassword] = useState(firstVisitDemo ? 'try-catsco' : '');
  const [code, setCode] = useState(firstVisitDemo ? '123456' : '');
  const [planInviteCode, setPlanInviteCode] = useState('');
  const referralCode = referralDraft?.source === referral ? referralDraft.value : referral;
  const showReferralWelcome = mode === 'register' && Boolean(referral && referralCode.trim());
  const { formRef, error, setError } = useFormError();
  const [submitting, setSubmitting] = useState(false);
  const { send, sending, countdown, sent, sendError } = useVerificationCode(
    email, authApi.sendVerificationCode, setError, codeRequests.register,
  );
  useEffect(() => {
    if (mode === 'login' && (account || registeredEmail)) formRef.current?.elements.namedItem('password')?.focus();
  }, [mode, account, registeredEmail, formRef]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitting) return;
    const invalid = mode === 'register' && credentialsError(email, code, password);
    if (invalid) return setError(invalid);
    setError(null);
    setSubmitting(true);
    try {
      let result;
      if (mode === 'login') {
        await onLogin(username, password);
      } else {
        const invite = referralCode.trim();
        if (invite) {
          result = await onRegister(email.trim(), password, code.trim(), planInviteCode, invite);
        } else {
          result = await onRegister(email.trim(), password, code.trim(), planInviteCode);
        }
      }
      if (result !== false) onAuthenticationIntent?.();
    } catch (err) {
      const message = formatAuthError(err.message);
      const field = mode === 'login' ? (/密码/.test(message) ? 'password' : 'username')
        : /好友邀请码/.test(message) ? 'referralCode' : /验证码/.test(message) ? 'verificationCode'
          : /密码/.test(message) ? 'newPassword' : 'email';
      setError({ field, message });
    } finally {
      setSubmitting(false);
    }
  };

  const authShell = (content) => (
    <main className="oc-auth">
      <AuthFlowBackground />
      {content}
    </main>
  );

  const authPath = (nextMode) => authPathForMode(nextMode, nextPath, referral);
  const handleAuthLink = (event, nextMode) => {
    if (event.defaultPrevented || event.button !== 0
      || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey
      || typeof onNavigate !== 'function') return;
    event.preventDefault();
    onNavigate(nextMode);
  };

  if (mode === 'reset') {
    return authShell(
      <div className="oc-auth-card">
        <div className="oc-auth-logo" translate="no">
          <span className="oc-auth-wordmark">CatsCo</span>
        </div>
        <div className="oc-settings-secondary" style={{ marginBottom: 14 }}>
          输入注册邮箱，验证后设置新密码。
        </div>
        <PasswordResetForm onDone={onResetDone} codeRequests={codeRequests.reset} />
        <div className="oc-auth-link">
          <span>
            想起密码了？
            <a href={authPath('login')} onClick={(event) => handleAuthLink(event, 'login')}>返回登录</a>
          </span>
        </div>
      </div>
    );
  }

  return authShell(
    <form ref={formRef} noValidate className="oc-auth-card" onSubmit={handleSubmit}>
      <div className="oc-auth-logo" translate="no">
        <span className="oc-auth-wordmark">CatsCo</span>
      </div>
      {showReferralWelcome && (
        <p id="registration-referral-benefits" className="oc-settings-secondary">
          {t('referrals_registration_welcome')}
        </p>
      )}
      {registeredEmail && mode === 'login' && <p role="status" className="oc-settings-secondary">注册成功，自动登录未完成。请使用刚注册的邮箱和密码登录。</p>}
      {(error || sendError) && <InlineFeedback tone="error" className="oc-auth-feedback">{error?.message || sendError}</InlineFeedback>}
      {firstVisitDemo && <p className="oc-settings-secondary">点「注册」开始。体验邀请码为 XIAOBA，可在注册时或进入工作台后填写。</p>}

      {mode === 'login' ? (
        <>
          <input
            className="oc-auth-input"
            type="text"
            placeholder={t('username')}
            aria-label={t('username')}
            name="username"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
          <PasswordField
            name="password"
            autoComplete="current-password"
            placeholder={t('password')}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </>
      ) : (
        <>
          <input
            className="oc-auth-input"
            type="email"
            name="email"
            placeholder="邮箱地址"
            aria-label="邮箱地址"
            autoComplete="email"
            spellCheck={false}
            value={email}
            onChange={(event) => { setEmail(event.target.value); setCode(''); setError(null); }}
          />
          <div className="oc-auth-code-row">
            <input
              className="oc-auth-input"
              name="verificationCode"
              placeholder="邮箱验证码"
              aria-label="邮箱验证码"
              autoComplete="one-time-code"
              inputMode="numeric"
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
            <button
              type="button"
              className="oc-auth-btn"
              onClick={send}
              disabled={sending || countdown > 0}
              aria-busy={sending}
            >
              {sending ? '发送中...' : countdown > 0 ? `${countdown}秒` : '发送验证码'}
            </button>
          </div>
          {sent && <div className="oc-auth-hint oc-settings-secondary" role="status">
            {firstVisitDemo ? '本地体验验证码为 123456' : '验证码已发送，请使用最新邮件中的验证码（旧验证码将失效）'}
          </div>}
          <PasswordField
            autoComplete="new-password"
            name="newPassword"
            placeholder="设置密码（至少6位）"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <input
            className="oc-auth-input"
            name="planInviteCode"
            placeholder="套餐邀请码（可选）"
            aria-label="套餐邀请码（可选）"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={planInviteCode}
            onChange={(event) => setPlanInviteCode(event.target.value)}
          />
          <input
            className="oc-auth-input"
            name="referralCode"
            placeholder={t('referrals_registration_code')}
            aria-label={t('referrals_registration_code')}
            aria-describedby="registration-referral-benefits"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={referralCode}
            onChange={(event) => setReferralDraft({ source: referral, value: event.target.value })}
          />
          {!showReferralWelcome && (
            <p id="registration-referral-benefits" className="oc-settings-secondary">
              {t('referrals_registration_benefits')}
            </p>
          )}
        </>
      )}

      <button className="oc-auth-btn" type="submit" disabled={submitting} aria-busy={submitting}>
        {submitting ? (mode === 'login' ? '登录中…' : '注册中…') : (mode === 'login' ? t('login') : t('register'))}
      </button>
      <div className="oc-auth-link">
        {mode === 'login' ? (
          <>
            <span>
              还没有账号？
              <a href={authPath('register')} onClick={(event) => handleAuthLink(event, 'register')}>立即注册</a>
            </span>
            <span style={{ marginLeft: 12 }}>
              <a href={authPath('reset')} onClick={(event) => handleAuthLink(event, 'reset')}>忘记密码？</a>
            </span>
          </>
        ) : (
          <span>
            已有账号？
            <a href={authPath('login')} onClick={(event) => handleAuthLink(event, 'login')}>立即登录</a>
          </span>
        )}
      </div>
      {import.meta.env.DEV && !firstVisitDemo && mode === 'register'
        && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) && (
          <div className="oc-auth-link">
            <a href="/__dev/onboarding">本地测试：体验注册后引导</a>
          </div>
        )}
    </form>
  );
}

export default function AuthGateway({
  location = window.location,
  transitioning = false,
  onAuthenticationIntent,
} = {}) {
  const { pathname = '/', search = '', hash = '' } = location;
  const mode = authModeForLocation(location);
  const nextPath = postAuthenticationPathFromSearch(search);
  const referral = referralCodeFromSearch(search);
  const feedback = useFeedback();
  const [pendingSignup, setPendingSignup] = useState(null);

  useEffect(() => {
    if (transitioning) return;
    const redirectPath = authenticationRedirectPath({
      authenticated: Boolean(getToken()) && !isTokenExpired(),
      location: { pathname, search, hash },
    });
    if (redirectPath) navigateBrowserPath(redirectPath, { replace: true });
  }, [hash, pathname, search, transitioning]);

  const navigateToAuthMode = (nextMode) => {
    navigateBrowserPath(authPathForMode(nextMode, nextPath, referral));
  };

  const authenticate = async (account, password) => {
    const response = await authApi.login({ account, password });
    const profile = normalizeUserProfile(response);
    if (!response?.token || !profile) {
      throw new Error('登录响应缺少有效的用户资料');
    }
    return { token: response.token, profile };
  };

  const establishSession = ({ token, profile }) => {
    // The profile cache is only an optimization. A valid server response must
    // still establish the in-memory session when browser storage is unavailable.
    try {
      writeStoredUserProfile(profile);
    } catch {
      // Keep the authenticated session in memory when browser storage is unavailable.
    }
    setToken(token);
  };

  const handleLogin = async (account, password) => {
    const session = await authenticate(account.trim(), password);
    if (pendingSignup && account.trim().toLowerCase() === pendingSignup.email.toLowerCase()) {
      return finishSignup(session, pendingSignup);
    }
    establishSession(session);
    navigateBrowserPath(nextPath, { replace: true });
  };

  const handleRegister = async (email, password, code, planInviteCode = '', referralCode) => {
    const registration = { email, password, code };
    if (referralCode) registration.referral_code = referralCode;
    await authApi.register(registration);
    const signup = { email, invite: planInviteCode.trim(), referred: Boolean(referralCode) };
    let session;
    try {
      session = await authenticate(email, password);
    } catch {
      setPendingSignup(signup);
      navigateBrowserPath(authPathForMode('login', nextPath, referral), { replace: true });
      return false;
    }
    return finishSignup(session, signup);
  };

  const finishSignup = async (session, { invite, referred }) => {
    setPendingSignup(null);
    if (referred) writeStorageValue(workspaceOnboardingStorageKey(session.profile.uid), WORKSPACE_ONBOARDING_REFERRED);
    let inviteFeedback;
    if (invite) {
      try {
        await redeemRelayInvite(invite, { authToken: session.token });
        writeStorageValue(workspaceOnboardingStorageKey(session.profile.uid), WORKSPACE_ONBOARDING_INVITE_REDEEMED);
        inviteFeedback = { tone: 'success', message: '套餐邀请码已兑换' };
      } catch (error) {
        inviteFeedback = {
          tone: 'error',
          title: '账号已注册，套餐兑换失败',
          message: `${describePlanInviteError(error)} 可在「套餐与权益」中重试。`,
          duration: 8000,
        };
      }
    }
    establishSession(session);
    navigateBrowserPath(
      nameOnboardingPathForNext(nextPath),
      { replace: true },
    );
    if (inviteFeedback) feedback.notify(inviteFeedback);
  };

  if (transitioning) {
    return <main className="oc-auth" aria-busy="true">
      <AuthFlowBackground />
      <div className="oc-auth-card" role="status">正在进入工作台…</div>
    </main>;
  }

  return (
    <AuthView
      mode={mode}
      registeredEmail={pendingSignup?.email}
      nextPath={nextPath}
      referral={referral}
      onAuthenticationIntent={onAuthenticationIntent}
      onNavigate={navigateToAuthMode}
      onLogin={handleLogin}
      onRegister={handleRegister}
    />
  );
}
