// Deterministic seeded PRNG (Mulberry32 + FNV-1a stream derivation)
// Guarantees independent streams for terrain, layout, vegetation, buildings, decoration, gift.

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function createRng(seed) {
  let state = (typeof seed === 'number' ? seed : hashString(String(seed))) >>> 0;
  if (state === 0) state = 0x9e3779b9;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function deriveSeed(baseSeed, streamName) {
  const s = `${baseSeed}::${streamName}`;
  return hashString(s);
}

export function createStreams(baseSeed) {
  const names = ['terrain', 'layout', 'vegetation', 'buildings', 'decoration', 'gift'];
  const streams = {};
  for (const name of names) {
    streams[name] = createRng(deriveSeed(baseSeed, name));
  }
  return streams;
}

export function stableHashObject(obj) {
  const canonical = canonicalize(obj);
  const json = JSON.stringify(canonical);
  // 64-bit FNV-1a hex digest (two independent 32-bit lanes)
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619) >>> 0;
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 2246822519) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function canonicalize(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 10000) / 10000;
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}
