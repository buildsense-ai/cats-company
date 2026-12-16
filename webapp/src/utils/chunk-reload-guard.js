export function isWorkspaceChunkLoadError(error) {
  return error?.name === 'ChunkLoadError'
    || /(?:chunkloaderror|loading chunk|importing a module script failed|dynamically imported module|unable to preload css)/i.test(String(error?.message || error || ''));
}
