import React, { lazy, Suspense } from 'react';

// Presentation only. The server verifies identity and ownership again at submission.
export function canSubmitCreation(uid) {
  return (typeof uid === 'string' || Number.isSafeInteger(uid)) && /^[1-9][0-9]*$/.test(String(uid));
}

const Submit = lazy(() => import('./creation-review').then(m => ({ default: m.PublishButton })));
export function SubmitCreation({uid}) {
  if (!canSubmitCreation(uid)) return null;
  return <Suspense fallback={null}><Submit/></Suspense>;
}
