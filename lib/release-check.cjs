const RELEASES_URL = 'https://github.com/OxygenSama/BreakthroughTheMirrors/releases';
const API_URL = 'https://api.github.com/repos/OxygenSama/BreakthroughTheMirrors/releases';
const PAGE_SIZE = 30;
const MAX_PAGES = 3;
const MAX_PAGE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 8000;
const messages = {
  'invalid-version': '当前版本格式无效',
  access: '无法访问 GitHub 发布记录，请检查仓库访问权限',
  'rate-limit': 'GitHub 发布查询已限流',
  timeout: 'GitHub 发布查询超时',
  aborted: 'GitHub 发布查询已取消',
  redirect: 'GitHub 发布查询返回了重定向',
  network: '暂时无法连接 GitHub 发布服务',
  response: 'GitHub 发布查询返回了无效数据',
  incomplete: '未能核对完整的 GitHub 发布记录',
};

class ReleaseCheckError extends Error {
  constructor(code, retryAt) {
    super(messages[code]);
    this.code = code;
    if (retryAt !== undefined) this.retryAt = retryAt;
  }
}

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  if (!match || match[0] !== value) return null;
  const [major, minor, patch] = match.slice(1).map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  return { version: value.replace(/^v/, ''), major, minor, patch };
}

function compareVersion(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function publicationTime(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function releaseCandidate(release, current) {
  if (release?.draft !== false || release.prerelease !== false) return null;
  const tag = release.tag_name;
  const parsed = parseVersion(tag);
  if (!parsed || compareVersion(parsed, current) <= 0) return null;
  const time = publicationTime(release.published_at);
  return time === null ? null : { parsed, tag, time };
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : 0;
}

function retryTime(headers, receivedAt = Date.now()) {
  // Delay values start at receipt. For absolute deadlines, the response date
  // avoids shortening the wait when the desktop clock runs ahead of GitHub.
  const reference = timestamp(Date.parse(headers.get('date') || '')) || receivedAt;
  const relative = target => timestamp(target) ? timestamp(receivedAt + (target - reference)) : 0;
  const retry = headers.get('retry-after')?.trim();
  const retryAt = /^\d+$/.test(retry ?? '')
    ? timestamp(receivedAt + Number(retry) * 1000) : relative(Date.parse(retry ?? ''));
  if (retryAt > receivedAt) return retryAt;
  const reset = headers.get('x-ratelimit-reset')?.trim();
  const resetAt = /^\d+$/.test(reset ?? '') ? relative(Number(reset) * 1000) : 0;
  return resetAt > receivedAt ? resetAt : receivedAt + 60000;
}

function discard(stream) {
  try { stream?.cancel().catch(() => {}); } catch {}
}

async function readReleasePage(response, signal) {
  const declaredSize = response.headers.get('content-length');
  if (Number(declaredSize) > MAX_PAGE_BYTES || !response.body) {
    discard(response.body);
    throw new ReleaseCheckError('response');
  }
  const reader = response.body.getReader();
  const cancel = () => discard(reader);
  signal.addEventListener('abort', cancel, { once: true });
  const chunks = [];
  let size = 0, complete = false;
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) { complete = true; break; }
      if (!value.byteLength) throw new ReleaseCheckError('response');
      size += value.byteLength;
      if (size > MAX_PAGE_BYTES) throw new ReleaseCheckError('response');
      chunks.push(value);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
    const rows = JSON.parse(text);
    if (!Array.isArray(rows) || rows.length > PAGE_SIZE) throw new ReleaseCheckError('response');
    return rows;
  } catch {
    throw new ReleaseCheckError('response');
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}

async function fetchPage(page, fetcher, headers, signal, clock) {
  signal.throwIfAborted();
  const url = API_URL + '?per_page=' + PAGE_SIZE + '&page=' + page;
  const response = await fetcher(url, { method: 'GET', headers, signal, redirect: 'manual', credentials: 'omit' });
  if (signal.aborted) {
    discard(response.body);
    signal.throwIfAborted();
  }
  const status = response.status;
  if (response.redirected || response.type === 'opaqueredirect' || status >= 300 && status < 400 ||
      response.url && response.url !== url) {
    discard(response.body);
    throw new ReleaseCheckError('redirect');
  }
  if (status !== 200) {
    discard(response.body);
    if (status === 429 || status === 403 && (
      response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')
    )) throw new ReleaseCheckError('rate-limit', retryTime(response.headers, clock()));
    if (status === 503 && response.headers.has('retry-after'))
      throw new ReleaseCheckError('network', retryTime(response.headers, clock()));
    if ([401, 403, 404].includes(status)) throw new ReleaseCheckError('access');
    throw new ReleaseCheckError(status >= 500 ? 'network' : 'response');
  }
  const rows = await readReleasePage(response, signal);
  // Honor the existence of a next page without making requests to links supplied by a response.
  const hasNext = /;\s*rel\s*=\s*(?:"next"|next)(?=\s*(?:[,;]|$))/i.test(response.headers.get('link') || '');
  return { rows, hasNext };
}

async function findRelease(current, fetcher, headers, signal, clock) {
  let best = null, hasNext = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await fetchPage(page, fetcher, headers, signal, clock);
    hasNext = result.hasNext;
    for (const row of result.rows) {
      const candidate = releaseCandidate(row, current);
      if (!candidate) continue;
      const order = best ? compareVersion(candidate.parsed, best.parsed) : 1;
      if (order > 0 || order === 0 && (candidate.time > best.time ||
          candidate.time === best.time && candidate.tag < best.tag)) best = candidate;
    }
    if (!hasNext) break;
  }
  if (!best) {
    if (hasNext) throw new ReleaseCheckError('incomplete');
    return null;
  }
  return {
    version: best.parsed.version,
    url: RELEASES_URL + '/tag/' + encodeURIComponent(best.tag),
    publishedAt: new Date(best.time).toISOString(),
  };
}

async function checkRelease({ currentVersion, fetcher = globalThis.fetch, token = '', signal,
  now, clock = now === undefined ? Date.now : () => now } = {}) {
  const current = parseVersion(currentVersion);
  if (!current) throw new ReleaseCheckError('invalid-version');
  if (signal?.aborted) throw new ReleaseCheckError('aborted');
  if (typeof token !== 'string' || /\s/.test(token)) throw new ReleaseCheckError('access');
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2026-03-10',
    'User-Agent': 'BreakthroughTheMirrors',
  };
  if (token) headers.Authorization = 'Bearer ' + token;

  const timeout = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(new ReleaseCheckError(signal?.aborted ? 'aborted' : 'timeout'));
    requestSignal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([findRelease(current, fetcher, headers, requestSignal, clock), cancelled]);
  } catch (error) {
    if (signal?.aborted) throw new ReleaseCheckError('aborted');
    if (timeout.signal.aborted) throw new ReleaseCheckError('timeout');
    if (error instanceof ReleaseCheckError) throw error;
    throw new ReleaseCheckError('network');
  } finally {
    clearTimeout(timer);
    requestSignal.removeEventListener('abort', abort);
  }
}

module.exports = { RELEASES_URL, API_URL, checkRelease, parseVersion, compareVersion, publicationTime, retryTime, timestamp };
