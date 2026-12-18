import React, { lazy, Suspense } from 'react';

// Local boundaries keep the conversation mounted while theme assets load.
function component(name) {
  const View = lazy(() => import('./tide-entry').then(group => ({default: group[name]})));
  function ThemePart(props) {
    return <Suspense fallback={null}><View {...props}/></Suspense>;
  }
  ThemePart.displayName = name;
  return ThemePart;
}

export const TideAccount = component('TideAccount');
export const TideGreeting = component('TideGreeting');
export const TideRail = component('TideRail');
export const TideBrand = component('TideBrand');
export const TideSky = component('TideSky');
export const JournalFields = component('JournalFields');
export const AndroidPass = component('AndroidPass');
export const TideDevices = component('TideDevices');
export const TidePass = component('TidePass');
export const TideInvite = component('TideInvite');
export const TideMove = component('TideMove');
export const TideFolders = component('TideFolders');
