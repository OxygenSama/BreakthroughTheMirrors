'use strict';

// Search providers sometimes ignore quoted phrases or silently replace a proper name.
// Check the actual title and snippet before giving the model a set of sources.
const ignored = new Set(('a an and are for from how in is of on or the to what with by this that ' +
  'p page part unit transcript script answer answers official latest download ' +
  '官方 官网 最新 资料 参考 原文 答案 搜索 查询 下载 修订 版 教材 课本 听力').split(' '));
const segments = new Intl.Segmenter('zh', { granularity: 'word' });
const fold = value => String(value || '').normalize('NFKC').toLowerCase();
const compact = value => fold(value).replace(/[^\p{L}\p{N}]/gu, '');
const unique = array => [...new Set(array.filter(Boolean))];

// A dotted term is not a source restriction on its own. Match an explicit
// instruction before accepting a host, and keep file and product names as text.
const hostPattern = /(?<![\w@./-])(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})(?![\w@-])/gi;
const fileExtension = /\.(?:[cm]?js|jsx|tsx?|py|css|html?|md|txt|docx?|xlsx?|pptx?|csv|json|xml|ya?ml|pdf|zip|gz|rar|jpe?g|png|svg|mp[34]|exe|dll|log|sql)$/i;
const siteOperator = /(?<![\w-])site:\s*(?:https?:\/\/)?([a-z0-9.-]+)(?:\/[^\s)]*)?/gi;
const versionPattern = /(?<![\w.])(?:v(?=\d+\.\d+)|(?!(?:19|20)\d\d\.\d{1,2}\.\d{1,2}\b)(?=\d+\.\d+\.\d+))(\d+(?:\.\d+){1,2}(?:-(?:alpha|beta|rc|pre|preview|canary|nightly|dev|next)[.-]?\d*)?)(?!\w|\.\d)/gi;
const versions = text => unique([...fold(text).matchAll(versionPattern)].map(match => match[1]));

function restrictedDomains(text) {
  const domains = [];
  let end = -1;
  for (const match of text.matchAll(hostPattern)) {
    const host = match[1];
    if (host.length > 253 || fileExtension.test(host)) continue;
    const prefix = text.slice(Math.max(0, match.index - 75), match.index);
    const suffix = text.slice(match.index + match[0].length, match.index + match[0].length + 45);
    const explicit = /(?:\bsite:\s*|(?:只|仅|仅仅|限定|限制|务必|必须|严格)(?:能|可|允许|限|从|于|在|用|使用|查|搜索|引用|参考|采信|依据|根据|采用|以|来自|访问|来源|域名|网站|为|到|的|[:\s]){0,12}|\b(?:only|solely|exclusively|limit(?:ed)?|restrict(?:ed)?)\s+(?:(?:search|use|sources?|cite|according|to|from|on|in|the|at)\s+){0,5})[“"'\x60\s]*$/iu.test(prefix);
    const list = end >= 0 && /^\/?[\s、,和或及与]*(?:(?:or|and)\s*)?$/iu.test(text.slice(end, match.index));
    const trailing = /^\s*(?:的?[^，。；\n]{0,15}为准|(?:sources?\s+)?only\b)/iu.test(suffix);
    if (!explicit && !list && !trailing) continue;
    domains.push(host);
    end = match.index + match[0].length;
  }
  return unique(domains);
}

function searchScope(request) {
  const raw = fold(request);
  const domains = restrictedDomains(raw);
  const requested = versions(raw);
  if (!domains.length && !requested.length) return null;
  // Only take a short product identifier immediately next to the version.
  // Never copy a full question, an attachment or a prior turn into a query.
  const before = String(request).normalize('NFKC').split(versionPattern, 1)[0].replace(/(?:\bversion|版本号?|第)?\s*$/iu, '');
  const name = requested.length && before.match(/(?:^|[\s(（《，。]|\p{Script=Han})([a-z][a-z0-9_.+-]{1,50})$/iu)?.[1];
  const subject = name && !domains.includes(fold(name)) && !/^(?:version|release|of|in|on|for|the|is|was|when|date|site)$/i.test(name) ? name : '';
  const releaseDate = requested.length > 0 && /(?:发布|发售|推出|上线).{0,10}(?:日期|时间|几号|哪天|哪一?日)|(?:何时|什么时候|哪天).{0,12}发布|\brelease date\b|\bwhen\b.{0,80}\breleased\b/iu.test(raw);
  return { domains, versions:requested, subject, releaseDate };
}

function scopedQuery(query, scope) {
  query = normalizeQuery(query);
  if (!scope) return query;
  const { domains, versions:requested, subject, releaseDate } = scope;
  const sites = domains.map(domain => 'site:' + domain).join(' OR ');
  let terms = query;
  if (domains.length) {
    terms = terms.replace(siteOperator, ' ').replace(/\bOR\b/gi, ' ').replace(/\(\s*\)/g, ' ')
      .replace(hostPattern, (token, host) => fileExtension.test(host) ? token : ' ');
  }
  if (subject && !compact(terms).includes(compact(subject))) {
    terms = subject + (releaseDate ? ' release date' : '');
  }
  const supplied = versions(terms);
  if (requested.length && (!supplied.length || supplied.some(v => !requested.includes(v)))) {
    const labels = requested.map(v => /^\d+\.\d+$/.test(v) ? 'v' + v : v);
    terms = terms.replace(versionPattern, ' ') + ' ' + labels.join(' ');
  }
  return normalizeQuery(sites + ' ' + terms);
}

function dates(text) {
  const days = new Set();
  const add = (year, month, day) => {
    const date = new Date(Date.UTC(+year, +month - 1, +day));
    if (date.getUTCMonth() === +month - 1 && date.getUTCDate() === +day) days.add(date.toISOString().slice(0, 10));
  };
  for (const [, year, month, day] of text.matchAll(/(?<!\d)((?:19|20)\d\d)\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/g)) add(year, month, day);
  const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  for (const [, dayFirst, name, dayLast, year] of text.matchAll(/\b(?:(\d{1,2})\s+)?([a-z]{3,9})\.?(?:\s+(\d{1,2}))?,?\s+((?:19|20)\d\d)\b/gi)) {
    if (dayFirst || dayLast) add(year, months.indexOf(name.slice(0, 3).toLowerCase()) + 1, dayFirst || dayLast);
  }
  return days;
}
const sourceDates = source => dates([source.title, source.snippet, source.excerpt].join('\n'));

function normalizeQuery(value) {
  const query = String(value || '').normalize('NFKC').replace(/\s+\+\s+/g, ' ')
    .replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  if (!query) throw Error('请提供要搜索的问题');
  if (query.length > 350) throw Error('请缩短搜索关键词');
  const privateData = /(?:[^\s@]+@[^\s@]+\.[a-z]{2,}\b|(?:^|\D)1[3-9]\d{9}(?!\d)|\b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{10,}|\b(?:bearer\s+|(?:api[_-]?key|access[_-]?token|password|sessionid)\s*[:=]\s*)\S+|https?:\/\/[^\s?#]+[?#]\S+)/iu;
  if (privateData.test(query)) throw Error('检索词可能含个人信息或凭据，请仅使用公开线索');
  return query;
}

function words(value) {
  const tokens = value.replace(/(\p{Script=Han}+)/gu, ' $1 ').match(/[\p{L}\p{N}]+/gu) || [];
  return unique(tokens.flatMap(token => {
    if (!/\p{Script=Han}/u.test(token)) return [token];
    const parts = [...segments.segment(token)].map(item => item.segment).filter(s => s.length > 1);
    return parts.length ? parts : [token];
  }).filter(s => !ignored.has(s) && !/^(?:p?\d+|第[一二三四五六七八九十]+版?)$/.test(s)));
}

function fields(value) {
  const tokens = value.replace(/\p{Script=Han}/gu, ' ');
  const aliases = (tokens.match(/\b[a-z]+(?:[.-][a-z]+)+\b/gi) || []).map(compact);
  return {
    text: compact(value),
    words: new Set([...(tokens.match(/[\p{L}\p{N}]+/gu) || []), ...aliases]),
  };
}

function contains(field, term) {
  return /\p{Script=Han}/u.test(term) ? field.text.includes(term) : field.words.has(term);
}

function identifiers(text) {
  const get = re => unique([...text.matchAll(re)].map(match => match[1]));
  return [
    get(/(?<!\d)((?:19|20)\d{2})(?!\d)/g),
    get(/\bunit\s*(\d+)\b/gi),
    get(/第\s*(\d+)\s*单元/g),
    get(/第\s*([一二三四五六七八九十百\d]+)\s*版/g),
    versions(text),
  ];
}

function sourceKey(address) {
  const url = new URL(address);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

function rank(sources, query, scope) {
  const sites = [];
  const raw = fold(query).replace(siteOperator, (_, domain) => {
    sites.push(domain.replace(/\.$/, ''));
    return ' ';
  });
  const domains = scope?.domains.length ? scope.domains : sites;
  const quoted = unique([...raw.matchAll(/"([^"]+)"|《([^》]+)》/g)].map(m => compact(m[1] || m[2])));
  const names = unique([...raw.matchAll(/[\p{Script=Han}]{2,20}?(?:图书馆|博物馆|大学|出版社|研究院|委员会)(?!英语)/gu)]
    .map(m => m[0].replace(/^(?:请查|搜索|查找|关于|来自)/, '')));
  const groups = unique(raw.split(/[\s"《》,。]+/u).map(compact).filter(s => s.length >= 3));
  const requested = identifiers(raw);
  if (scope?.versions.length) requested[requested.length - 1] = scope.versions;
  const releases = requested.at(-1);
  const terms = releases.length ? raw.replace(versionPattern, ' ') : raw;
  const keys = words(terms).filter(s => !releases.length || !/^(?:release[sd]?|version|changelog|log|date|when|was|正式|发布|日期|时间|版本|日志|公告)$/i.test(s));
  const ranked = new Map();
  for (const source of sources) {
    let url;
    try { url = new URL(source?.url); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
    const host = url.hostname.replace(/\.$/, '');
    if (domains.length && !domains.some(d => host === d || host.endsWith('.' + d))) continue;
    const heading = fold(source.title), snippet = fold(source.snippet);
    const title = fields(heading), body = fields(snippet);
    const has = term => title.text.includes(term) || body.text.includes(term);
    if (scope?.subject && !has(compact(scope.subject))) continue;
    if (!quoted.every(has) || !names.every(has)) continue;
    const visible = identifiers(heading + '\n' + snippet);
    if (releases.length) {
      // Do not accept a generic homepage or a new release which mentions
      // the old version only in its snippet. A version in the URL is useful
      // for result pages whose display title has been truncated.
      const titleVersions = versions(heading), pathVersions = versions(url.pathname);
      if ([titleVersions, pathVersions].some(list => list.length && !list.some(v => releases.includes(v)))) continue;
      if (!releases.some(v => visible.at(-1).includes(v) || pathVersions.includes(v))) continue;
    }
    if (requested.some((set, i) => set.length && visible[i].length && !set.some(id => visible[i].includes(id)))) continue;
    const hits = keys.filter(term => contains(title, term) || contains(body, term));
    if (hits.length < Math.ceil(keys.length * 0.55)) continue;
    const exact = requested.filter((set, i) => set.some(id => visible[i].includes(id))).length;
    const matches = groups.filter(has).length;
    if (!keys.length && !quoted.length && !exact && !matches && !has(compact(raw))) continue;
    const score = hits.length + 2 * hits.filter(term => contains(title, term)).length + 4 * exact + 2 * matches;
    const key = sourceKey(source.url);
    if (!ranked.has(key) || score > ranked.get(key).score) ranked.set(key, { source, score });
  }
  const sorted = [...ranked.values()].sort((a, b) => b.score - a.score);
  return sorted.slice(0, 6).map(entry => entry.source);
}

module.exports = { normalizeQuery, rank, searchScope, scopedQuery, dates, sourceDates };
