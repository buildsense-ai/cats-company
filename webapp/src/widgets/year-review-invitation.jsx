import React, { useEffect, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import { DEFAULT_YEAR_REVIEW_YEAR, yearReviewBannerStorageKey } from '../utils/year-review';
import '../css/year-review.css';

export default function YearReviewInvitation({
  userId,
  year = DEFAULT_YEAR_REVIEW_YEAR,
  onOpen,
}) {
  const storageKey = yearReviewBannerStorageKey(userId);
  const [dismissed, setDismissed] = useState(() => (
    !storageKey || readStorageValue(storageKey) === 'dismissed'
  ));

  useEffect(() => {
    setDismissed(!storageKey || readStorageValue(storageKey) === 'dismissed');
  }, [storageKey]);

  if (!storageKey || dismissed) return null;

  const handleDismiss = () => {
    writeStorageValue(storageKey, 'dismissed');
    setDismissed(true);
  };

  return (
    <aside className="cc-yr-empty-banner" aria-label={`${year} 年度工作总结`}>
      <div className="cc-yr-empty-banner-main">
        <span className="cc-yr-empty-banner-emblem" aria-hidden="true">
          <svg viewBox="0 0 32 32" className="cc-yr-empty-banner-svg">
            <circle cx="16" cy="16" r="13" className="is-ring" />
            <circle cx="16" cy="16" r="9" className="is-dashed" />
            <path d="M 16 3 A 13 13 0 0 1 28.2 20.5" className="is-arc" />
            <circle cx="16" cy="16" r="2.2" className="is-core" />
          </svg>
        </span>
        <div className="cc-yr-empty-banner-copy">
          <strong className="cc-yr-empty-banner-title">{year} 年度协作年鉴已装帧就绪</strong>
          <span className="cc-yr-empty-banner-desc">
            翻阅这一年你与 AI 员工的协作节律、跨端执行与馆藏交付。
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
          <span>展卷翻阅</span>
          <ArrowUpRight size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="cc-yr-empty-banner-dismiss"
          data-action="dismiss-year-review-banner"
          aria-label="忽略年度工作总结提示"
          onClick={handleDismiss}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
