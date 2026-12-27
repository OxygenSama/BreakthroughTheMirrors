const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Platform } = require('../lib/platform.cjs');
const { createServer } = require('../server.cjs');

async function start(t, options) {
  const app = createServer({ port: 0, ...options });
  const address = await app.start();
  t.after(() => new Promise(resolve => {
    app.server.close(resolve);
    app.server.closeAllConnections();
  }));
  const initial = await fetch(address + '/api/bootstrap').then(res => res.json());
  async function api(route, input) {
    const response = await fetch(address + '/api' + route, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { 'X-Local-Token': initial.token, 'Content-Type': 'application/json' },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    return { code: response.status, data: await response.json() };
  }
  return { api };
}

test('larger chat attachments do not raise the size limit for other operations',async t=>{
  const platform = new Platform({fetcher: async () => assert.fail('unexpected platform request')});
  platform.profile = {id:'7'};
  const {api} = await start(t,{platform});
  const data = 'a'.repeat(2*1024*1024+32);
  const threads = [{id:'one',title:'附件',messages:[{role:'user',content:'资料',attachments:[{data}]}]}];
  assert.equal((await api('/ai/chats/save',{owner:'7',threads})).code,200);
  assert.match((await api('/courses/pin',{data})).data.error,/数据过大/);
});

test('legacy danmu requests stay local with an explicit unavailable result',async t=>{
 let outgoing=0;
 const platform=new Platform({fetcher:()=>{outgoing++;throw Error('Unexpected upstream request');}});
 const {api}=await start(t,{platform});
 const result=await api('/classroom/danmu',{content:'test'});
 assert.deepEqual(result,{code:410,data:{error:'暂不可用，请前往官方小程序发送弹幕'}});
 assert.equal(outgoing,0);
});

test('a preview answer stays local and publication reuses its pending and completed generation',async t=>{
 const platform=new Platform({fetcher:async()=>assert.fail('unexpected platform request')});
 platform.profile={id:'88'};
 const problem={id:'9',type:1,body:'Test question',options:[{label:'A',content:'Test answer'}]};
 platform.lesson={id:'19',classroomId:'20',presentationId:'fixture',presentations:[],events:[],problems:[],
  slides:[{id:'slide',cover:'https://qn-scd1.yuketang.cn/example.png',problem}]};
 let submissions=0;
 const answer=platform.answer.bind(platform);
 platform.answer=input=>{submissions++;return answer(input);};
 let calls=0,searches=0,complete,modelStarted;
 const started=new Promise(resolve=>{modelStarted=resolve;});
 const model=http.createServer((req,res)=>{
  req.resume();
  const send=content=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(content)}}]}));};
  if(++calls===1){
   complete=()=>send({queries:['test reference']});
   modelStarted();
  }else send({answers:['A']});
 });
 await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve));
 t.after(()=>{model.closeAllConnections();model.close();});
 const {api}=await start(t,{platform,aiOwnerId:'88',
  aiConfig:{connections:[{id:'fixture',url:'http://127.0.0.1:'+model.address().port+'/v1',model:'fixture'}],activeId:'fixture'},
  getAutomationSettings:()=>({automation:true,courseAIPolicies:{88:{20:{generate:'on',submit:'on'}}}}),
  webSearch:async query=>{
   searches++;
   assert.equal(query,'test reference');
   return {query,sources:[{title:'Fixture reference',url:'https://example.org/reference',snippet:'Test answer'}]};
  },
  slideFetch:async()=>new Response(Buffer.from('AAAA','base64'),{headers:{'Content-Type':'image/png'}})
 });
 assert.equal((await api('/answer',{problemId:'9',result:['A']})).code,400);
 assert.equal((await api('/ai/solve',{problemId:'9',automatic:true})).code,400);
 const manual=api('/ai/solve',{problemId:'9',submit:true});
 assert.equal(await Promise.race([started.then(()=>true),manual.then(()=>false)]),true);
 platform.lesson.problems.push({...problem});
 const automatic=api('/ai/solve',{problemId:'9',automatic:true,submit:true});
 assert.deepEqual((await api('/state')).data.lesson.aiAnswers,[{problemId:'9',pending:true}]);
 complete();
 assert.deepEqual(await automatic,await manual);
 assert.deepEqual((await api('/ai/solve',{problemId:'9'})).data.answers,['A']);
 assert.equal(calls,2);
 assert.equal(searches,1);
 assert.equal(submissions,1);
 assert.deepEqual((await api('/state')).data.lesson.aiAnswers,[{problemId:'9',pending:false,result:{answers:['A'],explanation:'',searchStatus:'found'}}]);
});

test('classroom slide attachments use the current official slide and reject stale deck selections', async t => {
  const platform = new Platform({fetcher: async () => assert.fail('unexpected platform request')});
  platform.profile = { id: '88' };
  platform.lesson = { id: '19', presentationId: 'deck', slides: [{ cover: 'https://yangtse-pri-ups.yuketang.cn/page.png' }] };
  const downloads = [];
  const { api } = await start(t, {
    platform, slideFetch: async (url, options) => {
      downloads.push(url);
      assert.equal(options.redirect, 'error');
      return new Response(Buffer.from('AAAA','base64'), { headers: { 'Content-Type': 'image/png' } });
    },
  });
  const input = { lessonId: '19', presentationId: 'deck', index: 0 };
  assert.equal((await api('/ai/chat-slide', { ...input, presentationId: 'old' })).code, 400);
  assert.deepEqual(downloads, []);
  const image = await api('/ai/chat-slide', { ...input, url: 'https://127.0.0.1:45' });
  assert.equal(image.code, 200);
  assert.equal(image.data.data, 'data:image/png;base64,AAAA');
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /^https:\/\/yangtse-pri-ups\.yuketang\.cn\//);
});
