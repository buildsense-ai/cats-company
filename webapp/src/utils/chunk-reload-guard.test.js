import { expect, it } from 'vitest';
import { isWorkspaceChunkLoadError } from './chunk-reload-guard';

it.each([
  Object.assign(new Error('assets/feature.js'), { name: 'ChunkLoadError' }),
  new TypeError('Importing a module script failed.'),
  new TypeError('error loading dynamically imported module: /assets/feature.js'),
  new Error('Unable to preload CSS for /assets/feature.css'),
])('recognizes a failed lazy feature: %s', error => {
  expect(isWorkspaceChunkLoadError(error)).toBe(true);
});

it.each([null, new TypeError('Failed to fetch'), new Error('render failed')])(
  'does not classify generic network or render failures as missing modules: %s',
  error => expect(isWorkspaceChunkLoadError(error)).toBe(false),
);
