const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8'),html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
test('the start confirmation dialog and handlers are absent',()=>{assert(!html.includes('id="exam-start-dialog"'));assert(!source.includes('examPromptAction'));assert(!source.includes("api('/homework/confirm-start'"));});
test('generating from details is an explicit draft operation and never an automatic hand-in',async()=>{
 let now=0;
 const calls=[],button={},context={
  performance:{now:()=>now},confirmStart:null,homeworkPreviewRequest:null,
  $:selector=>selector==='#homework-plan-generate'?button:{},
  planItem:{id:'42:9',type:5},state:{profile:{id:'7'}},connectionData:{connections:[{id:'test-model'}]},
  planBusy:false,planCancelling:false,confirmPaper:null,planHistorical:false,planRequestError:'',planRequestAt:0,
  planRevision:1,homeworkProgressStates:new Set(['submitting']),homeworkOpening:null,homeworkPreview:{status:'pending',questions:[{}]},
  homeworkJobFor:()=>context.job,showHomeworkJob(){},loadHomeworkJobs:async()=>{},api:async(route,data)=>calls.push([route,data])
 };
 const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 const actions=section('function canTakeOver(','function homeworkListActions(')+
  section('function homeworkNotOpen(','function homeworkCountdown(')+
  section('function homeworkPrimaryAction(','function paperActions(')+
  section("let planActionLabel=","$('#homework-plan-submit').onclick=");
 vm.runInNewContext(actions,context);
 await button.onclick();
 assert.equal(context.confirmStart.action,'generate');
 now+=120;
 await button.onclick();
 assert.equal(calls.length,0,'a double click must not begin a timed paper');
 now+=300;
 await button.onclick();
 assert.equal(context.confirmStart,null);
 context.job={status:'external'};await button.onclick();
 context.job={status:'platform',submissionIssue:'uncertain'};await button.onclick();
 context.confirmPaper={};await button.onclick();
 assert.equal(JSON.stringify(calls),JSON.stringify([['/homework/generate',{id:'42:9',owner:'7'}]]));
});
test('stopped progress replaces the progress indicator with the failure message',()=>{
 const result={dataset:{}};
 const context={
  esc:String,$:()=>result,homeworkProgressStates:new Set(['answering']),
  confirmPaper:null,confirmStart:null,planRequestError:'',planRequestAt:0,
  paperView:{enter(){}}
 };
 const section=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 vm.runInNewContext(
  section('function officialExerciseAction(','function officialHomeworkButton(')+
  section('function homeworkStage(','function homeworkCardTitle(')+
  section('function updatePaperMessage(','function showHomeworkJob(')+
  section('function progressMarkup(','function answersMarkup('),context
 );
 const progress={done:1,total:2};
 context.updatePaperMessage({},{status:'answering',progress},null,{});
 assert.match(result.innerHTML,/max="2" value="1"/);
 context.updatePaperMessage({},{status:'error',message:'failed',progress},null,{});
 assert.match(result.innerHTML,/failed/);
 assert.doesNotMatch(result.innerHTML,/progress|ai-breathing/);
});
