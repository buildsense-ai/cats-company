import React, { useEffect, useState } from 'react';
import { MailOpen, X } from 'lucide-react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import {
  DEFAULT_YEAR_REVIEW_YEAR,
  YEAR_REVIEW_AVAILABLE,
  isYearReviewAvailable,
  yearReviewBannerStorageKey,
} from '../utils/year-review';
import '../css/year-review.css';

export default function YearReviewInvitation({
  userId,
  year = DEFAULT_YEAR_REVIEW_YEAR,
  available = YEAR_REVIEW_AVAILABLE,
  onOpen,
}) {
  const storageKey = yearReviewBannerStorageKey(userId, year);
  const [dismissed, setDismissed] = useState(() => (
    !storageKey || readStorageValue(storageKey) === 'dismissed'
  ));

  useEffect(() => {
    setDismissed(!storageKey || readStorageValue(storageKey) === 'dismissed');
  }, [storageKey]);

  if (!isYearReviewAvailable({ available }) || !onOpen || !storageKey || dismissed) return null;

  const handleDismiss = () => {
    writeStorageValue(storageKey, 'dismissed');
    setDismissed(true);
  };

  return (
    <aside className="cc-yr-empty-banner" aria-label={`${year} 年度来信`}>
      <div className="cc-yr-empty-banner-main">
        <span className="cc-yr-mini-envelope" aria-hidden="true">
          <svg viewBox="0 0 56 44" className="cc-yr-mini-envelope-svg">
            <rect x="4" y="10" width="48" height="30" rx="3.5" className="is-back" />
            <g className="cc-yr-mini-slip">
              <rect x="10" y="5" width="36" height="24" rx="2" className="is-paper" />
              <line x1="16" y1="12" x2="34" y2="12" className="is-ink-line" />
              <line x1="16" y1="17" x2="40" y2="17" className="is-ink-faint" />
            </g>
            <path d="M4 13 L28 28 L52 13 L52 37.5 A2.5 2.5 0 0 1 49.5 40 L6.5 40 A2.5 2.5 0 0 1 4 37.5 Z" className="is-pocket" />
            <path d="M4 11.5 L28 26 L52 11.5" className="is-fold" />
            <circle cx="28" cy="25.5" r="4.2" className="is-wax" />
          </svg>
        </span>
        <div className="cc-yr-empty-banner-copy">
          <strong className="cc-yr-empty-banner-title">{year} 年度来信已送达</strong>
          <span className="cc-yr-empty-banner-desc">
            一封写满全年协作印记、逐月回望与年度全景版画的来信，等你拆阅。
          </span>
        </div>
      </div>
      <div className="cc-yr-empty-banner-actions">
        <button
          type="button"
          className="cc-yr-empty-banner-open"
          data-action="open-year-review"
          onClick={onOpen}
        >
          <MailOpen size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>拆阅来信</span>
        </button>
        <button
          type="button"
          className="cc-yr-empty-banner-dismiss"
          data-action="dismiss-year-review-banner"
          aria-label="忽略年度来信提示"
          onClick={handleDismiss}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
