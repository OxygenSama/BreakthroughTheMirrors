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
  return {
    text: compact(value),
    words: new Set(value.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu) || []),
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
    get(/\bv(\d+\.\d+(?:\.\d+)?)\b/g),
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

function rank(sources, query) {
  const domains = [];
  const raw = fold(query).replace(/(?:^|\s)site:([a-z0-9.-]+)/g, (_, domain) => {
    domains.push(domain);
    return ' ';
  });
  const quoted = unique([...raw.matchAll(/"([^"]+)"|《([^》]+)》/g)].map(m => compact(m[1] || m[2])));
  const names = unique([...raw.matchAll(/[\p{Script=Han}]{2,20}?(?:图书馆|博物馆|大学|出版社|研究院|委员会)(?!英语)/gu)]
    .map(m => m[0].replace(/^(?:请查|搜索|查找|关于|来自)/, '')));
  const groups = unique(raw.split(/[\s"《》,。]+/u).map(compact).filter(s => s.length >= 3));
  const keys = words(raw);
  const requested = identifiers(raw);
  const ranked = new Map();
  for (const source of sources) {
    const host = new URL(source.url).hostname;
    if (domains.length && !domains.some(d => host === d || host.endsWith('.' + d))) continue;
    const heading = fold(source.title), snippet = fold(source.snippet);
    const title = fields(heading), body = fields(snippet);
    const has = term => title.text.includes(term) || body.text.includes(term);
    if (!quoted.every(has) || !names.every(has)) continue;
    const visible = identifiers(heading + '\n' + snippet);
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

module.exports = { normalizeQuery, rank };
