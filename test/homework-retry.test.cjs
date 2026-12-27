const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createHomeworkRunner}=require('../lib/homework-runner.cjs');
function fixture(t,{startFailure=false,lostStart=false,saveFailure=false}={}){
 let clock=100000,state=0,starts=0,answers=0,saves=0,failures=0;
 const p={profile:{id:'7'},epoch:0},item={id:'42:11',courseId:'42',type:5,title:'合成试卷'};
 const settings={homeworkCoursePolicies:{7:{42:{autoStart:'on',generate:'on',submit:'off'}}}};
 const runner=createHomeworkRunner({getPlatform:()=>p,getSettings:()=>settings,now:()=>clock,homework:{scan:async()=>({items:[]})},getAI:()=>({config:{},async answerAssignment(){answers++;if(!startFailure&&!lostStart&&!saveFailure&&failures++<3)throw Error('网络暂时失败');return [{problem_id:'1',result:['A']}];}}),makeExam:()=>({cover:async()=>({result:{status:state}}),async start(){this.beforeStart();if(startFailure&&failures++<3)throw Error('连接失败');starts++;this.startRequested=true;this.onStartRequested?.();state=1;if(lostStart&&failures++===0)throw Error('响应丢失');return {started:true};},timing:async()=>({has_limit:true,time_left:600}),prepare:async()=>({questions:[{id:'1',body:'合成题'}],timing:{has_limit:true,time_left:600}}),async saveAnswers(results){saves++;this.beforeWrite();if(saveFailure&&failures++<2)throw Error('连接失败');return {saved:true,verifiedAnswers:results.length};}})});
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
 assert.equal(runner.status()[0].retryAt,detectedAt+5000);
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
test('lost start response is reconciled without a duplicate start or external classification',async t=>{
 const f=fixture(t,{lostStart:true});await f.runner.requestStart(f.item);assert.equal(f.job.startRequestSent,true);f.advance(5000);await f.runner.pump();assert.equal(f.counts.starts,1);assert.equal(f.job.appStarted,true);assert.equal(f.job.savedVerified,true);
});
test('save retries retain generated results instead of charging for generation again',async t=>{
 const f=fixture(t,{saveFailure:true});await f.runner.requestStart(f.item);await f.runner.pump();for(const ms of [5000,15000]){f.advance(ms);await f.runner.pump();}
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
