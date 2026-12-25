import React, { lazy, Suspense } from 'react';

// Presentation only. The server checks the verified numeric account on every request.
export function reviewPilot(uid) {
  return uid === 1598 || uid === '1598';
}

const Submit = lazy(() => import('./creation-review').then(m => ({ default: m.PublishButton })));
export function PilotSubmit({uid}) {
  if (!reviewPilot(uid)) return null;
  return <Suspense fallback={null}><Submit/></Suspense>;
}
