// Compare the hashed entry files, not /sw.js (the same URL on every release).
// Include CSS so a style-only deployment can still notify an older page.
export function entryVersion(assets) {
  const files = assets.map(asset => typeof asset === 'string' ? asset : asset?.url)
    .map(url => url?.split(/[?#]/, 1)[0].split('/').pop())
    .filter(name => /^index-[\w-]+\.(js|css)$/.test(name));
  return files.some(name => name.endsWith('.js')) ? [...new Set(files)].sort().join('|') : '';
}
