export const defaultWorkbenchModules = ['image', 'file', 'app'];
export const workbenchModuleNames = {
  image: '图片',
  file: '文件',
  app: '应用',
  shortcuts: '常用工具',
};

export function workbenchDefinition(value, defaultTitle = '个人工作台') {
  const unique = (items, valid, limit) => Array.isArray(items)
    ? [...new Set(items.filter(valid))].slice(0, limit) : [];
  const hasPrefix = (item, prefixes) => typeof item === 'string' && item.length <= 192
    && prefixes.some(prefix => item.startsWith(prefix));
  return {
    title: typeof value?.title === 'string' ? value.title : defaultTitle,
    bio: typeof value?.bio === 'string' ? value.bio : '',
    layout: value?.layout === 'list' ? 'list' : 'grid',
    hiddenIds: unique(value?.hiddenIds, id => hasPrefix(id, ['file:', 'app:', 'upload:']), 1024),
    modules: Array.isArray(value?.modules) ? unique(value.modules, id => Object.hasOwn(workbenchModuleNames, id), 4)
      : [...defaultWorkbenchModules],
    shortcuts: unique(value?.shortcuts, id => hasPrefix(id, ['app:', 'upload:']), 8),
    favoriteIds: unique(value?.favoriteIds, id => hasPrefix(id, ['file:']), 1024),
  };
}
