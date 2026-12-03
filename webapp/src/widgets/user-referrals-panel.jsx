import React, { useEffect, useState } from 'react';
import { InlineFeedback } from '../components/feedback-system';
import { api } from '../api';
import t from '../i18n';
import { REFERRAL_QUERY_PARAM } from '../utils/auth-routes';

const trialDateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const creditFormat = new Intl.NumberFormat('zh-CN');

export default function UserReferralsPanel() {
  const [referrals, setReferrals] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [pending, setPending] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [manualLinkCode, setManualLinkCode] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api.getUserReferrals({ signal: controller.signal }).then((state) => {
      if (!controller.signal.aborted) setReferrals(state);
    }).catch((error) => {
      if (!controller.signal.aborted) setLoadError(error.message || t('error_server'));
    });
    return () => controller.abort();
  }, [loadAttempt]);

  const reload = () => {
    setReferrals(null);
    setLoadError('');
    setLoadAttempt((attempt) => attempt + 1);
  };

  const update = async (action) => {
    if (pending) return;
    const creating = action === 'create';
    setPending(action);
    setFeedback(null);
    try {
      const state = await (creating ? api.createUserReferralCode() : api.claimUserReferralOnboarding());
      setReferrals(state);
      if (creating) {
        setFeedback({ tone: 'success', message: t('referrals_created') });
      } else {
        window.dispatchEvent(new Event('cc:data-changed'));
      }
    } catch (error) {
      if (error.status === 409) {
        setFeedback({ tone: 'error', message: t(creating ? 'referrals_limit' : 'referrals_claim_unavailable') });
        reload();
      } else {
        setFeedback({ tone: 'error', message: error.message || t('error_server') });
      }
    } finally {
      setPending('');
    }
  };

  const copyLink = async (code, link) => {
    try {
      await navigator.clipboard.writeText(link);
      setManualLinkCode('');
      setFeedback({ tone: 'success', message: t('referrals_link_copied') });
    } catch {
      setManualLinkCode(code);
      setFeedback({ tone: 'error', message: t('referrals_copy_failed') });
    }
  };

  const { codes = [], limit, trial } = referrals || {};
  const trialExpiry = Date.parse(trial?.expires_at);
  const trialExpired = trialExpiry <= Date.now();

  return (
    <div className="oc-referrals-panel">
      <p className="oc-settings-secondary">{t('referrals_rewards')}</p>
      {trial && (
        <div className="oc-referrals-trial">
          <h4 className="oc-settings-section-title">{t('referrals_trial_title')}</h4>
          {Number.isFinite(trialExpiry) && (
            <p className="oc-settings-secondary">
              {t(trialExpired ? 'referrals_trial_expired' : 'referrals_trial_expires', { date: trialDateFormat.format(trialExpiry) })}
            </p>
          )}
          {trial.onboarding_claimed ? (
            <p className="oc-settings-secondary" role="status">{t('referrals_claimed')}</p>
          ) : trial.onboarding_eligible ? (
            <button type="button" className="oc-btn oc-btn-primary" disabled={Boolean(pending)} onClick={() => update('claim')}>
              {t(pending === 'claim' ? 'referrals_claiming' : 'referrals_claim')}
            </button>
          ) : (
            <p className="oc-settings-secondary">
              {t(trialExpired ? 'referrals_claim_unavailable' : 'referrals_claim_save_profile')}
            </p>
          )}
        </div>
      )}
      {feedback && <InlineFeedback tone={feedback.tone}>{feedback.message}</InlineFeedback>}
      {loadError && (
        <div className="oc-referrals-actions">
          <InlineFeedback tone="error">{loadError}</InlineFeedback>
          <button type="button" className="oc-btn oc-btn-default" onClick={reload}>{t('retry')}</button>
        </div>
      )}
      {!referrals && !loadError && <p className="oc-settings-secondary" role="status">{t('loading')}</p>}
      {referrals && (
        <>
          <div className="oc-referrals-actions">
            <p className="oc-settings-secondary">{t('referrals_count', { count: codes.length, limit })}</p>
            <button
              type="button"
              className="oc-btn oc-btn-default"
              disabled={Boolean(pending) || codes.length >= limit}
              onClick={() => update('create')}
            >
              {t(pending === 'create' ? 'referrals_creating' : 'referrals_create')}
            </button>
          </div>
          {codes.length > 0 && (
            <ul className="oc-referrals-codes">
              {codes.map(({ code, redeemed, reward_credits: rewardCredits }) => {
                const link = new URL('/', window.location.origin);
                link.searchParams.set(REFERRAL_QUERY_PARAM, code);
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
                      <button type="button" className="oc-btn oc-btn-default" disabled={redeemed} onClick={() => copyLink(code, link.href)}>
                        {t('referrals_copy_link')}
                      </button>
                    </div>
                    {!redeemed && manualLinkCode === code && (
                      <input
                        className="oc-auth-input"
                        aria-label={t('referrals_link_label')}
                        readOnly
                        value={link.href}
                        onFocus={(event) => event.target.select()}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
