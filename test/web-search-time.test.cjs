const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),w=require('../lib/web-search.cjs'),{memoryChatHistory}=require('../lib/chat-history.cjs');
const withCredentials=require('./fixtures/credential-url.cjs');
const xml='<rss><channel><item><title><![CDATA[A & B]]></title><link>https://example.org/a?a=1&amp;b=2</link><description>sample query &lt;summary&gt;</description></item><item><title>bad</title><link>javascript:alert(1)</link></item></channel></rss>';
test('redundant textbooks queries discard dictionary results and use direct links from Chinese search',async()=>{
 const calls=[];
 const result=await w.search('课本 第四版 + Gardening safety checklist + P16',{fetcher:async url=>{
  calls.push(url);
  if(calls.length===1)return new Response('<li class="res-list"><h3><a href="https://example.org/dictionary">Gardening definition</a></h3>');
  if(url.hostname==='cn.bing.com')return new Response(xml);
  return new Response('<li class="res-list"><h3><a href="https://www.so.com/link?m=tracking" data-mdurl="https://example.org/textbook">课本 第四版</a></h3><span data-result-summary>Gardening safety checklist</span>');
 }});
 assert.equal(result.sources.length,1);
 assert.equal(result.sources[0].url,'https://example.org/textbook');
 assert.equal(calls[0].searchParams.get('q'),'课本 第四版 Gardening safety checklist P16');
 assert.equal(calls.at(-1).searchParams.get('q'),'课本 第四版 Gardening safety checklist');
});
test('quoted dialogue searches discard results that match only one phrase and retry with the quotes',async()=>{
 const query='"Willow Library" "north of the lake"';
 const sources=await w.search(query,{fetcher:async url=>{
  assert.equal(url.searchParams.get('q'),query);
  if(url.hostname==='www.so.com')return new Response('');
  const snippet=url.hostname==='cn.bing.com'?'The Willow Library is in New York.':'Willow Library … follow the trail, north of the lake …';
  return new Response('<rss><channel><item><title>Directions</title><link>https://example.org/dialogue</link><description>'+snippet+'</description></item></channel></rss>');
 }});
 assert.deepEqual(sources.sources.map(source=>source.snippet),['Willow Library … follow the trail, north of the lake …']);
});
test('search retrieves real result shape and strips unsafe links',async()=>{let request;const result=await w.search('sample query',{fetcher:async(url,options)=>{request={url,options};return new Response(xml);}});assert.equal(request.url.origin,'https://cn.bing.com');assert.equal(request.url.searchParams.get('q'),'sample query');assert(!request.options.headers.Authorization);assert.equal(result.sources.length,1);assert.equal(result.sources[0].url,'https://example.org/a?a=1&b=2');assert.deepEqual(require('../lib/chat-tools.cjs').sourcesForReply([result],'[页面](https://example.org/a?a=1&b=2)'),result.sources);});
test('empty or failed search is not passed off as success',async()=>{await assert.rejects(w.search('x',{fetcher:async()=>new Response('<html>captcha</html>')}),/未返回可用结果/);await assert.rejects(w.search('x',{fetcher:async()=>new Response('',{status:429})}),/HTTP 429/);});
test('message times persist and old messages do not get invented timestamps',()=>{const source=fs.readFileSync('public/app.js','utf8'),f=source.slice(source.indexOf('function chatTimeMarkup'),source.indexOf('\nfunction syncChatModels'));const ctx=vm.createContext({esc:v=>v});vm.runInContext(f,ctx);assert.equal(vm.runInContext('chatTimeMarkup({})',ctx),'');assert(vm.runInContext('chatTimeMarkup({createdAt:1000,completedAt:2000})',ctx).includes('1970-01-01T00:00:02.000Z'));const history=memoryChatHistory(),threads=[{id:'t',title:'test',messages:[{role:'user',content:'q',createdAt:1000},{role:'assistant',content:'a',createdAt:1200,completedAt:2000}]}];history.save('7',threads);assert.deepEqual(history.load('7'),threads);});
test('source links render as safe clickable links while code and unsafe schemes stay inert',()=>{const {markdown}=require('../public/chat-view.js');const safe=markdown('[来源](https://example.org/?a=1&b=2)');assert(safe.includes('href="https://example.org/?a=1&amp;b=2"'));assert(safe.includes('rel="noopener noreferrer"'));assert(!markdown('[bad](javascript:alert(1))').includes('<a '));assert(!markdown('`[code](https://example.org)`').includes('<a '));});
test('desktop opens only explicitly clicked HTTP sources in the browser',()=>{const source=fs.readFileSync('electron/main.cjs','utf8'),line=source.split('\n').find(l=>l.includes('window.webContents.setWindowOpenHandler'));let handler;const opened=[];vm.runInNewContext(line,{URL,window:{webContents:{setWindowOpenHandler:f=>handler=f}},require:()=>({shell:{openExternal:url=>{opened.push(url);return Promise.resolve();}}}),log:{error:()=>{}}});for(const url of ['https://example.org/a','javascript:alert(1)','file:///C:/test.txt',withCredentials('https://example.org')])assert.equal(handler({url}).action,'deny');assert.deepEqual(opened,['https://example.org/a']);});
