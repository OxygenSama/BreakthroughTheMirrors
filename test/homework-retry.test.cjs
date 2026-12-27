const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createHomeworkRunner}=require('../lib/homework-runner.cjs');
function fixture(t,{startFailure=false,lostStart=false,saveFailure=false}={}){
 let clock=100000,state=0,starts=0,answers=0,saves=0,failures=0;
 const p={profile:{id:'7'},epoch:0},item={id:'42:11',courseId:'42',type:5,title:'合成试卷'};
 const settings={homeworkCoursePolicies:{7:{42:{autoStart:'on',generate:'on',submit:'off'}}}};
 const runner=createHomeworkRunner({getPlatform:()=>p,getSettings:()=>settings,now:()=>clock,homework:{scan:async()=>({items:[]})},getAI:()=>({config:{},async answerAssignment(){answers++;if(!startFailure&&!lostStart&&!saveFailure&&failures++<3)throw Error('网络暂时失败');return [{problem_id:'1',result:['A']}];}}),makeExam:()=>({cover:async()=>({result:{status:state}}),async start(){this.beforeStart();if(startFailure&&failures++<3)throw Error('连接失败');starts++;this.startRequested=true;this.onStartRequested?.();state=1;if(lostStart&&failures++===0)throw Error('响应丢失');return {started:true};},timing:async()=>({has_limit:true,time_left:600}),prepare:async()=>({questions:[{id:'1',body:'合成题'}],timing:{has_limit:true,time_left:600}}),async saveAnswers(results){saves++;this.beforeWrite();if(saveFailure&&failures++<2)throw Error('连接失败');return {saved:true,verifiedAnswers:results.length};}})});
 t.after(()=>runner.close());return {runner,item,p,get job(){return runner.status()[0];},get counts(){return {starts,answers,saves};},advance(ms){clock+=ms;}};
}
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
