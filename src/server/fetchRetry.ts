export interface FetchRetryOptions {
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
}

function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  if (name === 'TimeoutError' || name === 'AbortError' || name === 'TypeError') {
    return true;
  }
  const msg = 'message' in err ? String((err as { message?: unknown }).message) : '';
  return /timeout|aborted|network|econnreset|etimedout|enotfound|fetch failed/i.test(msg);
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: FetchRetryOptions = {}
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const retries = Math.max(0, options.retries ?? 2);
  const retryDelayMs = options.retryDelayMs ?? 800;
  const fetchFn = options.fetchImpl ?? fetch;

  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (init.signal?.aborted) {
      throw init.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;

    try {
      const res = await fetchFn(url, {
        ...init,
        signal,
      });

      if (isRetryableStatus(res.status) && attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
        continue;
      }

      return res;
    } catch (err) {
      lastErr = err;
      if (init.signal?.aborted) {
        throw err;
      }
      if (!isRetryableError(err) || attempt >= retries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
    }
  }

  throw lastErr ?? new Error(`Failed to fetch ${url}`);
}
