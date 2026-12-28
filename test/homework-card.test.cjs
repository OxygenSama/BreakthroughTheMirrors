const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end));
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,character=>({
 '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
})[character]);

function cardContext(){
 const context=vm.createContext({
  Date:class extends Date{static now(){return 20000;}},
  esc:escapeHtml,
  homeworkProgressStates:new Set(['checking','starting','queued','preparing','answering','saving','submitting']),
  activeHomeworkStates:new Set(['checking','starting','queued','preparing','answering','saving','waiting','submitting']),
  homeworkDate:()=>"2026-12-27 18:00"
 });
 vm.runInContext(section('function homeworkDetailsButton(','function renderHomework('),context);
 vm.runInContext(section('function homeworkPrimaryAction(','function paperActions('),context);
 return context;
}

test('homework card uses the five states and only offers takeover for a paper already in progress elsewhere',()=>{
 const ui=cardContext(),item={id:'7:23',title:'练习 <甲>',courseName:'科目',type:5};
 const outcomes=[
  [{...item,publishedAt:30000},null,'not-started','未开始'],
  [{...item,publishedAt:15000},null,'published','进行中'],
  [{...item,status:'in-progress'},null,'answering','作答中'],
  [item,{status:'saved',savedVerified:true},'success','成功'],
  [item,{status:'error'},'error','失败']
 ];
 for(const [homework,job,tone,label] of outcomes){
  const html=ui.pendingHomeworkMarkup(homework,job);
  assert.match(html,new RegExp('data-tone="'+tone+'">'+label));
  assert.match(html,/练习 &lt;甲&gt;/);
  const available=!ui.homeworkNotOpen(homework);
  assert.equal(html.includes('data-homework-official="7:23">官方页面'),available);
  assert.equal((html.match(/<button\b/g)||[]).length,(available?2:1)+Number(homework.status==='in-progress'));
  if(homework.status==='in-progress')assert.match(html,/class="primary" [^>]*data-homework-adopt="7:23">接管答题/);
  assert.match(html,/>作业详情<\/button>/);
 }
 assert.match(ui.pendingHomeworkMarkup({...item,type:6},{status:'ready',hasAnswers:true}),/参考答案已生成/);
 assert.match(ui.pendingHomeworkMarkup(item,{status:'platform',submissionIssue:'deadline',appStarted:true}),/data-tone="error"/);
 assert.match(ui.pendingHomeworkMarkup(item,{status:'saved',submissionIssue:'deadline',savedVerified:true,appStarted:true}),/请手动交卷/);
 assert.match(ui.pendingHomeworkMarkup(item,{status:'platform',submissionIssue:'uncertain'}),/交卷待核对/);
});

test('known question counts and live stages render independently of the countdown clock',()=>{
 const ui=cardContext(),item={id:'abc',title:'练习'};
 assert.doesNotMatch(ui.pendingHomeworkMarkup(item),/homework-question-count/);
 assert.match(ui.pendingHomeworkMarkup({...item,questionCount:14},{total:9}),/>14 题</);
 assert.match(ui.pendingHomeworkMarkup(item,{status:'answering',activityStage:'deploy',total:9}),/ai-breathing">部署听力模型中…/);
 const waiting=ui.pendingHomeworkMarkup(item,{status:'waiting',submitAt:23000});
 assert.match(waiting,/等待提交中 <span data-homework-countdown="23000">3 秒/);
 assert.doesNotMatch(waiting,/ai-breathing|…/);
});

test('preview and external start states keep automatic actions separate',()=>{
 const ui=cardContext(),item={id:'7:23',type:5,status:'pending'};
 assert.equal(ui.homeworkPrimaryAction(item,null).route,'generate');
 assert.equal(ui.canTakeOver(item,{status:'external'}),true);
 assert.equal(ui.canTakeOver({...item,locked:true},{status:'external'}),false);
 assert.equal(ui.canTakeOver({...item,status:'in-progress'},{appStarted:true,interactive:true}),false);
 assert.equal(ui.canTakeOver({...item,status:'in-progress'},{submissionIssue:'uncertain'}),false);
 assert.equal(ui.canTakeOver({...item,status:'in-progress'},{status:'waiting'}),false);
 assert.equal(ui.homeworkManualAction(item,null),'开始手动答题');
 const missing={status:'error',startUnconfirmed:true,canRetry:true};
 assert.equal(ui.homeworkPrimaryAction(item,missing).label,'刷新状态');
 assert.equal(ui.homeworkPrimaryAction(item,missing).route,'retry');
 assert.equal(ui.homeworkManualAction(item,missing),'在雨课堂核对');
 assert.equal(ui.homeworkPrimaryAction(item,{...missing,status:'platform',canRetry:false}),null);
 assert.equal(ui.homeworkPrimaryAction(item,missing,{previewStatus:'in-progress'}),null);
 assert.equal(ui.homeworkPrimaryAction(item,null,{previewStatus:'in-progress'}),null);
 assert.equal(ui.homeworkPrimaryAction(item,{status:'external',canRetry:true}),null);
 assert.equal(ui.homeworkManualAction(item,{status:'external'}),'继续手动答题');
 assert.equal(ui.homeworkPrimaryAction({...item,locked:true},null),null);
 assert.equal(ui.homeworkManualAction({...item,locked:true},null),null);
});

test('a failed start changes to explicit management only when a later receipt confirms it',async()=>{
 const ui=cardContext();
 const item={id:'7:24',type:5,title:'试卷',status:'pending',officialAction:'start'};
 const failure={id:item.id,status:'error',failureStage:'start',officialAction:'start',startUnconfirmed:true};
 const confirmed={id:item.id,status:'external',officialHandoff:true,appStarted:false};
 assert.match(ui.pendingHomeworkMarkup(item,failure),/data-tone="error">失败/);
 assert.doesNotMatch(ui.homeworkListActions(item,failure),/data-homework-adopt/);
 assert.equal(ui.homeworkPrimaryAction(item,failure).route,'refresh');
 assert.match(ui.homeworkListActions(item,confirmed),/托管答题/);
 assert.equal(ui.canTakeOver({...item,officialAction:'only'},confirmed),false);
 const previews=[];
 Object.assign(ui,{state:{profile:{id:'7'}},homeworkJobs:[failure],planItem:item,planRevision:3,
  homeworkPreview:{officialAction:'start'},homeworkPreviewRequest:null,showHomeworkJob(){},renderHomework(){},
  homeworkJobFor:()=>ui.homeworkJobs[0],$:()=>({open:true}),api:async()=>({jobs:[confirmed]}),
  loadHomeworkPreview:(item,revision,options)=>previews.push([item.id,revision,options.refresh])
 });
 vm.runInContext(section('const homeworkPolicyNotices=', 'async function notifyHomeworkPolicyChange('),ui);
 await ui.loadHomeworkJobs({local:true});
 await ui.loadHomeworkJobs({local:true});
 assert.deepEqual(previews,[[item.id,3,true]]);
 assert.equal(item.status,'in-progress');
 assert.equal(item.officialAction,undefined);
});

test('question preview is a read-only request and ignores the previous detail after navigation',async()=>{
 const requests=[],item={id:'7:23'},next={id:'7:24'};
 const context=vm.createContext({
  AbortController,AbortSignal,state:{profile:{id:'7'}},planItem:item,planRevision:1,planHistorical:false,
  homeworkPreviewRequest:null,homeworkPreview:null,homeworkNotOpen:()=>false,showHomeworkJob(){},
  homeworkJobFor:()=>null,renderHomework(){},
  api:(route,body)=>new Promise(resolve=>requests.push({route,body,resolve}))
 });
 vm.runInContext(section('async function loadHomeworkPreview(','function showHomeworkDetails('),context);
 const previous=context.loadHomeworkPreview(item,1);
 context.planItem=next;
 context.planRevision=2;
 const current=context.loadHomeworkPreview(next,2);
 requests[0].resolve({questions:[{id:'stale'}],status:'submitted',questionCount:80});
 await previous;
 assert.equal(context.homeworkPreview.loading,true);
 requests[1].resolve({questions:[{id:'current'}],status:'in-progress',questionCount:1});
 await current;
 assert.equal(context.homeworkPreview.questions[0].id,'current');
 assert.equal(item.status,undefined);assert.equal(item.questionCount,undefined);
 assert.equal(next.status,'in-progress');assert.equal(next.questionCount,1);
 assert.deepEqual(requests.map(({route,body})=>[route,body]),[
  ['/homework/preview?id=7%3A23',undefined],['/homework/preview?id=7%3A24',undefined]
 ]);
});
