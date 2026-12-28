const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createHomeworkRunner}=require('../lib/homework-runner.cjs');
function fixture(t,{startFailure=false,lostStart=false,saveFailure=false,limit=600}={}){
 let clock=100000,state=0,starts=0,answers=0,saves=0,failures=0;
 const p={profile:{id:'7'},epoch:0},item={id:'42:11',courseId:'42',type:5,title:'合成试卷'};
 const settings={homeworkCoursePolicies:{7:{42:{autoStart:'on',generate:'on',submit:'off'}}}};
 const runner=createHomeworkRunner({getPlatform:()=>p,getSettings:()=>settings,now:()=>clock,homework:{scan:async()=>({items:[]})},getAI:()=>({config:{},async answerAssignment(){answers++;if(!startFailure&&!lostStart&&!saveFailure&&failures++<3)throw Error('网络暂时失败');return [{problem_id:'1',result:['A']}];}}),makeExam:()=>({cover:async()=>({result:{status:state}}),async start(){this.beforeStart();if(startFailure&&failures++<3)throw Error('连接失败');starts++;this.startRequested=true;this.onStartRequested?.();state=1;if(lostStart&&failures++===0)throw Error('响应丢失');return {started:true};},timing:async()=>({has_limit:true,time_left:limit}),prepare:async()=>({questions:[{id:'1',body:'合成题'}],timing:{has_limit:true,time_left:limit}}),async saveAnswers(results){saves++;this.beforeWrite();if(saveFailure&&failures++<2)throw Error('连接失败');return {saved:true,verifiedAnswers:results.length};}})});
 t.after(()=>runner.close());return {runner,item,p,get job(){return runner.status()[0];},get counts(){return {starts,answers,saves};},advance(ms){clock+=ms;}};
}
async function failedDiscovery(t,{lostReceipt=false,refreshScan}={}){
 const login=2_000_000_000_000,platform={profile:{id:'7'},epoch:0};
 const policy={autoStart:'on',generate:'on',submit:'off'},item={id:'42:99',courseId:'42',type:5};
 let clock=login,items=[],first=true;
 const calls=[],policies=[];
 const runner=createHomeworkRunner({
  getPlatform:()=>platform,now:()=>clock,getSettings:()=>({homeworkCoursePolicies:{7:{42:policy}}}),
  homework:{scan:async()=>items.length&&refreshScan?refreshScan():{items}},getAI:()=>({config:{}}),
  persist:jobs=>{if(jobs[0]?.status==='starting')policies.push(jobs[0].policySnapshot);},
  makeExam:()=>({
   async cover(){
    calls.push('cover');
    if(!lostReceipt&&first){first=false;throw Error('临时读取失败');}
    return {result:{status:0}};
   },
   async start(){
    this.beforeStart();calls.push('start');
    if(lostReceipt){this.onStartRequested();throw Error('回执丢失');}
    return {external:true};
   }
  })
 });
 t.after(()=>runner.close());
 await runner.pump();
 const detectedAt=++clock;
 function refresh(props){items=props===null?[]:[{...item,...props}];return runner.observe({items});}
 refresh();
 await runner.pump();
 assert.equal(runner.status()[0][lostReceipt?'receiptCheckAt':'retryAt'],detectedAt+5000);
 if(lostReceipt)assert.equal(runner.status()[0].retryAt,undefined);
 return {runner,policy,item,login,calls,policies,refresh,async tick(elapsed){clock=detectedAt+elapsed;await runner.pump();}};
}

test('an automatic pre-start retry is discarded if a later scan dates the paper before login',async t=>{
 const f=await failedDiscovery(t);
 assert.deepEqual(f.refresh({publishedAt:f.login-1}),[f.item.id]);
 await f.runner.syncCompleted();
 await f.tick(5000);
 f.refresh({});
 await f.tick(60000);
 assert.deepEqual(f.calls,['cover']);
});

test('an automatic pre-start retry follows the latest delay and model from original detection',async t=>{
 const f=await failedDiscovery(t);
 const model='00000000-0000-0000-0000-000000000042';
 Object.assign(f.policy,{autoStart:'20',generate:model,submit:'2min',targetRate:85});
 await f.tick(5000);
 await f.tick(20*60000-1);
 assert.deepEqual(f.calls,['cover']);
 await f.tick(20*60000);
 assert.deepEqual(f.calls,['cover','cover','start']);
 assert.equal(f.policies.at(-1).modelId,model);
 assert.equal(f.policies.at(-1).submitMode,'2min');
 assert.equal(f.policies.at(-1).targetRate,85);
});

test('a list reporting an external start cancels the retry even if the cover still says unopened',async t=>{
 const f=await failedDiscovery(t);
 f.refresh({status:'in-progress'});
 await f.tick(5000);
 f.refresh({});
 await f.tick(60000);
 assert.deepEqual(f.calls,['cover']);
});

test('disabling and re-enabling a course cannot revive an automatic start retry',async t=>{
 const f=await failedDiscovery(t);
 f.policy.autoStart='off';
 await f.tick(1000);
 f.policy.autoStart='on';
 await f.tick(5000);
 await f.tick(60000);
 assert.deepEqual(f.calls,['cover']);
});

test('a lost automatic start receipt only triggers a status check, never a duplicate start',async t=>{
 const f=await failedDiscovery(t,{lostReceipt:true});
 await f.tick(5000);
 await f.tick(60000);
 assert.deepEqual(f.calls,['cover','start','cover']);
 assert.equal(f.runner.status()[0].canRetry,false);
});

test('automatic retries respect a locked, missing, unavailable or newly expired listing',async t=>{
 for(const change of [{locked:true},{canOpen:false},null,{detailsUnavailable:true},{deadline:2_000_000_001_000}]){
  const f=await failedDiscovery(t);
  f.refresh(change);
  await f.tick(5000);
  await f.tick(60000);
  assert.deepEqual(f.calls,['cover']);
 }
});

test('a still eligible discovery retries once when due, with the latest settings',async t=>{
 const f=await failedDiscovery(t);
 f.policy.targetRate=75;
 await f.tick(4999);
 assert.deepEqual(f.calls,['cover']);
 await Promise.all([f.tick(5000),f.tick(5000)]);
 await f.tick(60000);
 assert.deepEqual(f.calls,['cover','cover','start']);
 assert.equal(f.policies.at(-1).targetRate,75);
});

test('a retry due during a background refresh waits for the newer login-time information',async t=>{
 const scan=Promise.withResolvers();
 const f=await failedDiscovery(t,{refreshScan:()=>scan.promise});
 const first=f.tick(60000);
 await f.tick(60001);
 scan.resolve({items:[{...f.item,publishedAt:f.login-1}]});
 await first;
 assert.deepEqual(f.calls,['cover']);
});

test('a failed refresh cannot release a pending start against a stale listing',async t=>{
 const f=await failedDiscovery(t,{refreshScan:()=>{throw Error('无法刷新');}});
 await f.tick(60000);
 await f.tick(60001);
 assert.deepEqual(f.calls,['cover']);
 f.refresh({});
 await f.tick(60002);
 assert.deepEqual(f.calls,['cover','cover','start']);
});

test('generation retries exactly twice, then manual retry resumes the owned job',async t=>{
 const f=fixture(t);await f.runner.requestStart(f.item);await f.runner.pump();assert.equal(f.job.status,'error');assert.equal(f.job.appStarted,true);
 f.advance(4999);await f.runner.pump();assert.equal(f.counts.answers,1);f.advance(1);await f.runner.pump();assert.equal(f.counts.answers,2);
 f.advance(15000);await f.runner.pump();assert.equal(f.counts.answers,3);assert.equal(f.job.retryAt,undefined);f.advance(60000);await f.runner.pump();assert.equal(f.counts.answers,3);
 await f.runner.requestStart(f.item);await f.runner.pump();assert.equal(f.job.savedVerified,true);assert.equal(f.counts.starts,1);assert.equal(f.counts.answers,4);
});
test('a failed pre-start request retries twice and remains manually retryable',async t=>{
 const f=fixture(t,{startFailure:true});await f.runner.requestStart(f.item);for(const ms of [5000,15000]){f.advance(ms);await f.runner.pump();}
 assert.equal(f.counts.starts,0);assert.equal(f.job.autoRetries,2);assert.equal(f.job.canRetry,true);await f.runner.retry(f.item.id);await f.runner.pump();assert.equal(f.counts.starts,1);assert.equal(f.job.savedVerified,true);
});
test('a lost receipt that later confirms a start still needs an explicit takeover',async t=>{
 const f=fixture(t,{lostStart:true});await f.runner.requestStart(f.item);assert.equal(f.job.startRequestSent,true);f.advance(5000);await f.runner.pump();assert.equal(f.counts.starts,1);
 assert.equal(f.job.status,'external');assert.equal(f.job.officialHandoff,true);
 assert.equal(f.job.appStarted,false);assert.equal(f.job.savedVerified,false);
 assert.equal(f.counts.answers,0);
});
test('save retries retain generated results instead of charging for generation again',async t=>{
 const f=fixture(t,{saveFailure:true});await f.runner.requestStart(f.item);await f.runner.pump();for(const ms of [5000,15000]){f.advance(ms);await f.runner.pump();}
 assert.deepEqual(f.counts,{starts:1,answers:1,saves:3});assert.equal(f.job.savedVerified,true);
});
test('saving retained answers remains available in the final ten seconds without a new generation',async t=>{
 const f=fixture(t,{saveFailure:true,limit:27});
 await f.runner.requestStart(f.item);await f.runner.pump();
 for(const ms of [5000,15000]){
  assert.equal(f.job.failureStage,'save');
  assert.equal(f.job.canRetry,true);
  f.advance(ms);await f.runner.pump();
 }
 assert.deepEqual(f.counts,{starts:1,answers:1,saves:3});assert.equal(f.job.savedVerified,true);
});
test('account changes cannot resume or write',async t=>{
 const f=fixture(t);await f.runner.requestStart(f.item);await f.runner.pump();f.p.epoch++;await assert.rejects(f.runner.retry(f.item.id),/登录状态/);f.advance(5000);await f.runner.pump();assert.equal(f.counts.answers,1);
});
test('renderer declares lesson sorting from the real preceding script',()=>{
 const html=fs.readFileSync('public/index.html','utf8'),app=fs.readFileSync('public/app.js','utf8');assert(html.indexOf('/checkin-schedule.js')<html.indexOf('/app.js'));
 const ctx=vm.createContext({});vm.runInContext(fs.readFileSync('public/checkin-schedule.js','utf8'),ctx);ctx.window=ctx;
 const declaration=app.match(/const sortLiveLessons=[^;]+;/)[0];vm.runInContext(declaration,ctx);assert.deepEqual(Array.from(vm.runInContext("sortLiveLessons([{id:'1'},{id:'2'}]).map(x=>x.id)",ctx)),['2','1']);
 assert(!html.includes('policy-scope-hint'));
});

test('cancelling a scheduled retry prevents later work',async t=>{const f=fixture(t);await f.runner.requestStart(f.item);await f.runner.pump();f.runner.cancel(f.item.id);assert.equal(f.job.status,'cancelled');f.advance(60000);await f.runner.pump();assert.equal(f.counts.answers,1);});

async function providerFixture(t,{status=429,headers={},limit=600,failures=1,reply}={}){
 const {AI}=require('../lib/ai.cjs');
 let clock=Date.now(),attempts=0,writes=0,reads=0;
 const platform={profile:{id:'7'},epoch:0};
 const item={id:'42:11',courseId:'42',type:5,title:'合成试卷'};
 const model=new AI(async()=>{
  if(++attempts<=failures)return reply?reply():new Response('upstream detail',{status,headers});
  return Response.json({choices:[{message:{content:JSON.stringify({answers:[{id:'1',answer:['A']}]})}}]});
 });
 model.configure({url:'https://example.invalid/v1',model:'sample'});
 const policy={autoStart:'on',generate:'on',submit:'off'};
 const timing=()=>({has_limit:true,time_left:limit});
 const runner=createHomeworkRunner({getPlatform:()=>platform,getSettings:()=>({homeworkCoursePolicies:{7:{42:policy}}}),
  getAI:()=>model,now:()=>clock,homework:{scan:async()=>({items:[]})},makeExam:()=>({
   async cover(){return {result:{status:0}};},
   async start(){this.beforeStart();this.startRequested=true;this.onStartRequested?.();return {started:true};},
   timing:async()=>timing(),
   async prepare(){reads++;return {questions:[{id:'1',type:1,body:'Pick alpha',options:[{label:'A',key:'A',content:'alpha'},{label:'B',key:'B',content:'beta'}]}],timing:timing()};},
   async saveAnswers(){this.beforeWrite();writes++;return {saved:true,verifiedAnswers:1};}
  })});
 t.after(()=>runner.close());
 await runner.requestStart(item);await runner.pump();
 return {runner,item,policy,get job(){return runner.status()[0];},get attempts(){return attempts;},get reads(){return reads;},
  get writes(){return writes;},get now(){return clock;},async tick(ms){clock+=ms;await runner.pump();}};
}

test('permanent provider rejections wait for manual repair and never invalidate the classroom session',async t=>{
 for(const status of [400,401,402,403,404,405,413,415,422]){
  const f=await providerFixture(t,{status});
  assert.equal(f.job.status,'error');
  assert.match(f.job.message,new RegExp('HTTP '+status));
  assert.doesNotMatch(f.job.message,/upstream detail/);
  assert.equal(f.job.retryAt,undefined);
  await f.tick(30000);
  assert.equal(f.attempts,1);assert.equal(f.writes,0);
  assert.equal(f.job.canRetry,true);
  await f.runner.retry(f.item.id);await f.tick(0);
  assert.equal(f.attempts,2);assert.equal(f.writes,1);
 }
});
test('provider throttling and maintenance respect relative and server-relative absolute retry times',async t=>{
 const date='Fri, 01 Jan 2021 00:00:00 GMT';
 for(const [status,headers,wait] of [
  [429,{},60000],[429,{'Retry-After':'78'},78000],
  [503,{date,'Retry-After':'Fri, 01 Jan 2021 00:01:18 GMT'},78000],
  [429,{'Retry-After':'not a time'},60000],
 ]){
  const f=await providerFixture(t,{status,headers});
  assert.equal(f.job.retryAt,f.now+wait);
  assert.equal(f.job.modelRetryAt,f.now+wait);
  await f.tick(wait-1);assert.equal(f.attempts,1);
  await assert.rejects(f.runner.retry(f.item.id),/稍后重试/);
  await f.tick(1);assert.equal(f.attempts,2);assert.equal(f.writes,1);
  assert.equal(f.job.modelRetryAt,undefined);
 }
});
test('a model retry can be cancelled without discarding the paper or starting another attempt',async t=>{
 const f=await providerFixture(t),at=f.job.retryAt;
 assert.throws(()=>f.runner.cancel(f.item.id,{retryAt:at+1}),/已变化/);
 assert.equal(f.job.retryAt,at);
 f.runner.cancel(f.item.id,{retryAt:at});
 assert.equal(f.job.retryAt,undefined);
 assert.equal(f.job.canRetry,true);
 await assert.rejects(f.runner.retry(f.item.id),/稍后重试/);
 await f.tick(61000);assert.equal(f.attempts,1);
 await f.runner.retry(f.item.id);await f.tick(1);
 assert.equal(f.job.status,'saved');assert.equal(f.writes,1);
 assert.throws(()=>f.runner.cancel(f.item.id,{retryAt:at}),/已变化/);
 assert.equal(f.job.status,'saved');
});
test('short-lived errors still recover but a retry after the usable deadline is not scheduled',async t=>{
 for(const code of [408,425,500,502,503,504]){
  const f=await providerFixture(t,{status:code});
  assert.equal(f.job.retryAt,f.now+5000);
  await f.tick(5000);
  assert.equal(f.writes,1);
 }
 const f=await providerFixture(t,{limit:62});
 assert.equal(f.job.retryAt,undefined);
 assert.equal(f.job.canRetry,false);
 await f.tick(60000);
 await assert.rejects(f.runner.retry(f.item.id),/剩余时间不足/);
 assert.equal(f.reads,1);
 await f.tick(10000);assert.equal(f.attempts,1);assert.equal(f.writes,0);
});

test('incomplete answers and interrupted connections preserve the first error when another generation cannot fit',async t=>{
 for(const reply of [
  ()=>Response.json({choices:[{message:{content:'incomplete'}}]}),
  ()=>{throw Error('offline');}
 ]){
  const f=await providerFixture(t,{reply,limit:15});
  const original=f.job.message;
  assert.equal(f.job.status,'error');assert.doesNotMatch(original,/未请求模型/);
  assert.equal(f.job.retryAt,undefined);
  await f.tick(5000);
  assert.equal(f.reads,1);assert.equal(f.attempts,1);assert.equal(f.writes,0);
  assert.equal(f.job.message,original);assert.equal(f.job.canRetry,false);
  await assert.rejects(f.runner.retry(f.item.id),/剩余时间不足/);
  assert.equal(f.job.message,original);
 }
});

test('a delayed generation retry rechecks the clock before reloading the paper',async t=>{
 const f=await providerFixture(t,{status:503,limit:30});
 assert.equal(f.job.retryAt,f.now+5000);
 const original=f.job.message;
 await f.tick(20000);
 assert.equal(f.reads,1);assert.equal(f.attempts,1);assert.equal(f.writes,0);
 assert.equal(f.job.retryAt,undefined);assert.equal(f.job.message,original);
 assert.equal(f.job.autoRetries,0);assert.equal(f.job.canRetry,false);
});

test('a generation retry can still run with more than ten seconds available',async t=>{
 const f=await providerFixture(t,{reply:()=>Response.json({choices:[]}),limit:16});
 assert.equal(f.job.retryAt,f.now+5000);
 await f.tick(5000);
 assert.equal(f.job.status,'saved');assert.equal(f.attempts,2);assert.equal(f.writes,1);
});

test('the desktop HTTP service cancels only the matching account and scheduled model retry',async t=>{
 const {createServer}=require('../server.cjs');
 const {ExamClient}=require('../lib/exam-client.cjs');
 const {EventEmitter}=require('node:events');
 const {setTimeout:wait}=require('node:timers/promises');
 const owner='7',id='42:7',item={id,courseId:'42',type:5,leafId:'7',resourceId:'8',title:'阅读练习'};
 const platform=Object.assign(new EventEmitter(),{profile:{id:owner},epoch:0,publicLesson:()=>null,cookie:()=>'',logout(){this.profile=null;},requireLogin(){assert.ok(this.profile);}});
 const policy={autoStart:'on',generate:'on',submit:'immediate'};
 const items=[];
 t.mock.method(require('../lib/homework.cjs'),'createHomeworkService',()=>({scan:async()=>({items:structuredClone(items)})}));
 t.mock.method(ExamClient.prototype,'cover',async()=>({result:{status:0}}));
 t.mock.method(ExamClient.prototype,'start',async function(){
  this.beforeStart();this.startRequested=true;this.onStartRequested();return {started:true};
 });
 t.mock.method(ExamClient.prototype,'timing',async()=>({has_limit:true,time_left:600}));
 t.mock.method(ExamClient.prototype,'prepare',async()=>({
  questions:[{id:'1',type:1,body:'Reading',options:[{label:'A',key:'A',content:'one'},{label:'B',key:'B',content:'two'}]}],
  timing:{has_limit:true,time_left:600}
 }));
 const sent=[],nativeFetch=globalThis.fetch;
 let origin;
 t.mock.method(globalThis,'fetch',(target,opts)=>{
  const url=new URL(target);
  if(url.origin===origin)return nativeFetch(target,opts);
  assert.equal(url.href,'https://fixture.invalid/v1/chat/completions');
  sent.push(opts.method);
  return Promise.resolve(new Response('private detail',{status:429,headers:{'Retry-After':'97'}}));
 });
 const app=createServer({platform,port:0,aiOwnerId:owner,aiConfig:{url:'https://fixture.invalid/v1',model:'test'},
  getAutomationSettings:()=>({homeworkCoursePolicies:{7:{42:policy}}})});
 origin=await app.start();
 t.after(()=>new Promise(resolve=>{app.server.close(resolve);app.server.closeAllConnections();}));
 const boot=await nativeFetch(origin+'/api/bootstrap').then(r=>r.json());
 const request=async(path,data,status=200)=>{
  const r=await nativeFetch(origin+'/api/homework'+path,{
   method:data?'POST':'GET',headers:{'X-Local-Token':boot.token,'Content-Type':'application/json'},
   body:data?JSON.stringify(data):undefined
  });
  const json=await r.json();assert.equal(r.status,status,json.error||path);return json;
 };
 await request('?refresh=1');
 items.push({...item,publishedAt:Date.now(),deadline:Date.now()+600000});
 await request('?refresh=1');
 let job;
 for(let i=0;i<100&&!job?.retryAt;i++){
  await wait(50);job=(await request('/jobs?local=1')).jobs.find(x=>x.id===id);
 }
 assert.ok(job?.retryAt>Date.now()+90000,job?.message);
 assert.doesNotMatch(job.message,/private detail/);
 const {retryAt}=job;
 await request('/cancel',{id,owner:'8',retryAt},409);
 await request('/cancel',{id,retryAt},409);
 await request('/cancel',{id,owner,retryAt:retryAt+1},400);
 assert.equal((await request('/jobs?local=1')).jobs[0].retryAt,retryAt);
 const [after]=(await request('/cancel',{id,owner,retryAt})).jobs;
 assert.equal(after.retryAt,undefined);
 assert.equal(after.modelRetryAt,retryAt);
 assert.equal(after.canRetry,true);
 assert.match((await request('/retry',{id,owner},400)).error,/稍后重试/);
 assert.deepEqual(sent,['POST']);
});
