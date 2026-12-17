import {
  LIQUID_THEME_UNLOCK_STORAGE_KEY,
  THEME_STORAGE_KEY,
  applyDocumentTheme,
  isLiquidTheme,
  isLiquidThemeUnlocked,
  normalizeTheme,
  saveLiquidThemeUnlock,
  syncThemeColor,
  themeColor,
  verifyLiquidThemePassword,
} from './theme-access';

describe('theme access', () => {
  it('normalizes supported themes and rejects unknown stored values', () => {
    expect(normalizeTheme('tide')).toBe('tide');
    expect(themeColor('tide')).toBe('#faf8f2');
    expect(isLiquidTheme('tide')).toBe(false);
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('dark')).toBe('dark');
    expect(normalizeTheme('liquid')).toBe('liquid');
    expect(normalizeTheme('liquid-green')).toBe('liquid-green');
    expect(normalizeTheme('neon')).toBe('dark');
    expect(normalizeTheme(null)).toBe('dark');
    expect(normalizeTheme(undefined)).toBe('dark');
    expect(normalizeTheme('')).toBe('dark');
    expect(isLiquidTheme('liquid')).toBe(true);
    expect(isLiquidTheme('liquid-green')).toBe(true);
    expect(isLiquidTheme('dark')).toBe(false);
  });

  it('matches browser chrome to every supported theme surface', () => {
    expect(themeColor('light')).toBe('#f8f8f8');
    expect(themeColor('dark')).toBe('#0f0f0f');
    expect(themeColor('liquid')).toBe('#f5f7fc');
    expect(themeColor('liquid-green')).toBe('#151718');
    expect(themeColor('neon')).toBe('#0f0f0f');
  });

  it('syncs the browser theme-color metadata', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);

    syncThemeColor('dark');

    expect(meta.content).toBe('#0f0f0f');
    meta.remove();
  });

  it('applies the saved theme before the workspace loads', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);

    expect(applyDocumentTheme('liquid-green')).toBe('liquid-green');
    expect(document.documentElement.dataset.theme).toBe('liquid');
    expect(document.documentElement.dataset.liquidVariant).toBe('green');
    expect(meta.content).toBe('#151718');

    applyDocumentTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.liquidVariant).toBeUndefined();
    expect(meta.content).toBe('#0f0f0f');

    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.liquidVariant;
    meta.remove();
  });

  it('stores the local liquid-theme unlock without storing a password', () => {
    const values = new Map();
    const storage = {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
    };

    expect(isLiquidThemeUnlocked(storage)).toBe(false);
    expect(saveLiquidThemeUnlock(storage)).toBe(true);
    expect(values.get(LIQUID_THEME_UNLOCK_STORAGE_KEY)).toBe('1');
    expect(isLiquidThemeUnlocked(storage)).toBe(true);
  });

  it('preserves the liquid workspace identity when changing between themes', () => {
    expect(applyDocumentTheme('liquid')).toBe('liquid');
    expect(document.documentElement.dataset.theme).toBe('liquid');
    expect(document.documentElement.dataset.liquidVariant).toBeUndefined();
    applyDocumentTheme('liquid-green');
    expect(document.documentElement.dataset.theme).toBe('liquid');
    applyDocumentTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.liquidVariant;
  });

  it('restores access from an already saved liquid theme after a refresh', () => {
    const values = new Map([[THEME_STORAGE_KEY, 'liquid-green']]);
    const storage = {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
    };

    expect(values.has(LIQUID_THEME_UNLOCK_STORAGE_KEY)).toBe(false);
    expect(isLiquidThemeUnlocked(storage)).toBe(true);
    values.set(THEME_STORAGE_KEY, 'light');
    expect(isLiquidThemeUnlocked(storage)).toBe(false);
  });

  it('reports when the browser cannot persist the unlock marker', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('storage blocked');
      },
    };

    expect(saveLiquidThemeUnlock(storage)).toBe(false);
  });

  it('rejects an empty password before using Web Crypto', async () => {
    expect(await verifyLiquidThemePassword('', null)).toBe(false);
  });
});
