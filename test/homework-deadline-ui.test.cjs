'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
function section(from,to){
 const start=source.indexOf(from),end=source.indexOf(to,start);
 assert(start>=0&&end>start,from);
 return source.slice(start,end);
}
const script=new vm.Script([
 section('function homeworkDate(','async function loadHomeworkHistory('),
 section('async function loadHomework(','async function openHomework('),
 section('function homeworkPrimaryAction(','const homeworkPolicyNotices='),
 section('let planActionLabel=','setInterval(()=>{')
].join('\n'));
const start=1800000000000;
function fixture(){
 let now=start;
 const nodes=new Map(),calls=[];
 function element(){
  return {dataset:{},classList:{toggle(){},contains:()=>false},setAttribute(key,value){this[key]=value;},
   contains:()=>false,querySelector:node,querySelectorAll:()=>[],
   set innerHTML(html){
    this.html=html;
    this.clocks=Array.from(html.matchAll(/data-homework-countdown="(\d+)">([^<]*)/g),
     ([,homeworkCountdown,textContent])=>({dataset:{homeworkCountdown},textContent}));
    this.dates=Array.from(html.matchAll(/data-homework-deadline="(\d+)"/g),
     ([,homeworkDeadline])=>({dataset:{homeworkDeadline}}));
   },get innerHTML(){return this.html||'';}
  };
 }
 function node(selector){
  if(!nodes.has(selector))nodes.set(selector,element());
  return nodes.get(selector);
 }
 const control=name=>node('#homework-plan-'+name),list=node('#homework-list'),result=control('result');
 control('dialog').open=true;
 const item={id:'task',type:5,title:'Paper',courseName:'Course',status:'in-progress',deadline:start+60000};
 const job={id:item.id,status:'active',interactive:true,appStarted:true,end:start+90000,paperRevision:'current'};
 const ui=vm.createContext({
  $:node,$$:selector=>selector.includes('data-homework-countdown')?[...list.clocks,...result.clocks]:
   selector.includes('data-homework-deadline')?list.dates:[],
  document:{createElement:element},window:{},esc:String,Date:class extends Date{static now(){return now;}},
  performance:{now:()=>now},state:{profile:{id:'user'}},settings:{homeworkSort:'deadline'},
  homeworkMode:'pending',homeworkCache:[item],homeworkScan:{},homeworkJobs:[job],homeworkAnswers:new Map(),
  homeworkLoading:false,homeworkHistoryPageSize:3,planItem:item,planHistorical:false,planRevision:1,
  planBusy:false,planCancelling:false,confirmPaper:null,confirmStart:null,homeworkPreviewRequest:null,
  homeworkPreview:{status:'in-progress',paperRevision:'current',questions:[{id:'1'}]},
  paperView:{beforeLayout(){},afterLayout(){},enter(){},render(view){this.view=view;},missing:()=>[],entries:()=>[]},
  loadHomeworkJobs:async()=>{},loadHomeworkPreview:async()=>{},recordHomeworkNotices(){},setRefreshBusy(){},
  connectionData:{connections:[{}]},toast(message){assert.fail(message);},
  async api(route,input){
   calls.push([route,structuredClone(input)]);
   if(route==='/homework')return {items:ui.nextItems};
   if(route==='/homework/cancel')Object.assign(job,{status:'cancelled',submitAt:undefined});
   return {};
  }
 });
 script.runInContext(ui);
 return {ui,item,job,list,result,calls,control,render(){ui.renderHomework();ui.showHomeworkJob();},
  advance(ms){now+=ms;}};
}

test('the earliest valid course, refreshed or personal deadline drives cards, sorting and the open paper',()=>{
 const {ui,item,job,list,result,render}=fixture();
 assert.equal(ui.homeworkDeadline(item,job),item.deadline);
 job.end=start+40000;
 assert.equal(ui.homeworkDeadline(item,job),job.end);
 item.deadline=null;
 job.deadline=start+10000;
 assert.equal(ui.homeworkDeadline(item,job),job.deadline);
 assert.equal(ui.homeworkDeadline({deadline:0},{deadline:NaN,end:Infinity}),null);
 ui.homeworkCache.unshift({...item,id:'second',deadline:start+30000});
 ui.homeworkJobs.push({id:'first',status:'waiting',deadline:start+5000,end:start+90000});
 render();
 assert.deepEqual(Array.from(list.innerHTML.matchAll(/data-homework-id="([^"]+)"/g),m=>m[1]),['first','task','second']);
 for(const node of [list,result]){
  assert(node.innerHTML.includes(new Date(job.deadline).toISOString()));
  assert.match(node.innerHTML,/剩余 <span data-homework-countdown="1800000010000">10 秒/);
 }
});

test('a clock tick at the deadline closes editing, generation, takeover and pending confirmation without a request',async()=>{
 const {ui,item,job,result,render,advance,control,calls}=fixture();
 job.deadline=start+2000;
 render();
 assert(ui.paperView.view.editable);
 await control('submit').onclick();
 assert(ui.confirmPaper);
 advance(1000);ui.updateHomeworkClocks();
 assert.equal(result.clocks[0].textContent,'1 秒');
 advance(1000);ui.updateHomeworkClocks();
 assert.equal(ui.confirmPaper,null);
 assert.equal(control('phase').textContent,'已截止');
 assert.equal(ui.paperView.view.editable,false);
 assert(control('submit').disabled&&control('generate').disabled);
 assert.equal(ui.homeworkManualAction(item,job),null);
 assert.equal(ui.canTakeOver(item,{...job,status:'external'}),false);
 for(const action of ['adopt','begin','generate','submit'])await ui.runPaperAction(action);
 assert.deepEqual(calls,[]);
});

test('a data refresh changes the open title and same-tone phase without losing the preview identity',async()=>{
 const {ui,item,control,render,calls}=fixture();
 Object.assign(item,{status:'pending',locked:true});
 ui.homeworkJobs=[];
 ui.homeworkPreview={status:'pending'};
 render();
 assert.equal(control('phase').textContent,'未开始');
 ui.nextItems=[{...item,title:'New title',locked:false,deadline:start}];
 await ui.loadHomework();
 assert.equal(ui.planItem,item);
 assert.equal(control('name').title,'New title');
 assert.equal(control('name').textContent,'New title');
 assert.equal(control('phase').textContent,'已截止');
 assert(control('submit').disabled);
 assert.deepEqual(calls.map(([route])=>route),['/homework']);
});

test('returning from confirmation preserves the timer, and cancelling the timer is a separate action',async()=>{
 const {job,control,render,calls,result}=fixture();
 Object.assign(job,{status:'waiting',savedVerified:true,interactive:false,submitAt:start+13000});
 render();
 await control('submit').onclick();
 assert.match(result.innerHTML,/确认提交试卷/);
 assert.match(result.innerHTML,/等待提交中 .*13 秒/);
 assert.equal(control('cancel').textContent,'取消定时交卷');
 assert(!control('cancel').hidden&&!control('back').hidden);
 await control('back').onclick();
 assert.equal(job.status,'waiting');
 assert.deepEqual(calls,[]);
 assert.match(result.innerHTML,/等待提交中/);
 await control('submit').onclick();
 await control('cancel').onclick();
 assert.deepEqual(calls,[['/homework/cancel',{id:'task',owner:'user'}]]);
 assert.match(result.innerHTML,/定时交卷已取消，已保存答案保留/);
 assert.doesNotMatch(result.innerHTML,/确认提交试卷|等待提交中/);
});

test('a pending manual hand-in cannot race a second submit or cancellation of its former timer',async()=>{
 const {ui,item,job,control,render,calls,advance}=fixture(),response=Promise.withResolvers();
 Object.assign(job,{status:'waiting',savedVerified:true,interactive:false,submitAt:start+10000});
 ui.api=async route=>{
  calls.push(route);
  if(route==='/homework?refresh=1')return {items:[{...item,completed:true}]};
  return response.promise;
 };
 render();
 await control('submit').onclick();
 advance(500);
 const request=control('submit').onclick();
 assert(control('cancel').disabled);
 await control('cancel').onclick();
 await control('submit').onclick();
 job.status='submitted';
 response.resolve({});
 await request;
 assert.deepEqual(calls,['/homework/submit','/homework?refresh=1']);
 assert(control('submit').hidden&&control('cancel').hidden);
});

for(const boundary of ['deadline','submitAt']){
 test('a confirmation click at '+boundary+' before the next tick cannot send a second request',async()=>{
  const {ui,job,control,render,calls,advance,result}=fixture();
  Object.assign(job,{status:'waiting',savedVerified:true,interactive:false,submitAt:start+10000,[boundary]:start+1000});
  render();
  if(boundary==='deadline')assert.match(result.innerHTML,/请及时手动交卷/);
  await control('submit').onclick();
  assert(ui.confirmPaper);
  advance(1000);
  await control('submit').onclick();
  await control('cancel').onclick();
  ui.updateHomeworkClocks();
  assert.equal(ui.confirmPaper,null);
  assert(control('submit').disabled&&control('cancel').disabled);
  assert.match(result.innerHTML,boundary==='deadline'?/已截止/:/定时交卷时间已到/);
  assert.deepEqual(calls,[]);
 });
}

test('retrying a save requires a current successful preview and sends only its revision',async()=>{
 const {ui,job,render,control,calls}=fixture();
 Object.assign(job,{status:'error',interactive:false,canRetry:true,failureStage:'save'});
 const good=ui.homeworkPreview;
 for(const preview of [{...good,paperRevision:'stale'},{...good,failed:true},{...good,loading:true},{}]){
  ui.homeworkPreview=preview;render();
  assert(control('generate').disabled);
  await ui.runPaperAction('retry');
 }
 ui.homeworkPreview=good;
 for(const empty of [undefined,'',' ']){
  job.paperRevision=good.paperRevision=empty;
  render();
  assert(control('generate').disabled);
  await ui.runPaperAction('retry');
 }
 assert.deepEqual(calls,[]);
 job.paperRevision=good.paperRevision='current';
 render();
 assert.equal(control('generate').textContent,'重试保存');
 await control('generate').onclick();
 assert.deepEqual(calls,[['/homework/retry',{id:'task',owner:'user',revision:'current'}]]);
});

test('refreshing an unconfirmed start needs no paper revision, and historical explanations remain available',async()=>{
 const {ui,item,job,control,render,calls}=fixture();
 Object.assign(item,{status:'pending'});
 Object.assign(job,{status:'error',appStarted:false,startUnconfirmed:true,canRetry:true,paperRevision:undefined});
 ui.homeworkPreview={failed:true};
 render();
 assert.equal(control('generate').textContent,'刷新状态');
 await control('generate').onclick();
 assert.deepEqual(calls,[['/homework/retry',{id:'task',owner:'user'}]]);
 assert.equal(ui.homeworkManualAction({...item,expired:true},{submissionIssue:'uncertain'}),'在雨课堂核对');
 Object.assign(item,{type:6,expired:true,completed:true});
 ui.planHistorical=true;ui.homeworkJobs=[];render();
 assert(!control('explanation').hidden&&!control('explanation').disabled);
 assert(!control('manual').hidden&&control('manual').textContent==='查看原作业');
 assert(control('submit').hidden);
});

function restartFixture(){
 const f=fixture(),{ui,job}=f,requests=[];
 Object.assign(ui,{
  updateCanPrompt:true,connectionWrite:null,connectionTest:null,loggingOut:false,enteringRoom:null,leavingLesson:false,slideDownloading:false,
  speechUI:{isBusy:()=>false},chatState:{},chatAttaching:false,chatComposing:false,
  AbortSignal,homeworkScheduledStart:false,dismissAnimated(){f.control('dialog').open=false;},
  api(route){
   const request=Promise.withResolvers();
   requests.push({route,...request});
   return request.promise;
  }
 });
 ui.$('#official-page').classList.contains=key=>key==='hidden';
 vm.runInContext([
  section('function closeHomeworkDetails()', "$('#homework-plan-close').onclick="),
  section('async function requestHomeworkExplanation()', 'function homeworkPrimaryAction('),
  section('function canPromptUpdate()', 'window.pojingFlushChatDrafts=')
 ].join('\n'),ui);
 Object.assign(job,{status:'ready',interactive:false});
 return {...f,requests};
}

for(const action of ['generate','explanation','cancel']){
 test('closing homework during '+action+' protects restart only while the operation is pending',async()=>{
  const {ui,job,control,render,requests}=restartFixture();
  if(action==='cancel')Object.assign(job,{status:'waiting',submitAt:start+10000});
  render();
  const work=action==='cancel'?control('cancel').onclick():
   action==='explanation'?ui.requestHomeworkExplanation():ui.runPaperAction('generate');
  assert.equal(requests.length,1);
  assert.equal(requests[0].route,'/homework/'+action);
  ui.closeHomeworkDetails();
  ui.homeworkJobs=[];
  assert.equal(ui.canPromptUpdate(),false);
  if(action==='cancel')requests[0].reject(Error('temporary failure'));
  else requests[0].resolve({});
  await work;
  assert.equal(ui.canPromptUpdate(),true);
  assert.equal(ui.planBusy,false);
  assert.equal(ui.planCancelling,false);
 });
}

test('a late reply from the first paper does not release a second pending operation',async()=>{
 const {ui,requests,control}=restartFixture();
 const first=ui.runPaperAction('generate');
 ui.closeHomeworkDetails();
 control('dialog').open=true;
 ui.planItem={...ui.planItem,id:'other'};
 ui.planRevision++;
 ui.homeworkJobs=[];
 const second=ui.requestHomeworkExplanation();
 assert.equal(requests.length,2);
 requests[0].resolve({});
 await first;
 assert.equal(ui.canPromptUpdate(),false);
 assert.equal(ui.planBusy,true);
 requests[1].resolve({});
 await second;
 assert.equal(ui.canPromptUpdate(),true);
});

test('provider retry countdown runs on both surfaces and cancelling targets only the displayed retry',async()=>{
 const {ui,item,job,list,result,control,render,calls,advance}=fixture();
 Object.assign(job,{status:'error',failureStage:'prepare',interactive:false,message:'模型接口返回 HTTP 429',
  modelRetryAt:start+23000,retryAt:start+23000,canRetry:true});
 render();
 for(const node of [list,result]){
  assert.match(node.innerHTML,/自动重试/);
  assert.match(node.innerHTML,/23 秒/);
 }
 assert.equal(control('cancel').textContent,'取消自动重试');
 assert(!control('cancel').hidden);assert(control('generate').disabled);
 assert.equal(ui.homeworkPrimaryAction(item,job),null);
 advance(5000);ui.updateHomeworkClocks();
 for(const node of [list,result])assert(node.clocks.some(x=>x.textContent==='18 秒'));
 await control('cancel').onclick();
 assert.deepEqual(calls,[['/homework/cancel',{id:'task',owner:'user',retryAt:start+23000}]]);
});
test('after cancelling automatic retry the provider wait expires without hiding the manual action',()=>{
 const {ui,item,job,result,control,render,advance}=fixture();
 Object.assign(job,{status:'error',failureStage:'prepare',interactive:false,message:'模型接口返回 HTTP 429',
  modelRetryAt:start+12000,canRetry:true});
 render();
 assert(control('cancel').hidden);assert(control('generate').disabled);
 assert.match(result.innerHTML,/12 秒/);assert.doesNotMatch(result.innerHTML,/自动重试/);
 advance(12000);ui.updateHomeworkClocks();
 assert.equal(ui.homeworkPrimaryAction(item,job).route,'retry');
 assert(!control('generate').disabled);
 assert.equal(control('generate').textContent,'重试生成');
});

test('a generation error outside the retry window preserves the editor and disables regeneration',()=>{
 const {ui,item,job,result,control,render}=fixture();
 Object.assign(job,{status:'error',failureStage:'prepare',interactive:true,appStarted:true,
  message:'模型回复中断，未收到完整内容',canRetry:false});
 render();
 assert.equal(ui.homeworkPrimaryAction(item,job),null);
 assert(control('generate').disabled);
 const actions=ui.paperActions(item,job,ui.homeworkPreview);
 assert.equal(actions.editable,true);
 assert.equal(actions.submit,true);
 assert.equal(control('submit').disabled,false);
 assert.match(result.innerHTML,/模型回复中断/);
 assert.doesNotMatch(result.innerHTML,/自动重试/);
});

test('a non-interactive paper with too little time to retry still offers the official page',()=>{
 const {job,control,render}=fixture();
 Object.assign(job,{status:'error',failureStage:'prepare',interactive:false,canRetry:false,
  message:'模型服务暂不可用',modelRetryAt:start+55000});
 render();
 assert.equal(control('manual').hidden,false);
 assert.equal(control('generate').disabled,true);
 assert.notEqual(control('generate').textContent,'等待重试');
});
