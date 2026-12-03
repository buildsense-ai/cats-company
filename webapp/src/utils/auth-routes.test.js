import {
  authModeForPathname,
  authPathForMode,
  authenticationRedirectPath,
  isKnowledgeWikiPathname,
  isNameOnboardingPathname,
  nameOnboardingPathForNext,
  isAuthenticationPathname,
  isStaticArtifactAuthPath,
  loginPathForLocation,
  navigateBrowserPath,
  postAuthenticationPathFromSearch,
  shouldMountPwaForPathname,
} from './auth-routes';

test('keeps post-registration naming in a dedicated route and preserves the safe destination', () => {
  expect(isNameOnboardingPathname('/onboarding/name/')).toBe(true);
  expect(isNameOnboardingPathname('/onboarding/name/step-2')).toBe(false);
  expect(nameOnboardingPathForNext()).toBe('/onboarding/name');
  expect(nameOnboardingPathForNext('/e/invite-1?source=email')).toBe(
    '/onboarding/name?next=%2Fe%2Finvite-1%3Fsource%3Demail',
  );
});

test('recognizes the knowledge wiki handoff route without opening other wiki paths', () => {
  expect(isKnowledgeWikiPathname('/wiki/agents/982')).toBe(true);
  expect(isKnowledgeWikiPathname('/wiki/agents/982/')).toBe(true);
  expect(isKnowledgeWikiPathname('/wiki/agents/982/extra')).toBe(false);
  expect(isKnowledgeWikiPathname('/wiki/agents/')).toBe(false);
  expect(isKnowledgeWikiPathname('/wiki/agents')).toBe(false);
  expect(isKnowledgeWikiPathname('/wiki')).toBe(false);
  expect(isKnowledgeWikiPathname('/login')).toBe(false);
});

describe('authentication routes', () => {
  test.each([
    ['/login', 'login'],
    ['/login/', 'login'],
    ['/register', 'register'],
    ['/reset-password', 'reset'],
  ])('maps %s to %s mode', (pathname, mode) => {
    expect(authModeForPathname(pathname)).toBe(mode);
  });

  it('recognizes only the dedicated authentication routes', () => {
    expect(isAuthenticationPathname('/login')).toBe(true);
    expect(isAuthenticationPathname('/register/')).toBe(true);
    expect(isAuthenticationPathname('/reset-password')).toBe(true);
    expect(isAuthenticationPathname('/')).toBe(false);
    expect(isAuthenticationPathname('/e/invite-1')).toBe(false);
  });

  it('keeps PWA behavior off the authentication routes', () => {
    expect(shouldMountPwaForPathname('/login')).toBe(false);
    expect(shouldMountPwaForPathname('/register/')).toBe(false);
    expect(shouldMountPwaForPathname('/reset-password')).toBe(false);
    expect(shouldMountPwaForPathname('/')).toBe(true);
  });

  it('uses stable direct paths for each authentication mode', () => {
    expect(authPathForMode('login')).toBe('/login');
    expect(authPathForMode('register')).toBe('/register');
    expect(authPathForMode('reset')).toBe('/reset-password');
  });

  it('preserves a safe internal return path when redirecting an anonymous visitor', () => {
    expect(loginPathForLocation({
      pathname: '/e/invite-1',
      search: '?source=email',
      hash: '#accept',
    })).toBe('/login?next=%2Fe%2Finvite-1%3Fsource%3Demail%23accept');
  });

  it('does not nest return URLs while an authentication route is already open', () => {
    expect(loginPathForLocation({
      pathname: '/login',
      search: '?next=%2Fe%2Finvite-1',
    })).toBe('/login');
  });

  it('allows only safe non-auth internal post-authentication paths', () => {
    expect(postAuthenticationPathFromSearch('?next=%2Fe%2Finvite-1%3Fsource%3Demail')).toBe('/e/invite-1?source=email');
    expect(postAuthenticationPathFromSearch('?next=https%3A%2F%2Fphishing.example')).toBe('/');
    expect(postAuthenticationPathFromSearch('?next=%2F%2Fphishing.example')).toBe('/');
    expect(postAuthenticationPathFromSearch('?next=%2Flogin')).toBe('/');
    expect(postAuthenticationPathFromSearch('?next=%2Flogin%2Funknown')).toBe('/');
  });

  it('redirects only when the browser route and authentication state disagree', () => {
    expect(authenticationRedirectPath({
      authenticated: false,
      location: { pathname: '/e/invite-1', search: '?source=email' },
    })).toBe('/login?next=%2Fe%2Finvite-1%3Fsource%3Demail');
    expect(authenticationRedirectPath({
      authenticated: false,
      location: { pathname: '/register' },
    })).toBe('');
    expect(authenticationRedirectPath({
      authenticated: true,
      location: { pathname: '/login', search: '?next=%2Fe%2Finvite-1' },
    })).toBe('/e/invite-1');
    expect(authenticationRedirectPath({
      authenticated: true,
      location: { pathname: '/reset-password', search: '?next=https%3A%2F%2Fphishing.example' },
    })).toBe('/');
  });

  it('removes the referral from the post-registration destination while preserving other route state', () => {
    const registrationPath = authenticationRedirectPath({
      location: { pathname: '/', search: '?referral=Invite%2B123&source=shared', hash: '#welcome' },
    });
    const registration = new URL(registrationPath, window.location.origin);
    expect(registration.pathname).toBe('/register');
    expect(registration.searchParams.get('referral')).toBe('Invite+123');
    expect(postAuthenticationPathFromSearch(registration.search)).toBe('/?source=shared#welcome');
    expect(authenticationRedirectPath({ location: { pathname: '/', search: '?referral=%20' } })).toBe('/login?next=%2F%3Freferral%3D%2520');
  });

  it('navigates to authentication paths as well as application paths', () => {
    const initial = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, '', '/login');
    const pushed = navigateBrowserPath('/register?next=%2Fe%2Finvite-1');
    expect(pushed).toBe(true);
    expect(`${window.location.pathname}${window.location.search}`).toBe('/register?next=%2Fe%2Finvite-1');

    navigateBrowserPath('/api/secret');
    expect(window.location.pathname).toBe('/');

    window.history.replaceState(null, '', initial || '/');
  });

  it('recognizes the static artifact handshake as a document navigation', () => {
    expect(isStaticArtifactAuthPath('/artifact-auth.html?app=yunzhun-customer-view')).toBe(true);
    expect(isStaticArtifactAuthPath('/artifact-auth.html')).toBe(true);
    expect(isStaticArtifactAuthPath('/')).toBe(false);
  });

  it('uses a real document navigation for the static artifact handshake', () => {
    const fakeWindow = {
      history: {},
      location: {
        pathname: '/',
        search: '',
        hash: '',
        assign: vi.fn(),
        replace: vi.fn(),
      },
    };
    vi.stubGlobal('window', fakeWindow);

    expect(navigateBrowserPath('/artifact-auth.html?app=yunzhun-customer-view')).toBe(true);
    expect(fakeWindow.location.assign).toHaveBeenCalledWith('/artifact-auth.html?app=yunzhun-customer-view');
    expect(fakeWindow.location.replace).not.toHaveBeenCalled();

    expect(navigateBrowserPath('/artifact-auth.html?app=yunzhun-customer-view', { replace: true })).toBe(true);
    expect(fakeWindow.location.replace).toHaveBeenCalledWith('/artifact-auth.html?app=yunzhun-customer-view');
    vi.unstubAllGlobals();
  });
});
