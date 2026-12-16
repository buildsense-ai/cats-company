export const REQUEST_FAILURE_KIND = Object.freeze({
  OFFLINE: 'offline',
  UNREACHABLE: 'unreachable',
  TIMEOUT: 'timeout',
  SERVICE_UNAVAILABLE: 'service_unavailable',
  SERVER_ERROR: 'server_error',
  REQUEST_ERROR: 'request_error',
});

export const REQUEST_ERROR_CODE = Object.freeze({
  ABORTED: 'REQUEST_ABORTED',
  NETWORK: 'NETWORK_ERROR',
  TIMEOUT: 'REQUEST_TIMEOUT',
});

// The platform sends seconds in the body. Proxies may also supply a date or
// a number of seconds in Retry-After. Respect the longer of the two hints.
export function retryAfterMs(error) {
  const seconds = Number(error?.data?.retry_after_seconds);
  const header = error?.retryAfter;
  const headerMs = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Math.max(seconds > 0 ? seconds * 1000 : 0, headerMs > 0 ? headerMs : 0);
}

export async function fetchWithRequestError(url, options = {}) {
  const { signal, timeoutMs = 0, ...fetchOptions } = options;
  const controller = new AbortController();
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
  let requestSignal = controller.signal;
  let timedOut = false;
  let timeoutID = null;
  const abortFromCaller = () => controller.abort(signal?.reason);

  // A fetch resolves at headers. Keep caller cancellation connected while
  // the body is being read, without retaining a listener on every request.
  if (signal && typeof AbortSignal.any === 'function') {
    requestSignal = AbortSignal.any([signal, controller.signal]);
  } else if (signal && !hasTimeout) {
    requestSignal = signal;
  } else if (signal?.aborted) {
    abortFromCaller();
  } else if (signal) {
    signal.addEventListener('abort', abortFromCaller, { once: true });
  }
  if (hasTimeout) {
    timeoutID = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  try {
    return await fetch(url, {
      ...fetchOptions,
      signal: requestSignal,
    });
  } catch (cause) {
    if (timedOut) {
      const error = new Error('请求超时，请稍后重试');
      error.code = REQUEST_ERROR_CODE.TIMEOUT;
      error.cause = cause;
      throw error;
    }
    if (signal?.aborted || cause?.name === 'AbortError') {
      const error = new Error('请求已取消');
      error.code = REQUEST_ERROR_CODE.ABORTED;
      error.cause = cause;
      throw error;
    }
    if (cause?.status) throw cause;
    const error = new Error(
      globalThis.navigator?.onLine === false
        ? '当前无网络连接，连接网络后再试'
        : '暂时无法连接服务，请稍后重试',
    );
    error.code = REQUEST_ERROR_CODE.NETWORK;
    error.cause = cause;
    throw error;
  } finally {
    if (timeoutID) clearTimeout(timeoutID);
    if (requestSignal === controller.signal) signal?.removeEventListener('abort', abortFromCaller);
  }
}

const RESOURCE_LOAD_FAILURE_COPY = Object.freeze({
  [REQUEST_FAILURE_KIND.OFFLINE]: {
    previous: () => '当前无网络连接。',
    initial: () => '当前无网络连接，连接网络后再试。',
  },
  [REQUEST_FAILURE_KIND.TIMEOUT]: {
    previous: (resource) => `更新${resource}超时。`,
    initial: (resource) => `获取${resource}超时，请重试。`,
  },
  [REQUEST_FAILURE_KIND.SERVICE_UNAVAILABLE]: {
    previous: () => '服务暂时不可用。',
    initial: (resource) => `服务暂时不可用，暂时无法获取${resource}。`,
  },
  [REQUEST_FAILURE_KIND.UNREACHABLE]: {
    previous: () => '暂时无法连接服务。',
    initial: (resource) => `暂时无法连接服务，无法获取${resource}。`,
  },
  [REQUEST_FAILURE_KIND.SERVER_ERROR]: {
    previous: () => '服务请求失败。',
    initial: (resource) => `服务请求失败，暂时无法获取${resource}。`,
  },
});

const TIMEOUT_CODES = new Set([
  REQUEST_ERROR_CODE.TIMEOUT,
  'LOCAL_REQUEST_TIMEOUT',
]);

const NETWORK_CODES = new Set([
  REQUEST_ERROR_CODE.NETWORK,
  'LOCAL_REQUEST_FAILED',
  'upload_network_error',
]);

export function requestFailureKind(error, online = globalThis.navigator?.onLine) {
  if (TIMEOUT_CODES.has(error?.code) || Number(error?.status) === 408) {
    return REQUEST_FAILURE_KIND.TIMEOUT;
  }
  if (NETWORK_CODES.has(error?.code)) {
    return online === false
      ? REQUEST_FAILURE_KIND.OFFLINE
      : REQUEST_FAILURE_KIND.UNREACHABLE;
  }

  const status = Number(error?.status || 0);
  if ([502, 503, 504].includes(status)) return REQUEST_FAILURE_KIND.SERVICE_UNAVAILABLE;
  if (status >= 500) return REQUEST_FAILURE_KIND.SERVER_ERROR;
  return REQUEST_FAILURE_KIND.REQUEST_ERROR;
}

function formatLoadedAt(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
}

function resourceLoadFailureCopy(kind, resource, hasPreviousResult) {
  const phase = hasPreviousResult ? 'previous' : 'initial';
  const fallback = hasPreviousResult
    ? (name) => `暂时无法更新${name}。`
    : (name) => `暂时无法获取${name}，请重试。`;
  return (RESOURCE_LOAD_FAILURE_COPY[kind]?.[phase] || fallback)(resource);
}

export function describeResourceLoadError(error, resource, options = {}) {
  const { hasPreviousResult = false, loadedAt = 0 } = options;
  const kind = requestFailureKind(error);
  const time = formatLoadedAt(loadedAt);
  const previousData = time
    ? `当前显示 ${time} 加载的${resource}。`
    : `当前显示上次加载的${resource}。`;
  const failure = resourceLoadFailureCopy(kind, resource, hasPreviousResult);

  return hasPreviousResult ? `${failure}${previousData}` : failure;
}
