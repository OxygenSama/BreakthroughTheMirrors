const test=require('node:test'),assert=require('node:assert/strict'),{Platform,normalizeProblem}=require('../lib/platform.cjs'),{mergeActivities}=require('../lib/homework.cjs'),{AI}=require('../lib/ai.cjs');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {classroomQuestions,fillQuestion}=require('../public/classroom-questions.js');
test('PPT previews and submitted or published questions share one page-ordered sequence',()=>{
 const p=normalizeProblem({ProblemID:9,Type:'MultipleChoice',Bullets:6,Body:'题目'});
 assert.equal(p.type,2);
 assert.deepEqual(p.options.map(x=>x.label),['A','B','C','D','E','F']);
 const room={presentationId:'11',presentations:[{id:'11'}],slides:[
  {problem:{...p,id:'a'}},{problem:{...p,id:'b'}},{problem:{...p,id:'c'}}
 ],problems:[{...p,id:'c',pageIndex:2},{...p,id:'a',pageIndex:0,submitted:true,submittedAnswer:['B','D']}]};
 const ordered=classroomQuestions(room);
 assert.deepEqual(ordered.map(q=>[q.id,q.published]),[['a',true],['b',false],['c',true]]);
 assert.deepEqual(ordered[0].submittedAnswer,['B','D']);
 room.problems.unshift({...p,id:'b',pageIndex:1});
 assert.deepEqual(classroomQuestions(room).map(q=>q.id),['a','b','c']);
});
test('a same-numbered preview cannot fill a different publication',()=>{
 const {currentQuestion}=require('../public/classroom-questions.js');
 const preview={id:'5',questionRevision:'old',body:'old',type:1,submitted:true,submittedAnswer:['A']};
 const live={id:'5',questionRevision:'new',pageIndex:4,type:4,body:'new'};
 const room={presentationId:'7',slides:[{problem:preview,cover:'https://example.test/old.png'}],problems:[live]};
 assert.equal(currentQuestion(room,'5'),live);
 const [actual]=classroomQuestions(room);
 assert.equal(actual.pageIndex,4);
 assert.equal(actual.cover,undefined);
 assert.equal(actual.submittedAnswer,undefined);
 assert.equal(!!actual.submitted,false);
 room.problems=[];
 assert.equal(currentQuestion(room,'5'),preview);
 assert.equal(classroomQuestions(room)[0].submitted,true);
});

test('late AI answers are ignored after changing a question and remain paused until both connections return',async()=>{
 const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
 const calls=[];
 const question={id:'5',type:1,cover:'https://example.test/question.png',questionRevision:'first',dt:1700000000000};
 const room={id:'1',classroomId:'42',slides:[],problems:[question]};
 const context=vm.createContext({
  window:{pojingClassroomQuestions:require('../public/classroom-questions.js'),pojingAIPolicy:require('../public/ai-policy.js')},
  settings:{automation:true,courseAIPolicies:{7:{42:{generate:'on',submit:'on'}}}},
  state:{profile:{id:'7'},connection:'connected',lesson:room},liveEventsReady:true,connectionData:{connections:[]},
  api:(_path,body)=>new Promise(resolve=>calls.push({body,resolve})),renderProblems(){}
 });
 vm.runInContext(app.slice(app.indexOf('let aiReady='),app.indexOf('function connectionModelLabel(')),context);
 vm.runInContext('aiReady=true;queueAI()',context);
 assert.equal(calls.length,1);
 assert.equal(calls[0].body.questionRevision,'first');
 room.problems=[{...question,questionRevision:'second'}];
 context.state.connection='connecting';
 calls[0].resolve({answers:['A']});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(room.aiAnswers,undefined);
 context.queueAI();
 assert.equal(calls.length,1);
 context.liveEventsReady=false;
 context.state.connection='connected';
 context.queueAI();
 assert.equal(calls.length,1);
 context.liveEventsReady=true;
 room.aiAnswers=[{problemId:'5',questionRevision:'first',result:{answers:['A']}}];
 context.queueAI();context.queueAI();
 assert.equal(calls.length,2);
 assert.equal(calls[1].body.questionRevision,'second');
 calls[1].resolve({answers:['B']});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(room.aiAnswers.length,1);
 assert.equal(room.aiAnswers[0].questionRevision,'second');
 assert.deepEqual(room.aiAnswers[0].result.answers,['B']);
});

test('replacing a question during image decoding neither forwards the attachment nor traps the picker',async()=>{
 const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
 for(const existing of [null,{image:'previous'}]){
  const image=Promise.withResolvers(),picker={files:[{name:'local.png',type:'image/png',size:1}]};
  const form={querySelector:selector=>selector==='.problem-ai-file'?picker:{}};
  let current='old',solves=0;
  const classroomSupplements=new Map();
  if(existing)classroomSupplements.set('old',existing);
  const context=vm.createContext({
   task:fn=>fn,classroomSupplements,aiRequestKey:()=>current,renderProblems(){},
   readAttachmentData:()=>image.promise,Image:class{async decode(){}},solveAI:()=>solves++
  });
  vm.runInContext(app.slice(app.indexOf('function bindClassroomSupplement('),app.indexOf('function renderProblems(')),context);
  context.bindClassroomSupplement(form,'5','old');
  const upload=picker.onchange();
  assert.equal(classroomSupplements.get('old').reading,true);
  current='new';
  image.resolve('image');
  await upload;
  assert.equal(solves,0);
  assert.equal(classroomSupplements.get('old'),existing??undefined);
  assert.equal(classroomSupplements.has('new'),false);
 }
});

test('blank markers identify separate groups and four answer fields',()=>{
 const result=fillQuestion({body:'1 [Blank 1] A Red. B Green. C Blue. D Black. 2 [Blank 2] A One. B Two. C Three. D Four. 3 [Blank 3] Text. 4 [Blank 4] End.'});
 assert.equal(result.blanks,4);
 assert.deepEqual(result.parts.map(item=>item.number),[1,2,3,4]);
 assert.deepEqual(result.parts[0].choices,['Red.','Green.','Blue.','Black.']);
});
test('the automatic queue waits for a published fill-in slide and then renders the pending task and result',async()=>{
 const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
 const calls=[],frames=[];
 const room={
  id:'1',classroomId:'42',slides:[],
  questionPreviews:[{id:'9',type:4,cover:'https://example.test/unpublished.png'}],
  problems:[
   {id:'3',type:3,cover:'https://example.test/poll.png'},
   {id:'4',type:4,closed:true,cover:'https://example.test/closed.png'},
   {id:'5',type:0,dt:1700000000000,body:'[Blank 1]',questionRevision:'first'}
  ]
 };
 let complete;
 const context=vm.createContext({
  window:{pojingClassroomQuestions:require('../public/classroom-questions.js'),pojingAIPolicy:require('../public/ai-policy.js')},
  settings:{automation:true,courseAIPolicies:{7:{42:{generate:'on',submit:'on'}}}},
  state:{profile:{id:'7'},connection:'connected',lesson:room},liveEventsReady:true,connectionData:{connections:[]},
  api:(_path,body)=>{calls.push({...body});return new Promise(resolve=>{complete=resolve;});},
  renderProblems:()=>frames.push(vm.runInContext("({pending:aiRequests.has(aiRequestKey('5')),answer:state.lesson.aiAnswers?.[0]?.result})",context))
 });
 vm.runInContext(app.slice(app.indexOf('let aiReady='),app.indexOf('function connectionModelLabel(')),context);
 vm.runInContext('aiReady=true;queueAI()',context);
 assert.deepEqual(calls,[]);
 room.slides=[{cover:'https://example.test/fill.png',problem:{id:'5',type:4}}];
 vm.runInContext('queueAI();queueAI()',context);
 assert.deepEqual(calls,[{owner:'7',lessonId:'1',problemId:'5',questionRevision:'first',dt:1700000000000,submit:false,automatic:true}]);
 assert.equal(frames[0].pending,true);
 complete({answers:['Mapleton']});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(frames.at(-1).pending,false);
 assert.deepEqual(frames.at(-1).answer.answers,['Mapleton']);
});
test('publishing earlier and old-deck questions cannot move the teacher position or reload the deck',()=>{
 const p=new Platform;
 p.profile={id:'7'};
 p.lesson={id:'1',presentationId:'11',teacherPresentationId:'11',teacherPage:0,slides:[{id:'1'},{id:'2'},{id:'3'}],presentations:[],problems:[],events:[]};
 p.presentation=()=>assert.fail('A problem message must not request a presentation');
 p.handle({op:'slidenav',slide:{pres:11,si:3,sid:'3'}});
 p.handle({op:'problemon',problem:{pres:10,si:1,id:'8',type:4,body:'[Blank 1]'}});
 p.handle({op:'unlockproblem',problem:{pres:11,si:1,id:'9',type:4,body:'[Blank 1]'}});
 assert.equal(p.publicLesson().teacherPage,2);
 assert.equal(p.publicLesson().teacherPresentationId,'11');
 assert.equal(p.publicLesson().problems[0].pageIndex,0);
 p.handle({op:'slidenav',slide:{pres:11,sid:'1'}});
 assert.equal(p.publicLesson().teacherPage,0);
});
test('missing choice metadata stays unknown instead of fabricating a single-choice problem',()=>{const p=normalizeProblem({id:'1',body:'题干'});assert.equal(p.type,0);assert.equal(p.options.length,0);assert(!normalizeProblem({Type:'SingleChoice',Result:false}).submitted);});
test('recorded multiple choices can arrive as a compact string without splitting a custom label',()=>{
 assert.deepEqual(normalizeProblem({Type:'MultipleChoice',Bullets:4,user_answer:'BD'}).submittedAnswer,['B','D']);
 assert.deepEqual(normalizeProblem({Type:'MultipleChoice',Bullets:[{key:'BD'}],user_answer:'BD'}).submittedAnswer,['BD']);
});
test('nested slide and problem events retain teacher position and slide metadata',()=>{const p=new Platform;p.profile={id:'7'};p.lesson={id:'1',presentationId:'11',slides:[{id:'s26',cover:'https://qn-scd1.yuketang.cn/a.png',problem:normalizeProblem({ProblemID:9,Type:'MultipleChoice',Bullets:6,pageIndex:25})}],presentations:[],problems:[],events:[],teacherPage:0};p.handle({op:'slidenav',slide:{pres:11,si:26,sid:'s26'}});assert.equal(p.lesson.teacherPage,25);p.handle({op:'unlockproblem',problem:{pres:11,si:26,sid:'s26',prob:9}});assert.equal(p.lesson.problems[0].type,2);assert.equal(p.lesson.problems[0].options.length,6);assert.equal(p.lesson.problems[0].pageIndex,25);});
test('a fetched active presentation populates a previously empty selector',async()=>{const p=new Platform({fetcher:async()=>new Response(JSON.stringify({code:0,data:{Title:'当前课件',Slides:[{lessonSlideID:'s',Cover:'a.png',Problem:{ProblemID:9,Type:'MultipleChoice',Bullets:6}}]}}))});p.profile={id:'7'};p.lesson={id:'1',bearer:'synthetic',presentations:[],slides:[]};await p.presentation('11');assert.equal(p.lesson.presentations[0].id,'11');assert.equal(p.lesson.slides[0].problem.options.length,6);});
test('a live question with type zero acquires the matching slide metadata after the deck loads',async()=>{
 const p=new Platform({fetcher:async()=>Response.json({code:0,data:{Slides:[{Cover:'a.png',Problem:{ProblemID:9,Type:'SingleChoice',Bullets:2}}]}})});
 p.profile={id:'7'};
 p.lesson={id:'1',presentationId:'11',presentations:[],slides:[],problems:[],events:[]};
 p.handle({op:'unlockproblem',problem:{prob:9,pres:11,si:1,type:0,body:'实时题干'}});
 p.handle({op:'unlockproblem',problem:{prob:10,pres:11,si:1,type:0}});
 await p.presentation('11');
 const matching=p.lesson.problems.find(problem=>problem.id==='9'),unmatched=p.lesson.problems.find(problem=>problem.id==='10');
 assert.equal(matching.type,1);
 assert.deepEqual(matching.options.map(option=>option.label),['A','B']);
 assert.equal(matching.body,'实时题干');
 assert.equal(unmatched.type,0);
});
test('phone answers sync from the published question deck without replacing the visible deck',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']});
 const calls=[],visibleSlides=[{id:'visible'}];
 const p=new Platform({fetcher:async(url,{method,headers})=>{
  calls.push({url,method,bearer:headers.Authorization});
  const result=calls.length===1?{}:{Result:{answer:'B,D'}};
  return Response.json({code:0,data:{Slides:[
   {Problem:{ProblemID:9,Type:'MultipleChoice',Bullets:4},...result},
   {Problem:{ProblemID:91,Type:'SingleChoice',Bullets:4},Result:'A'},
  ]}});
 }});
 t.after(()=>p.disconnect());
 p.profile={id:'7'};
 p.connection='connected';
 p.lesson={id:'1',presentationId:'11',teacherPresentationId:'12',bearer:'fixture',slides:visibleSlides,teacherPage:4,problems:[],events:[]};
 p.handle({op:'problemon',problem:{prob:9,pres:12,type:2,bullets:4}});
 const problem=p.lesson.problems[0];
 t.mock.timers.tick(5000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(problem.submitted,false);
 p.handle({op:'closeproblem',prob:9});
 t.mock.timers.tick(5000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(problem.submittedAnswer,['B','D']);
 assert.equal(problem.submitted,true);
 assert.equal(problem.closed,true);
 assert.equal(p.lesson.problems.length,1);
 assert.equal(p.lesson.slides,visibleSlides);
 assert.equal(p.lesson.teacherPage,4);
 assert.equal(p.lesson.presentationId,'11');
 t.mock.timers.tick(60000);
 assert.deepEqual(calls,Array.from({length:2},()=>({
  url:p.origin+'/api/v3/lesson/presentation/fetch?presentation_id=12',method:'GET',bearer:'Bearer fixture'
 })));
});
test('a late phone answer response after leaving cannot update the old or new room',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']});
 let respond;
 const p=new Platform({fetcher:()=>new Promise(resolve=>{respond=resolve;})});
 p.profile={id:'7'};
 p.connection='connected';
 p.lesson={id:'1',presentationId:'11',bearer:'fixture',slides:[],problems:[],events:[]};
 p.handle({op:'problemon',problem:{prob:9,pres:11,type:1,bullets:4}});
 const oldProblem=p.lesson.problems[0];
 t.mock.timers.tick(5000);
 assert.equal(typeof respond,'function');
 p.disconnect();
 p.lesson={id:'2',problems:[{id:'9',submitted:false}]};
 respond(Response.json({code:0,data:{Slides:[{Problem:{ProblemID:9,Type:'SingleChoice'},Result:'B'}]}}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(oldProblem.submitted,false);
 assert.equal(p.lesson.problems[0].submitted,false);
 assert.equal(p.lessonAnswerSync,null);
});
function classroomInteraction(response){
 const reports=[],context={pojingDesktop:{reportError:(...args)=>reports.push(args)}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../public/classroom-messages.js'),'utf8'),context);
 const {create}=context.pojingClassroomMessages;
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 const state={profile:{id:'7'},lesson:{id:'41'},connection:'connected'};
 const pending=Promise.withResolvers(),messages=[],requests=[],nodes=new Map();
 let focused;
 function $(key){
  if(!nodes.has(key))nodes.set(key,{
   attrs:{},value:'',classList:{toggle(){}},
   setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return this.attrs[k];},focus(){focused=key;}
  });
  return nodes.get(key);
 }
 const tabs=[];
 for(const [tag,id] of html.matchAll(/<button[^>]*id="(classroom-[a-z]+-tab)"[^>]*>/g)){
  const tab=$('#'+id);
  tab.attrs=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
  if(tab.attrs['aria-controls'])tabs.push(tab);
 }
 const messagesUI=create({getState:()=>state,$,tabs,
  toast:msg=>messages.push(msg),api:(path,data)=>{requests.push({path,...data});return response?response():pending.promise;}});
 return {$,state,pending,messages,requests,reports,refresh:messagesUI.refresh,get focus(){return focused;}};
}
test('contribution desktop notifications follow receipts without exposing drafts or old lessons',async()=>{
 let reply;
 const f=classroomInteraction(async()=>{if(reply instanceof Error)throw reply;return reply;});
 const submit=()=>f.$('#contribution-form').onsubmit({preventDefault(){}});
 await submit();
 f.$('#contribution-text').value='private draft';
 reply=Object.assign(Error('cancelled'),{name:'AbortError'});await submit();
 assert.deepEqual(f.reports,[]);
 reply=Error('private error');await submit();
 reply={accepted:false};await submit();
 f.refresh();
 reply={accepted:true};await submit();
 assert.deepEqual(f.reports,[['contribution',true],['contribution',false]]);
 f.$('#contribution-text').value='new draft';
 reply=f.pending.promise;
 const sending=submit();
 f.state.lesson.id='42';f.refresh();
 f.pending.reject(Error('stale failure'));await sending;
 assert.equal(f.reports.length,2);
});
test('disabled danmu explains the fallback without switching tabs or clearing a draft',()=>{
 const f=classroomInteraction(),$=f.$,disabled=$('#classroom-danmu-tab');
 assert.equal(disabled.attrs['aria-disabled'],'true');
 assert.equal(disabled.attrs['aria-selected'],'false');
 const answers=$('#classroom-answers-tab'),contribution=$('#classroom-contribution-tab');
 const key=(target,key)=>$('.classroom-tabs').onkeydown({target,key,preventDefault(){}});
 $('#contribution-text').value='草稿';
 key(answers,'ArrowRight');assert.equal(f.focus,'#classroom-contribution-tab');
 disabled.onclick({currentTarget:disabled});
 assert.equal(f.focus,'#classroom-contribution-tab');
 assert.equal(contribution.attrs['aria-selected'],'true');
 assert.equal($('#contribution-text').value,'草稿');
 assert.deepEqual(f.messages,['暂不可用，请前往官方小程序发送弹幕']);
 assert.deepEqual(f.reports,[]);
 key(contribution,'ArrowLeft');assert.equal(f.focus,'#classroom-answers-tab');
 assert.deepEqual(f.requests,[]);
});
test('a pending contribution cannot be sent twice or clear a newer draft',async()=>{
 for(const changeLesson of [true,false]){
  const f=classroomInteraction(),$=f.$,send=()=>$('#contribution-form').onsubmit({preventDefault(){}});
  const input=$('#contribution-text');
  input.value='一条投稿';
  const result=send();
  await send();
  assert.equal($('#contribution-send').disabled,true);
  assert.deepEqual(f.requests,[{path:'/classroom/contribution',owner:'7',lessonId:'41',content:'一条投稿'}]);
  if(changeLesson)f.state.lesson.id='42';
  else input.value='下一条草稿';
  f.pending.resolve({accepted:true});await result;
  assert.equal(input.value,changeLesson?'':'下一条草稿');
  assert.equal($('#contribution-send').disabled,false);
  assert.deepEqual(f.messages,changeLesson?[]:['投稿已发送']);
 }
});
test('missing contribution receipts and network failures keep the original draft',async()=>{
 for(const reply of [undefined,{accepted:false},Error('network')]){
  const f=classroomInteraction(),$=f.$;
  $('#contribution-text').value='原始投稿';
  const sending=$('#contribution-form').onsubmit({preventDefault(){}});
  if(reply instanceof Error)f.pending.reject(reply);else f.pending.resolve(reply);
  await sending;
  assert.equal($('#contribution-text').value,'原始投稿');
  assert.equal($('#contribution-send').disabled,false);
  assert.equal(f.requests.length,1);
  assert.match(f.messages[0],/未确认投稿.*核对/);
  assert.deepEqual(f.reports,[['contribution',true]]);
 }
});

test('classroom contributions use their dedicated endpoint even when danmu is unavailable',async()=>{
 const calls=[];
 const p=new Platform({fetcher:async(url,options)=>{
  calls.push({url,headers:options.headers,body:JSON.parse(options.body)});
  return Response.json({code:0,data:{}});
 }});
 p.profile={id:'7'};
 p.connection='connected';
 p.lesson={id:'1',events:[],bearer:'synthetic'};
 await assert.rejects(p.sendDanmu('弹幕'),/弹幕状态/);
 await p.contribute('文字投稿');
 assert.equal(calls[0].url,new URL('/api/v3/lesson/tougao/add',p.origin).href);
 assert.deepEqual(calls[0].body,{content:'文字投稿',picture:''});
 assert.equal(calls[0].headers.Authorization,'Bearer synthetic');
 p.connection='offline';
 await assert.rejects(p.contribute('文字'),/连接课堂/);
 assert.equal(calls.length,1);
});
test('danmu only enables with a connected, explicitly open room and uses the teacher presentation',async()=>{
 const f=classroomInteraction(),$=f.$,tab=$('#classroom-danmu-tab'),field=$('#danmu-text');
 f.state.lesson.danmuEnabled=true;
 f.refresh();
 assert.equal(tab.attrs['aria-disabled'],'true');
 Object.assign(f.state.lesson,{presentationId:'11',teacherPresentationId:'19'});
 f.refresh();
 assert.equal(tab.attrs['aria-disabled'],'false');
 $('.classroom-tabs').onkeydown({target:$('#classroom-answers-tab'),key:'ArrowRight',preventDefault(){}});
 assert.equal(f.focus,'#classroom-danmu-tab');
 const submit=()=>$('#danmu-form').onsubmit({preventDefault(){}});
 field.value='  这是一条弹幕  ';
 field.oninput();
 assert.equal($('#danmu-send').disabled,false);
 const sent=submit();
 assert.equal($('#danmu-send').disabled,true);
 await submit();
 assert.deepEqual(f.requests,[{path:'/classroom/danmu',owner:'7',lessonId:'41',presentationId:'19',content:'这是一条弹幕'}]);
 field.value='下一条';
 f.pending.resolve({accepted:true});
 await sent;
 assert.deepEqual(f.messages,['弹幕已提交']);
 assert.equal(field.value,'下一条');
 f.state.connection='reconnecting';f.refresh();
 assert.equal($('#classroom-answers-tab').attrs['aria-selected'],'true');
 assert.equal(tab.attrs['aria-disabled'],'true');
 await submit();
 assert.equal(f.requests.length,1);
 assert.equal(field.value,'下一条');
 f.state.profile.id='8';f.refresh();
 assert.equal(field.value,'');
});
test('ambiguous responses keep the draft and stale classroom replies cannot clear newer drafts',async()=>{
 for(const mode of ['rejected','network','stale','success']){
  const f=classroomInteraction(),$=f.$,input=$('#danmu-text');
  Object.assign(f.state.lesson,{danmuEnabled:true,teacherPresentationId:'21'});f.refresh();
  $('#classroom-danmu-tab').onclick();
  input.value='原稿';
  const sent=$('#danmu-form').onsubmit({preventDefault(){}});
  if(mode==='stale'){
   f.state.lesson=null;f.refresh();
   f.state.lesson={id:'41',danmuEnabled:true,teacherPresentationId:'21'};f.refresh();
   input.value='原稿';
  }
  if(mode==='network')f.pending.reject(new Error('network'));
  else f.pending.resolve({accepted:mode!=='rejected'});
  await sent;
  assert.equal(f.requests.length,1);
  assert.equal(input.value,mode==='success'?'':'原稿');
  assert.deepEqual(f.reports,mode==='stale'||mode==='success'?[]:[['contribution',true]]);
  if(mode==='stale')assert.equal(f.messages.length,0);
  else assert.match(f.messages.at(-1),mode==='success'?/已提交/:/未确认/);
 }
});
test('closed, disconnected and oversized danmu drafts make no network request',async()=>{
 const f=classroomInteraction(),$=f.$;
 Object.assign(f.state.lesson,{presentationId:'3',danmuEnabled:false});f.refresh();
 $('#classroom-danmu-tab').onclick();
 assert.match(f.messages[0],/尚未开启/);
 f.state.lesson.danmuEnabled=true;f.refresh();
 for(const text of ['   ','文'.repeat(51)]){
  $('#danmu-text').value=text;$('#danmu-text').oninput();
  assert.equal($('#danmu-send').disabled,true);
  await $('#danmu-form').onsubmit({preventDefault(){}});
 }
 assert.deepEqual(f.requests,[]);
});
test('the live newdanmu broadcast shows in classroom activity without replaying fetched messages',()=>{
 const p=new Platform;
 p.lesson={events:[]};
 p.handle({op:'newdanmu',danmu:'历史',isFetch:true});
 p.handle({op:'newdanmu',danmu:'课堂弹幕'});
 assert.deepEqual(p.lesson.events.map(event=>event.message),['弹幕：课堂弹幕']);
 p.handle({op:'danmu',danmu:true,content:' 新留言 '});
 assert.equal(p.lesson.events[0].message,'弹幕：新留言');
 assert.equal(p.publicLesson().danmuEnabled,null);
});
test('repeated load errors are coalesced instead of flooding classroom activity',()=>{const p=new Platform;p.lesson={events:[]};p.note('服务器返回了非 JSON 内容');p.note('服务器返回了非 JSON 内容');assert.equal(p.lesson.events.length,1);});
test('course and real exam identity merge sources without merging equal titles from distinct papers',()=>{const items=[{id:'42:leaf',courseId:'42',type:5,title:'试卷',resourceId:'11',completed:true},{id:'42:exam:11',source:'classroom-exam',courseId:'42',examId:'11',type:5,title:'试卷',completed:true},{id:'42:exam:12',source:'classroom-exam',courseId:'42',examId:'12',type:5,title:'试卷'},{id:'43:exam:11',source:'classroom-exam',courseId:'43',examId:'11',type:5,title:'试卷'}];const merged=mergeActivities(items);assert.equal(merged.length,3);assert(merged.find(x=>x.id==='42:exam:11').completed);});
test('AI explanations keep JSON answers, request detailed guidance and attach image-only PPT content',async()=>{let sent;const ai=new AI(async(_url,options)=>{sent=JSON.parse(options.body);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({answers:['A'],explanation:'解析与各选项依据。'})}}]}));});ai.configure({url:'https://synthetic.example/v1',model:'test'});const result=await ai.solve({type:1,body:'',cover:'https://qn-scd1.yuketang.cn/a.png',options:[{label:'A',content:''}]});assert.equal(result.explanation,'解析与各选项依据。');assert(Array.isArray(sent.messages[1].content));assert(sent.messages[0].content.includes('用中文解释关键依据'));await assert.rejects(ai.solve({type:1,body:'',options:[{label:'A',content:''}]}),/不完整/);});
test('AI receives the trusted slide image even when the choice question has complete text',async()=>{
 let sent;
 const ai=new AI(async(_url,options)=>{
  sent=JSON.parse(options.body);
  return Response.json({choices:[{message:{content:'{"answers":["A"]}'}}]});
 });
 ai.configure({url:'https://synthetic.example/v1',model:'test'});
 const image='data:image/png;base64,AAAA',cover='https://yangtse-pri-ups.yuketang.cn/slides/a.png';
 await ai.solve({type:1,body:'题干完整',options:[{label:'A',content:'完整选项'}],cover},{
  loadImage:async url=>{assert.equal(url,cover);return image;}
 });
 assert.match(sent.messages[1].content[0].text,/题干完整/);
 assert.equal(sent.messages[1].content[1].image_url.url,image);
});
