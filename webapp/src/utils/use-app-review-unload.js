import { useEffect } from 'react';

// The viewer can unmount while its drafts (including screenshots) still live
// in the account's in-memory map. Check that map at unload, even on other pages.
export function useAppReviewUnload(reviewDrafts) {
  useEffect(() => {
    function confirmDiscard(event) {
      for (const session of reviewDrafts.values()) {
        if (!session.drafts?.length && !session.input?.trim() && !session.comment?.trim()) continue;
        event.preventDefault();
        event.returnValue = true;
        return;
      }
    }
    window.addEventListener('beforeunload', confirmDiscard);
    return () => window.removeEventListener('beforeunload', confirmDiscard);
  }, [reviewDrafts]);
}
