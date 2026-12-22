import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, X } from 'lucide-react';
import { InlineFeedback } from '../components/feedback-system';
import { beginOperation, useSessionOperations } from '../utils/session-operations';
import { api } from '../api';
import t from '../i18n';
import { REFERRAL_QUERY_PARAM } from '../utils/auth-routes';
import useDialogBehavior from '../utils/use-dialog-behavior';

const trialDateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const creditFormat = new Intl.NumberFormat('zh-CN');
const referralSections = ['history', 'rules'];

function referralLink(code) {
  const link = new URL('/', window.location.origin);
  link.searchParams.set(REFERRAL_QUERY_PARAM, code);
  return link.href;
}

export function UserReferralsDialog({ onClose, returnFocusRef }) {
  const dialogRef = useRef(null);
  useDialogBehavior(dialogRef, { onClose, returnFocusRef, initialFocus: 'heading', fullBackdrop: true });

  return (
    <div className="oc-modal-overlay oc-referrals-backdrop" onClick={onClose}>
      <section className="oc-modal oc-referrals-dialog cc-settings-secondary-surface"
        ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true"
        aria-labelledby="referrals-dialog-title" onClick={(event) => event.stopPropagation()}>
        <header className="oc-modal-header cc-settings-secondary-header">
          <div className="cc-settings-secondary-header-copy">
            <h3 id="referrals-dialog-title" className="cc-dialog-reading-focus"
              tabIndex={-1} data-cc-focus-group="true">{t('referrals_entry')}</h3>
          </div>
          <button type="button" aria-label="关闭" onClick={onClose}><X aria-hidden="true" /></button>
        </header>
        <div className="oc-modal-body">
          <UserReferralsPanel shareFirst />
        </div>
      </section>
    </div>
  );
}

export default function UserReferralsPanel({ shareFirst = false } = {}) {
  const [referrals, setReferrals] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const creation = useSessionOperations().get('referral-create');
  const creating = Boolean(creation?.pending);
  const [checking, setChecking] = useState(true);
  const [feedback, setFeedback] = useState(null);
  const [manualLinkCode, setManualLinkCode] = useState('');
  const [copiedCode, setCopiedCode] = useState('');
  const [openSection, setOpenSection] = useState('');
  const currentLinkRef = useRef(null);
  const createdHere = useRef(false);
  const manualLinkRef = useRef(null);
  const copyTimer = useRef(null);
  const { codes = [], limit, trial, can_invite: canInvite } = referrals || {};
  // The server returns codes in slot order. Keep the newest unused link in the main action.
  const availableCode = codes.findLast(({ redeemed }) => !redeemed)?.code;
  const atLimit = codes.length >= limit;

  useEffect(() => {
    if (creating) return undefined;
    if (createdHere.current) { createdHere.current = false; return undefined; }
    const controller = new AbortController();
    setChecking(true);
    api.getUserReferrals({ signal: controller.signal }).then((state) => {
      if (!controller.signal.aborted) setReferrals(state);
    }).catch((error) => {
      if (!controller.signal.aborted) setLoadError(error.message || t('error_server'));
    }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [loadAttempt, creation]);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  useEffect(() => {
    if (shareFirst && manualLinkCode) manualLinkRef.current?.focus();
  }, [manualLinkCode, shareFirst]);

  const reload = () => {
    setReferrals(null);
    setLoadError('');
    setLoadAttempt((attempt) => attempt + 1);
  };

  const createCode = async () => {
    if (creating || checking || loadError || atLimit || !canInvite) return;
    const finish = beginOperation('referral-create');
    if (!finish) return;
    setFeedback(null);
    setCopiedCode('');
    try {
      const updated = await api.createUserReferralCode();
      if (!Array.isArray(updated?.codes)) throw new Error('Invalid invitation list');
      createdHere.current = true;
      if (!finish()) {
        createdHere.current = false;
        return;
      }
      setReferrals(updated);
      setManualLinkCode('');
      const linkCreatedMessage = updated.codes?.length >= updated.limit
        ? 'referrals_created_at_limit' : 'referrals_link_created';
      setFeedback({ tone: 'success', message: t(shareFirst ? linkCreatedMessage : 'referrals_created') });
    } catch (error) {
      // The operation change triggers exactly one recheck in each mounted
      // panel, including when a failure settles before the pending render.
      if (!finish({ pending: false })) return;
      setLoadError('');
      if (error.status === 409 || error.status === 403) {
        setFeedback({ tone: 'error', message: t(error.status === 409 ? 'referrals_limit' : 'referrals_unavailable') });
        if (!shareFirst) setReferrals(null);
      } else {
        setFeedback({ tone: 'error', message: '生成结果暂未确认，请先核对最新邀请记录。' });
        setReferrals(null);
      }
    }
  };

  const copyLink = async (code) => {
    const link = referralLink(code);
    try {
      await navigator.clipboard.writeText(link);
      setManualLinkCode('');
      if (shareFirst) {
        clearTimeout(copyTimer.current);
        setCopiedCode(code);
        copyTimer.current = setTimeout(() => setCopiedCode(''), 2200);
        setFeedback(null);
      } else {
        setFeedback({ tone: 'success', message: t('referrals_link_copied') });
      }
    } catch {
      setCopiedCode('');
      if (shareFirst && currentLinkRef.current?.value === link) {
        currentLinkRef.current.focus({ preventScroll: true });
        currentLinkRef.current.select();
        setManualLinkCode('');
        setFeedback({ tone: 'error', message: t('referrals_copy_failed') });
      } else {
        setManualLinkCode(code);
        if (!shareFirst) setFeedback({ tone: 'error', message: t('referrals_copy_failed') });
      }
    }
  };

  const trialExpiry = Date.parse(trial?.expires_at);
  const trialExpired = trialExpiry <= Date.now();
  const manualLinkInput = manualLinkCode && (
    <input className={shareFirst ? 'oc-referrals-link oc-referrals-manual-link' : 'oc-auth-input oc-referrals-manual-link'}
      ref={shareFirst ? manualLinkRef : undefined} data-cc-focus-group={shareFirst ? 'true' : undefined}
      aria-label={t('referrals_link_label')} readOnly value={referralLink(manualLinkCode)}
      onFocus={(event) => event.target.select()} />
  );
  const codeList = (
    <ul className="oc-referrals-codes">
      {codes.map(({ code, redeemed, reward_credits: rewardCredits }) => {
        return (
          <li key={code}>
            <div className="oc-referrals-actions">
              <div className="oc-referrals-code-details">
                <code>{code}</code>
                <p className="oc-settings-secondary">
                  {t(redeemed ? 'referrals_code_redeemed' : 'referrals_code_available')}
                  {rewardCredits > 0 && ` · ${t('referrals_reward_received', { credits: creditFormat.format(rewardCredits) })}`}
                </p>
              </div>
              {(!shareFirst || !redeemed) && (
                <button type="button" className={shareFirst ? 'oc-referrals-record-copy' : 'oc-btn oc-btn-default'}
                  disabled={redeemed} aria-label={shareFirst ? t('referrals_copy_record', { code }) : undefined}
                  onClick={() => copyLink(code)}>
                  <span aria-live={shareFirst ? 'polite' : undefined}>
                    {t(copiedCode === code ? 'referrals_copied' : 'referrals_copy_link')}
                  </span>
                </button>
              )}
            </div>
            {!redeemed && manualLinkCode === code && manualLinkInput}
          </li>
        );
      })}
    </ul>
  );

  const availability = (
    <>
      {!canInvite && trial && (
        <div className="oc-referrals-trial">
          <h4 className="oc-settings-section-title">{t('referrals_trial_title')}</h4>
          {Number.isFinite(trialExpiry) && (
            <p className="oc-settings-secondary">
              {t(trialExpired ? 'referrals_trial_expired' : 'referrals_trial_expires', { date: trialDateFormat.format(trialExpiry) })}
            </p>
          )}
        </div>
      )}
      {referrals && !canInvite && <p className="oc-settings-secondary">{t('referrals_unavailable')}</p>}
      {loadError && (
        <div className="oc-referrals-actions">
          <InlineFeedback tone="error">{loadError}</InlineFeedback>
          <button type="button" className="oc-btn oc-btn-default" onClick={() => reload()}>{t('retry')}</button>
        </div>
      )}
      {!referrals && !loadError && <p className="oc-settings-secondary" role="status">{t('loading')}</p>}
    </>
  );
  const feedbackMessage = feedback && <InlineFeedback tone={feedback.tone}>{feedback.message}</InlineFeedback>;

  if (shareFirst) {
    const busy = creating || checking || Boolean(loadError);
    const defaultHint = atLimit ? (availableCode ? 'referrals_existing_at_limit' : 'referrals_limit')
      : 'referrals_link_single_use';
    const currentLink = !busy && availableCode ? referralLink(availableCode) : '';
    const primaryLabel = creating ? 'referrals_link_creating' : availableCode
      ? (copiedCode === availableCode ? 'referrals_copied' : 'referrals_share_link')
      : 'referrals_create_link';
    const toggleSection = section => setOpenSection(current => current === section ? '' : section);

    return (
      <div className="oc-referrals-panel">
        <div className="oc-referrals-overview">
          <div className="oc-referrals-benefit">
            <h4>{t('referrals_guest_benefit')}</h4>
            <p className="oc-referrals-benefit-value"><strong className="oc-referrals-credit-accent">4,000</strong> {t('referrals_credit_unit')}</p>
            <p className="oc-settings-secondary">{t('referrals_guest_trial')}</p>
          </div>
          <div className="oc-referrals-benefit">
            <h4>{t('referrals_reward_heading')}</h4>
            <p className="oc-referrals-benefit-value"><strong>10%</strong> {t('referrals_plan_credit_unit')}</p>
            <p className="oc-settings-secondary">{t('referrals_reward_basis')}</p>
          </div>
        </div>
        {availability}
        {canInvite && (
          <div className="oc-referrals-share">
            <label htmlFor="referrals-current-link">{t('referrals_link_label')}</label>
            <div className="oc-referrals-share-row">
              <div className="oc-referrals-link-field">
                <input id="referrals-current-link" className="oc-referrals-link" ref={currentLinkRef}
                  readOnly value={currentLink} placeholder={t('referrals_link_placeholder')}
                  disabled={busy || !availableCode} data-cc-focus-group="true" />
                {availableCode && (
                  <button type="button" className="oc-referrals-link-refresh"
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      void createCode();
                    }}
                    aria-label={t('referrals_refresh_link')}
                    aria-disabled={busy || atLimit} aria-busy={creating}
                    data-cc-tooltip={t(atLimit ? 'referrals_limit' : 'referrals_refresh_link')}>
                    <RefreshCw size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <button type="button" className="oc-btn oc-btn-primary"
                disabled={busy || (!availableCode && atLimit)} aria-disabled={busy || (!availableCode && atLimit)}
                onClick={availableCode ? () => copyLink(availableCode) : createCode}>
                <span aria-live="polite">{t(primaryLabel)}</span>
              </button>
            </div>
            <p className="oc-settings-secondary oc-referrals-share-note" aria-live="polite">
              {feedback?.message || t(defaultHint)}
            </p>
          </div>
        )}
        {!canInvite && feedbackMessage}
        {canInvite && (
          <div className="oc-referrals-details">
            {referralSections.map((section) => (
              <React.Fragment key={section}>
                <button type="button" className="oc-referrals-section-trigger"
                  id={`referrals-section-${section}`} aria-controls={`referrals-content-${section}`}
                  aria-expanded={openSection === section} onClick={() => toggleSection(section)}>
                  <span>{t(`referrals_${section}`)}</span>
                  <span className="oc-referrals-section-meta">
                    {section === 'history' && <span>{t('referrals_history_total', { count: codes.length })}</span>}
                    <ChevronDown size={16} aria-hidden="true" />
                  </span>
                </button>
                <div className="oc-referrals-details-content" hidden={openSection !== section}>
                  <div id={`referrals-content-${section}`} role="region"
                    aria-labelledby={`referrals-section-${section}`} hidden={openSection !== section}>
                    {section === 'history' ? (codes.length ? codeList
                      : <p className="oc-settings-secondary">{t('referrals_no_history')}</p>)
                      : <p className="oc-settings-secondary">{t('referrals_rewards')}</p>}
                  </div>
                </div>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="oc-referrals-panel">
      {canInvite && <p className="oc-settings-secondary">{t('referrals_rewards')}</p>}
      {availability}
      {feedbackMessage}
      {canInvite && (
        <>
          <div className="oc-referrals-actions">
            <p className="oc-settings-secondary">{t('referrals_count', { count: codes.length, limit })}</p>
            <button type="button" className="oc-btn oc-btn-default" disabled={creating || checking || !!loadError || atLimit} onClick={createCode}>
              {t(creating ? 'referrals_creating' : 'referrals_create')}
            </button>
          </div>
          {codes.length > 0 && codeList}
        </>
      )}
    </div>
  );
}
