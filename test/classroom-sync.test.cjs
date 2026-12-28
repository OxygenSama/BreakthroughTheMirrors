'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createServer}=require('../server.cjs');
const {Platform}=require('../lib/platform.cjs');

const owner='7',id='42';
const lesson=()=>({owner,id,token:'synthetic',bearer:'classroom-only',confirmed:true,
 slides:[],presentations:[],events:[],problems:[],danmuEnabled:null});
async function service(t){
 const sockets=[],calls=[];
 const platform=new Platform({socketFactory:()=>{
  const socket=Object.assign(new EventEmitter(),{readyState:1,send(){},close(){},terminate(){}});
  sockets.push(socket);
  return socket;
 },fetcher:async url=>{calls.push(new URL(url).pathname);throw Error('unexpected remote request');}});
 platform.profile={id:owner};
 platform.enter=async()=>{
  platform.lesson=lesson();
  platform.connection='connecting';
 };
 const app=createServer({platform,port:0});
 const origin=await app.start();
 t.after(()=>new Promise(resolve=>{app.server.close(resolve);app.server.closeAllConnections();}));
 const boot=await fetch(origin+'/api/bootstrap').then(result=>result.json());
 const post=async(route,data={owner,id})=>{
  const response=await fetch(origin+'/api/'+route,{method:'POST',
   headers:{'Content-Type':'application/json','X-Local-Token':boot.token},body:JSON.stringify(data)});
  return {status:response.status,body:await response.json()};
 };
 return {app,boot,platform,calls,sockets,post};
}

test('classroom HTTP and event snapshots have a shared order and never include room credentials',async t=>{
 const {app,boot,platform,post}=await service(t);
 assert.equal((await post('enter',{id,owner:'other'})).body.code,409);
 assert(!platform.lesson);
 const entered=await post('enter');
 assert.equal(entered.status,200);
 assert(entered.body.stateSequence>boot.stateSequence);
 assert.equal(entered.body.connection,'connecting');
 assert.equal(entered.body.lesson.danmuEnabled,null);
 platform.handle({op:'hello',status:true,danmu:true});
 const live=app.state();
 assert(live.stateSequence>entered.body.stateSequence);
 assert.equal(live.connection,'connected');
 assert.equal(live.lesson.danmuEnabled,true);
 for(const snapshot of [entered.body,live]){
  assert.equal(snapshot.profile.id,owner);
  assert.equal(snapshot.lesson.id,id);
  assert(!JSON.stringify(snapshot).includes('synthetic'));
  assert(!JSON.stringify(snapshot).includes('classroom-only'));
 }
});

test('retry checks both identities, creates one socket and cannot rejoin after a leave',async t=>{
 const {platform,calls,sockets,post}=await service(t);
 await post('enter');
 platform.connection='reconnect-exhausted';
 for(const input of [{id:'other',owner},{id,owner:'other'},{id}]){
  const result=await post('room/refresh',input);
  assert.equal(result.body.code,409);
 }
 assert.equal(sockets.length,0);
 const result=await post('room/refresh');
 assert.equal(result.status,200);
 assert.equal(result.body.connection,'connecting');
 assert.equal(result.body.lesson.danmuEnabled,null);
 assert.equal((await post('room/refresh')).body.code,409);
 const left=await post('leave');
 assert.equal(left.body.lesson,null);
 assert(left.body.stateSequence>result.body.stateSequence);
 assert.equal((await post('room/refresh')).body.code,409);
 assert.equal(sockets.length,1);
 assert.deepEqual(calls,[]);
});

const app=readFileSync(require.resolve('../public/app.js'),'utf8');
function section(from,to){
 const start=app.indexOf(from),end=app.indexOf(to,start);
 assert(start>=0&&end>start,from);
 return app.slice(start,end);
}
test('an incoming classroom snapshot renders the slide, questions, AI state and event list together',()=>{
 const elements=new Map(),updates=[];
 const $=selector=>{
  if(!elements.has(selector)){
   const classes=new Set(selector==='#room'?['hidden']:[]);
   elements.set(selector,{dataset:{},setAttribute(){},replaceChildren(){this.innerHTML='';},classList:{
    contains:name=>classes.has(name),
    toggle:(name,show)=>show?classes.add(name):classes.delete(name)
   }});
  }
  return elements.get(selector);
 };
 const noop=()=>{};
 const ui=vm.createContext({
  $,URL,window:{},state:{stateSequence:1,profile:{id:owner}},
  classroomSupplements:new Map(),accountButton:$('#account'),sidebarAccountName:$('#name'),
  connectionSignature:'',showConnections:noop,renderAccountAvatar:noop,displaySchoolName:()=>'',esc:String,
  classroomMessages:{refresh(){updates.push('permissions');}},animateClassroomPanel:noop,
  syncEnterButtons:noop,settings:{},knownPublications:new Set(),drafts:new Map(),liveEventsReady:true,
  stemStates:new Map(),resetClassroomRequests:noop,setRoomInteraction:noop,classroomFullscreen:false,
  activeLessons:[],renderRoomConnection:connection=>updates.push(connection),
  renderSlides:()=>updates.push('slides'),renderProblems:()=>updates.push('questions'),
  renderClassroomAI:()=>updates.push('AI'),queueAI:()=>updates.push('queue')
 });
 vm.runInContext(section('function render(next,','let slideDownloading='),ui);
 const snapshot={stateSequence:2,profile:{id:owner},connection:'connected',
  lesson:{...lesson(),name:'课程',teacherPage:2,events:[{time:1700000000000,message:'收到题目'}]}};
 ui.render(snapshot);
 assert.deepEqual(updates,['permissions','connected','slides','questions','AI','queue']);
 assert.match($('#timeline').innerHTML,/收到题目/);
 assert.equal(ui.page,2);
 assert.equal($('#room').classList.contains('hidden'),false);
 ui.render({...snapshot,stateSequence:1,lesson:null});
 assert.equal(updates.length,6);
 assert.equal(ui.state.lesson.id,id);
 for(const map of [ui.classroomSupplements,ui.stemStates,ui.knownPublications,ui.drafts]){
  if(map.add)map.add('active');else map.set('active',true);
 }
 for(const id of ['#slide-stage','#problems'])$(id).innerHTML='classroom only';
 ui.render({...snapshot,stateSequence:3});
 assert.equal(ui.stemStates.size,1);
 assert.equal($('#problems').innerHTML,'classroom only');
 ui.render({...snapshot,stateSequence:4,lesson:null});
 for(const map of [ui.classroomSupplements,ui.stemStates,ui.knownPublications,ui.drafts])assert.equal(map.size,0);
 for(const id of ['#slide-stage','#problems','#timeline'])assert.equal($(id).innerHTML,'');
});

test('classroom timeline keeps existing rows, trims old rows and replaces changed histories',()=>{
 const host={rows:[],mutations:0,
  get childElementCount(){return this.rows.length;},
  get lastElementChild(){return {remove:()=>{this.rows.pop();this.mutations++;}};},
  set innerHTML(html){
   this.rows=html.match(/<div>.*?<\/div>/g)||[html];this.mutations++;
  },
  insertAdjacentHTML(where,html){
   assert.equal(where,'afterbegin');
   this.rows.unshift(...html.match(/<div>.*?<\/div>/g));this.mutations++;
  }
 };
 const ctx=vm.createContext({$:selector=>{assert.equal(selector,'#timeline');return host;},
  esc:text=>text.replaceAll('<','&lt;').replaceAll('>','&gt;')});
 vm.runInContext(section('function renderTimeline(','let slideDownloading='),ctx);
 const draw=ctx.renderTimeline;
 const first=[{message:'one',time:2},{message:'two',time:2},{message:'old',time:1}];
 draw(first,null);
 const same=structuredClone(first);
 draw(same,first);assert.equal(host.mutations,1);
 const next=[{message:'<new>',time:3},...same.slice(0,2)];
 draw(next,same);
 assert.equal(host.mutations,3);assert.equal(host.rows.length,3);
 assert.match(host.rows[0],/&lt;new&gt;/);assert.match(host.rows[2],/two/);
 const changed=[next[0],{message:'corrected',time:2},next[2]];
 draw(changed,next);assert.match(host.rows[1],/corrected/);
 draw(changed.slice(0,1),changed);assert.equal(host.rows.length,1);
 draw([{message:'invalid',time:'unavailable'}],changed.slice(0,1));assert.match(host.rows[0],/--:--/);
 draw([],changed);assert.match(host.rows[0],/等待课堂事件/);
 const cleared=host.mutations;draw([],[]);assert.equal(host.mutations,cleared);
});

test('a pending answer from the previous classroom cannot block or release the next queue',async()=>{
 const calls=[];
 const course=id=>({id,classroomId:'42',slides:[],problems:['1','2'].map(problem=>({
  id:problem,type:1,cover:'https://example.test/q.png',questionRevision:'r'+problem,dt:1000
 }))});
 const context=vm.createContext({
  window:{pojingClassroomQuestions:require('../public/classroom-questions.js'),pojingAIPolicy:require('../public/ai-policy.js')},
  settings:{automation:true,courseAIPolicies:{7:{42:{generate:'on',submit:'off'}}}},
  state:{profile:{id:'7'},connection:'connected',lesson:course('11')},liveEventsReady:true,connectionData:{connections:[]},
  api:(_path,body)=>new Promise(resolve=>calls.push({body,resolve})),renderProblems(){}
 });
 vm.runInContext(section('let aiReady=','function connectionModelLabel('),context);
 vm.runInContext('aiReady=true;queueAI()',context);
 const next=course('12');
 context.state.lesson=next;
 vm.runInContext('resetClassroomRequests();queueAI();queueAI()',context);
 const order=()=>calls.map(({body})=>[body.lessonId,body.problemId]);
 assert.deepEqual(order(),[['11','1'],['12','1']]);
 calls[0].resolve({answers:['A']});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(order(),[['11','1'],['12','1']]);
 assert.equal(next.aiAnswers,undefined);
 calls[1].resolve({answers:['B']});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(order(),[['11','1'],['12','1'],['12','2']]);
 calls[2].resolve({answers:['C']});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(Array.from(next.aiAnswers,x=>x.result.answers[0]),['B','C']);
 assert.equal(vm.runInContext('aiRequests.size',context),0);
});

test('in-memory drafts have the same account and classroom boundaries as session storage',()=>{
 const ui=vm.createContext({state:{profile:{id:owner}},drafts:new Map()});
 vm.runInContext(section('const draftKey=','function readAttachmentData(')+
  section('function readDraft(','const esc='),ui);
 const value={A:true};
 ui.saveDraft(id,'1',value);
 assert.equal(ui.readDraft(id,'1'),value);
 ui.saveDraft(id,'1',{B:true},'first');
 assert.equal(ui.readDraft(id,'1','second').B,undefined);
 ui.clearDraft(id,'1','second');
 assert.equal(ui.readDraft(id,'1','first').B,true);
 ui.clearDraft(id,'1','first');
 assert.equal(ui.readDraft(id,'1','first').B,undefined);
 assert.equal(ui.readDraft('99','1').A,undefined);
 ui.state.profile={id:'8'};
 assert.equal(ui.readDraft(id,'1').A,undefined);
 ui.clearDraft(id,'1');
 ui.state.profile={id:owner};
 assert.equal(ui.readDraft(id,'1'),value);
 ui.clearDraft(id,'1');
 assert.equal(ui.readDraft(id,'1').A,undefined);
});

function renderer(){
 const controls=new Map(),calls=[],request=Promise.withResolvers();
 const ui=vm.createContext({
  state:{stateSequence:1,profile:{id:owner},lesson:null},enteringRoom:null,leavingLesson:false,
  liveEventsReady:true,manuallyLeftLessons:new Set(),classroomScanRequired:new Set(),classroomEntryErrors:new Set(),
  reportCheckin(){},persistManualExits(){},syncEnterButtons(){},toast:assert.fail,
  $:name=>{
   if(!controls.has(name))controls.set(name,{dataset:{},setAttribute(key,value){this[key]=value;}});
   return controls.get(name);
  },
  api:(path,body)=>{calls.push([path,structuredClone(body)]);return request.promise;}
 });
 // Apply the real renderer's ordering guard, replacing layout with a simple assignment.
 vm.runInContext(section('function render(next,','const previousUser=')+'state=next;}'+
  section('function renderRoomConnection(','function slideImageKey(')+
  section('async function enter(','function animateDialogClose(')+
  section("$('#room-reconnect').onclick=","$('#leave').onclick="),ui);
 return {ui,calls,request,button:ui.$('#room-reconnect')};
}
for(const end of [owner,null,'8']){
 test('verification keeps the editor but only resumes pending drafts for its owner (result '+end+')',()=>{
  const {ui}=renderer();
  let saves=0;
  ui.chatSession={owner,saved:1,revision:2};
  ui.scheduleChatSave=()=>{saves++;};
  ui.state.lesson=lesson();
  const original=ui.state.profile;
  ui.render({profile:null,stateSequence:2,lesson:null,sessionRestore:{checkingOwner:owner}});
  assert.equal(ui.state.profile,original);
  assert.equal(ui.state.lesson,null);
  assert.equal(saves,0);
  ui.render({profile:end?{id:end}:null,stateSequence:3,lesson:null,sessionRestore:{}});
  assert.equal(ui.state.profile?.id??null,end);
  assert.equal(saves,end===owner?1:0);
  ui.render({profile:null,stateSequence:2,sessionRestore:{checkingOwner:owner}});
  assert.equal(ui.state.profile?.id??null,end);
  assert.equal(saves,end===owner?1:0);
 });
}
for(const end of ['connected','off','left']){
 test('a delayed enter cannot undo a newer '+end+' event',async()=>{
  const {ui,request,calls}=renderer();
  const entering=ui.enter(id);
  const latest={...ui.state,stateSequence:3,connection:end==='left'?'offline':'connected',
   lesson:end==='left'?null:{...lesson(),danmuEnabled:end==='connected',teacherPage:8}};
  ui.render(latest);
  request.resolve({...ui.state,stateSequence:2,connection:'connecting',lesson:lesson()});
  await entering;
  assert.equal(ui.state,latest);
  assert.deepEqual(calls,[['/enter',{id,owner}]]);
 });
}
test('the retry control is exclusive to exhausted retries and coalesces rapid clicks',async()=>{
 const {ui,button,request,calls}=renderer();
 ui.state.lesson=lesson();
 for(const mode of ['offline','connecting','reconnecting','connected','missing-token','reconnect-exhausted']){
  ui.state.connection=mode;
  ui.renderRoomConnection(mode);
  assert.equal(button.hidden,mode!=='reconnect-exhausted');
  if(button.hidden)await button.onclick();
 }
 assert.equal(calls.length,0);
 ui.liveEventsReady=false;
 await button.onclick();
 assert.equal(calls.length,0);
 ui.liveEventsReady=true;
 const action=button.onclick();
 await button.onclick();
 assert.equal(button.disabled,true);
 assert.deepEqual(calls,[['/room/refresh',{id,owner}]]);
 const latest={...ui.state,stateSequence:3,connection:'connected',lesson:{...lesson(),danmuEnabled:true}};
 ui.render(latest);
 request.resolve({...ui.state,stateSequence:2,connection:'connecting',lesson:lesson()});
 await action;
 assert.equal(ui.state,latest);
 assert.equal(button.disabled,false);
});
test('check-in is bound to the account that requested it, including after a user switch',async t=>{
 const {platform,post}=await service(t);
 const writes=[];
 platform.checkin=async id=>writes.push([platform.profile.id,id]);
 for(const data of [{id},{owner:'old',id}]){
  const res=await post('checkin',data);
  assert.equal(res.body.code,409);
 }
 assert.equal((await post('checkin')).body.accepted,true);
 platform.profile={id:'8'};
 assert.equal((await post('checkin')).body.code,409);
 assert.deepEqual(writes,[[owner,id]]);
});
