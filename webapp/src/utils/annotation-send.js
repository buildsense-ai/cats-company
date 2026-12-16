// /api/upload allows a burst, then refills the user bucket at 30 images/min.
// Keep the fast path for small batches. Once throttled, pace just this batch
// so every remaining JPEG doesn't have to be POSTed twice.
const IMAGE_INTERVAL_MS = 2000;
const MAX_RETRIES = 3;
const MAX_WAIT_MS = 10000;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function retryDelay(error) {
  const seconds = Number(error.data?.retry_after_seconds);
  const header = error.retryAfter;
  const headerMs = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  const delay = Math.max(seconds > 0 ? seconds * 1000 : 0, headerMs > 0 ? headerMs : 0);
  return delay || IMAGE_INTERVAL_MS;
}

// Retry only explicit refusals. Recheck the destination after each wait and
// reuse the exact file or message ID. A lost acknowledgement is not a 429.
export async function retryAnnotationRequest(request, assertCurrent) {
  for (let attempt = 0; ; attempt++) {
    assertCurrent();
    try {
      return await request(attempt);
    } catch (error) {
      if (error?.status !== 429 || attempt >= MAX_RETRIES) throw error;
      const delay = retryDelay(error);
      if (delay > MAX_WAIT_MS) throw error;
      await wait(delay);
    }
  }
}

export function createAnnotationUploader(upload) {
  let nextUploadAt = 0;
  return async (file, assertCurrent) => {
    const delay = nextUploadAt - performance.now();
    if (delay > 0) await wait(delay);
    return retryAnnotationRequest(attempt => {
      if (attempt || nextUploadAt) nextUploadAt = performance.now() + IMAGE_INTERVAL_MS;
      return upload(file);
    }, assertCurrent);
  };
}
