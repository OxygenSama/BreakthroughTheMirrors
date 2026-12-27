const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),{createHomeworkRunner}=require('../lib/homework-runner.cjs');
test('restored tasks stay untouched until the user explicitly opens their details',async t=>{
 let reads=0,writes=0;
 const platform={profile:{id:'7'},epoch:1};
 const initial=['error','review'].map((status,i)=>({
  owner:'7',epoch:1,item:{id:'42:'+i,courseId:'42',type:5},manual:true,status,appStarted:true,
  mode:'exam-owned-v2',savedVerified:status==='review',results:status==='review'?[{problem_id:'1',result:['A']}]:[],
  submitAt:1,reviewNonce:'old'
 }));
 const r=createHomeworkRunner({getPlatform:()=>platform,getSettings:()=>({}),initial,now:()=>100000,
  makeExam:()=>({cover:async()=>{reads++;return {result:{status:2}};},saveAnswers:async()=>writes++,submitSaved:async()=>writes++})
 });
 t.after(()=>r.close());
 await r.pump();await r.syncCompleted();
 assert.equal(reads,0);
 assert.deepEqual(r.status().map(job=>job.status),['error','saved']);
 for(const {item}of initial)assert.equal((await r.preview(item)).status,'submitted');
 assert(r.status().every(j=>j.status==='submitted'&&!j.submitAt&&!j.reviewNonce));
 assert.equal(reads,2);assert.equal(writes,0);
 await r.syncCompleted();assert.equal(reads,2);
});
test('background completion checks still refresh new tasks started in this login',async t=>{
 const platform={profile:{id:'7'},epoch:1},item={id:'42:8',courseId:'42',type:5};
 let reads=0;
 const r=createHomeworkRunner({getPlatform:()=>platform,getSettings:()=>({}),now:()=>100000,
  makeExam:()=>({cover:async()=>({result:{status:++reads===1?1:2}})})
 });
 t.after(()=>r.close());
 assert.equal((await r.requestStart(item,{interactive:true})).status,'external');
 await Promise.all([r.syncCompleted(),r.syncCompleted()]);
 assert.equal(r.status()[0].status,'submitted');assert.equal(reads,2);
});
test('failed reads and account switches never imply completion',async t=>{
 let release;
 const p={profile:{id:'7'},epoch:0},item={id:'1',type:5};
 const r=createHomeworkRunner({getPlatform:()=>p,getSettings:()=>({}),initial:[{owner:'7',epoch:0,item,status:'error'}],
  makeExam:()=>({cover:()=>new Promise(resolve=>release=resolve)})});
 t.after(()=>r.close());
 const work=r.preview(item);p.profile={id:'8'};p.epoch++;release({result:{status:2}});
 await assert.rejects(work,/账号已切换/);
 assert.deepEqual(r.status(),[]);p.profile={id:'7'};assert.equal(r.status()[0].status,'error');
});
test('each pending assignment has one row and active jobs survive a partial scan',()=>{
 const source=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
 const nodes=new Map;
 const node=key=>{
  if(!nodes.has(key))nodes.set(key,{
   dataset:{},classList:{add(){}},contains:()=>false,querySelector:node,querySelectorAll:()=>[],getClientRects:()=>[{}]
  });
  return nodes.get(key);
 };
 const items=[{id:'1',type:5,title:'第一份',courseName:'英语',kind:'课后作业'}];
 const jobs=[{id:'1',status:'waiting',answered:5,total:5,listening:true,submitAt:Date.now()+90000},{id:'2',status:'answering',appStarted:true,title:'第二份'},{id:'3',status:'error',title:'旧失败'}];
 const c={$:node,$$:()=>[],state:{profile:{id:'7'}},settings:{homeworkSort:'latest'},homeworkMode:'pending',homeworkCache:items,
  homeworkScan:{},homeworkHistory:[{...items[0],id:'4',title:'已完成条目',statusLabel:'已交卷',score:0}],homeworkHistoryScan:{},homeworkHistoryPage:1,homeworkHistoryPageSize:3,getComputedStyle:()=>({getPropertyValue:()=>"4"}),homeworkJobs:jobs,esc:String,window:{}};
 c.document={activeElement:null};
 c.homeworkHistory[0].completed=true;
 vm.createContext(c);
 vm.runInContext(source.slice(source.indexOf('const historyPageSize='),source.indexOf('function viewingHomeworkHistory()')),c);
 c.renderHomework();
 const box=node('#homework-list');
 assert.equal(box.innerHTML.match(/data-homework-id=/g).length,2);
 assert.equal(box.innerHTML.match(/data-tone="answering">作答中/g).length,2);
 assert.match(box.innerHTML,/等待提交中 .*data-homework-countdown/);
 assert.match(box.innerHTML,/模型生成答案中…/);
 assert.match(box.innerHTML,/>5 题</);
 assert.equal(box.innerHTML.match(/>作业详情</g).length,2);
 assert.doesNotMatch(box.innerHTML,/旧失败|最近生成|听力作业|课后作业/);
 assert.equal(node('#homework-ai-slot').inert,false);
 c.homeworkMode='history';
 c.renderHomework();
 assert.doesNotMatch(box.innerHTML,/第一份|第二份|听力作业|课后作业|查看答案/);
 assert.match(box.innerHTML,/已完成条目/);
 assert.match(box.innerHTML,/已交卷/);
 assert.match(box.innerHTML,/作业详情/);
 assert.equal(node('#homework-ai-slot').inert,true);
});
