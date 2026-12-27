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
