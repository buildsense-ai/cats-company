export function enterpriseContactUrl(host = window.location.hostname, override = import.meta.env.VITE_PUBLIC_SITE_ORIGIN) {
  const site = /^(?:app\.|www\.)?catsco\.cc$/i.test(host) ? 'https://www.catsco.cc' : 'https://www.catsco.cn';
  const path = '/contact?topic=enterprise&service=business-start&source=pricing';
  if (override) {
    try {
      const url = new URL(override);
      if (url.protocol === 'https:') return url.origin + path;
    } catch {
      // A malformed deployment override should not send people to the app server.
    }
  }
  return site + path;
}
