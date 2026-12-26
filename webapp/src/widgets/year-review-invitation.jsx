import React, { useEffect, useState } from 'react';
import { CalendarRange, X } from 'lucide-react';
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
        <span className="cc-yr-empty-banner-icon" aria-hidden="true">
          <CalendarRange size={15} strokeWidth={1.8} />
        </span>
        <span>{year} 年度工作总结已就绪，查看这一年你与 AI 员工的协作与交付档案。</span>
      </div>
      <div className="cc-yr-empty-banner-actions">
        <button
          type="button"
          className="cc-yr-empty-banner-open"
          data-action="open-year-review"
          onClick={onOpen}
        >
          查看总结
        </button>
        <button
          type="button"
          className="cc-yr-empty-banner-dismiss"
          data-action="dismiss-year-review-banner"
          aria-label="忽略年度工作总结提示"
          onClick={handleDismiss}
        >
          <X size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
