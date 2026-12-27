'use strict';

const { createHash } = require('node:crypto');
const { RELEASES_URL, parseVersion } = require('./release-check.cjs');

const API = 'https://api.github.com/repos/OxygenSama/BreakthroughTheMirrors/releases';
const MAX_UPDATE_BYTES = 96 * 1024 * 1024;
const MAX_DETAIL_BYTES = 1024 * 1024;
const DOWNLOAD_HOSTS = new Set([
  'release-assets.githubusercontent.com', 'objects.githubusercontent.com',
  'objects-origin.githubusercontent.com', 'github-releases.githubusercontent.com',
]);
const messages = {
  'invalid-version': '更新版本无效', access: '无法访问 GitHub 发布文件',
  'rate-limit': 'GitHub 发布下载已限流', timeout: '下载更新超时', aborted: '已取消下载',
  redirect: '更新文件下载地址无效', network: '暂时无法连接 GitHub 发布服务',
  response: 'GitHub 发布信息无效', asset: '更新文件信息无效', integrity: '更新文件校验失败',
};

class DownloadError extends Error {
  constructor(code, retryAt) {
    super(messages[code]);
    this.code = code;
    if (retryAt !== undefined) this.retryAt = retryAt;
  }
}

function updateAssetName(version) {
  const parsed = parseVersion(version);
  if (!parsed || version !== parsed.version) throw new DownloadError('invalid-version');
  return 'BreakthroughTheMirrors-' + version + '-win-x64.pjupdate';
}

function retryTime(headers) {
  const now = Date.now();
  const retry = headers.get('retry-after')?.trim();
  const at = /^\d+$/.test(retry ?? '') ? now + Number(retry) * 1000 : Date.parse(retry ?? '');
  if (Number.isSafeInteger(at) && at > now) return at;
  const reset = headers.get('x-ratelimit-reset')?.trim();
  const resetAt = /^\d+$/.test(reset ?? '') ? Number(reset) * 1000 : 0;
  return Number.isSafeInteger(resetAt) && resetAt > now ? resetAt : now + 60000;
}

function discard(stream) {
  try { stream?.cancel().catch(() => {}); } catch {}
}

function assetRedirect(location) {
  let url;
  try { url = new URL(location); } catch { throw new DownloadError('redirect'); }
  if (url.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(url.hostname) ||
      url.port || url.username || url.password || url.hash) throw new DownloadError('redirect');
  return url.href;
}

async function request(url, binary, { token, fetcher, signal, refresh }) {
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted();
    // Build fresh headers on every hop. Signed CDN URLs need no API credentials.
    const headers = {
      Accept: binary ? 'application/octet-stream' : 'application/vnd.github+json',
      'User-Agent': 'BreakthroughTheMirrors', 'Accept-Encoding': 'identity',
    };
    if (!hop) {
      headers['X-GitHub-Api-Version'] = '2026-03-10';
      if (token) headers.Authorization = 'Bearer ' + token;
    }
    refresh();
    const response = await fetcher(url, {
      method: 'GET', headers, signal, redirect: 'manual', credentials: 'omit',
      referrerPolicy: 'no-referrer', cache: 'no-store',
    });
    const { status } = response;
    const slipped = response.redirected || response.type === 'opaqueredirect' ||
      (response.url && response.url !== url);
    if (!signal.aborted && !slipped && status === 200) return response;
    discard(response.body);
    signal.throwIfAborted();
    if (slipped) throw new DownloadError('redirect');
    if (status === 302 && binary && hop < 2) {
      url = assetRedirect(response.headers.get('location'));
      continue;
    }
    if (status >= 300 && status < 400) throw new DownloadError('redirect');
    if (status === 429 || status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' ||
        response.headers.has('retry-after'))) throw new DownloadError('rate-limit', retryTime(response.headers));
    if (!hop && [401, 403, 404].includes(status)) throw new DownloadError('access');
    throw new DownloadError(status >= 500 ? 'network' : binary ? 'asset' : 'response');
  }
}

async function readBody(response, { signal, refresh, onProgress }, asset) {
  const limit = asset ? asset.size : MAX_DETAIL_BYTES;
  const invalid = asset ? 'integrity' : 'response';
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (!response.body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit ||
      (asset && Number(length) !== limit))) || (asset && encoding && encoding !== 'identity')) {
    discard(response.body);
    throw new DownloadError(invalid);
  }
  const reader = response.body.getReader();
  const cancel = () => discard(reader);
  signal.addEventListener('abort', cancel, { once: true });
  let size = 0, complete = false;
  try {
    signal.throwIfAborted();
    const bytes = Buffer.alloc(limit);
    const hash = asset && createHash('sha256');
    let reported = -1;
    for (;;) {
      refresh();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) { complete = true; break; }
      if (!(value instanceof Uint8Array) || !value.length || size + value.length > limit) throw new DownloadError(invalid);
      bytes.set(value, size);
      hash?.update(bytes.subarray(size, size + value.length));
      size += value.length;
      // Keep tiny network chunks from flooding the desktop IPC channel.
      const percent = Math.floor(100 * size / limit);
      if (asset && percent > reported && size < limit) {
        reported = percent;
        onProgress?.({ done: size, total: limit });
      }
      signal.throwIfAborted();
    }
    if (!asset) return bytes.subarray(0, size);
    if (size !== limit || hash.digest('hex') !== asset.digest.slice(7)) throw new DownloadError('integrity');
    onProgress?.({ done: size, total: limit });
    return bytes;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!complete) cancel();
    reader.releaseLock();
  }
}

async function download(tag, name, options) {
  const response = await request(API + '/tags/' + tag, false, options);
  const bytes = await readBody(response, options);
  let release;
  try { release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new DownloadError('response'); }
  if (release?.draft !== false || release.prerelease !== false ||
      release.tag_name !== tag || !Array.isArray(release.assets)) throw new DownloadError('response');
  const matches = release.assets.filter(asset => asset?.name === name);
  if (!matches.length) return null;
  const [asset] = matches;
  if (matches.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) || asset.id <= 0 ||
      !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_UPDATE_BYTES) throw new DownloadError('asset');
  if (typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) throw new DownloadError('integrity');
  const file = await request(API + '/assets/' + asset.id, true, options);
  return readBody(file, options, asset);
}

async function downloadUpdate({ version, url, token = '', fetcher = globalThis.fetch, signal, onProgress } = {}) {
  const name = updateAssetName(version);
  const prefix = RELEASES_URL + '/tag/';
  if (url !== prefix + version && url !== prefix + 'v' + version) throw new DownloadError('response');
  if (signal?.aborted) throw new DownloadError('aborted');
  if (typeof token !== 'string' || /[^A-Za-z0-9_-]/.test(token) || token.length > 512) throw new DownloadError('access');

  const timeout = new AbortController();
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const deadline = setTimeout(() => timeout.abort(), 5 * 60 * 1000);
  let idle, abort;
  const refresh = () => {
    clearTimeout(idle);
    idle = setTimeout(() => timeout.abort(), 30000);
  };
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(new DownloadError(signal?.aborted ? 'aborted' : 'timeout'));
    combined.addEventListener('abort', abort, { once: true });
  });
  try {
    const options = { token, fetcher, signal: combined, refresh, onProgress };
    return await Promise.race([download(url.slice(prefix.length), name, options), cancelled]);
  } catch (error) {
    if (signal?.aborted) throw new DownloadError('aborted');
    if (timeout.signal.aborted) throw new DownloadError('timeout');
    if (error instanceof DownloadError) throw error;
    throw new DownloadError('network');
  } finally {
    clearTimeout(idle);
    clearTimeout(deadline);
    combined.removeEventListener('abort', abort);
  }
}

module.exports = { downloadUpdate, updateAssetName, MAX_UPDATE_BYTES };
