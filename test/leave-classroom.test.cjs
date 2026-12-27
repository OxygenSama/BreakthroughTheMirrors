const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../public/app.js'),'utf8');
function fixture(){const nodes=new Map,calls=[],context={window:{pojingClassroomQuestions:require('../public/classroom-questions.js')},state:{profile:{id:'7'},lesson:null},liveRequest:null,manualExitAt:0,leavingLesson:false,activeLessons:[],enteringRoom:null,sortLiveLessons:require('../public/checkin-schedule.js').sortLessons,settings:{automation:true,checkin:'immediate'},manuallyLeftLessons:new Set,confirmedLessons:new Set,classroomScanRequired:new Map,classroomEntryErrors:new Set,checkinResults:new Map,checkinNotices:new Map,autoAttempted:new Set,checkinSchedule:{sync(){}},setRefreshBusy(button,busy){button.disabled=busy;},$:id=>{if(!nodes.has(id))nodes.set(id,{dataset:{},querySelectorAll:()=>[],getClientRects:()=>[]});return nodes.get(id);},$$:()=>[],esc:String,task:fn=>fn,toast(){},tab(){},animateCourseEntry:async()=>{},render(next){context.state=next;},clearDraft(){},api:async(route,body)=>{calls.push(route);if(route==='/lessons')return {lessons:[{id:'1',rawJoined:false},{id:'2',rawJoined:false}]};if(route==='/enter')return {lesson:{id:body.id}};if(route==='/state')return {profile:{id:'7'},lesson:null};return {};}};vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function refresh('),source.indexOf('function animateDialogClose(')),context);vm.runInContext(source.slice(source.indexOf('function manualExitKey('),source.indexOf("$('#leave').onclick")),context);return {context,calls};}
test('a manually left lesson is excluded from automatic entry on all subsequent refreshes',async()=>{const {context:c,calls}=fixture();c.manuallyLeftLessons.add('1');c.manuallyLeftLessons.add('2');await c.refresh();await c.refresh();assert(!calls.some(route=>route==='/enter'||route==='/checkin'));});
test('refreshing live classrooms with automatic check-in off performs no check-in',async()=>{
 const {context,calls}=fixture();
 const {mergeSettings}=require('../public/settings.js');
 context.settings=mergeSettings({checkin:'off',delayedCheckin:true});
 await context.refresh();
 assert.deepEqual(calls,['/lessons']);
});
test('automatic check-in reports a cooldown once and reports success after retry',async()=>{
 const {context:c}=fixture(),notices=[];
 let coolingDown=true;
 c.toast=message=>notices.push(message);
 c.api=async route=>{
  if(route==='/lessons')return {lessons:[{id:'1',name:'示例课程',rawJoined:false}]};
  if(coolingDown)throw Object.assign(Error('稍后重试'),{code:429});
  return {accepted:true};
 };
 await c.refresh();
 await c.refresh();
 assert.deepEqual(notices,['「示例课程」签到失败：稍后重试']);
 assert.equal(c.checkinResults.get('1'),'签到失败：稍后重试');
 coolingDown=false;
 await c.refresh();
 assert.deepEqual(notices,['「示例课程」签到失败：稍后重试','「示例课程」签到成功']);
 assert.equal(c.checkinResults.get('1'),'签到成功');
});
test('delayed check-in holds each lesson for a minute after discovery and submits only once',async()=>{
 const {context,calls}=fixture();
 const schedule=require('../public/checkin-schedule.js').createDelaySchedule();
 let now=10_000, wakeAt;
 context.Date={now:()=>now};
 context.delayedCheckins={...schedule,wakeAt:deadline=>{wakeAt=deadline;}};
 context.settings.delayedCheckin=true;
 await context.refresh();
 assert.equal(wakeAt,70_000);
 now=69_999;
 await context.refresh();
 assert(!calls.includes('/checkin'));
 assert.equal(wakeAt,70_000);
 now=70_000;
 await context.refresh();
 await context.refresh();
 assert.equal(calls.filter(route=>route==='/checkin').length,2);
 assert(!calls.includes('/enter'));
});
test('manual exit blocks entry before sending leave and the refresh cannot pull the user back in',async()=>{const {context:c,calls}=fixture();c.state.lesson={id:'1',problems:[]};c.api=async route=>{calls.push(route);if(route==='/leave'){assert(c.manuallyLeftLessons.has('1'));assert(c.leavingLesson);return {};}if(route==='/state')return {profile:{id:'7'},lesson:null};if(route==='/lessons')return {lessons:[{id:'1',rawJoined:true}]};throw Error(route);};await c.leaveClassroom();await c.refresh();assert.equal(c.state.lesson,null);assert(!calls.includes('/enter'));assert.equal(c.leavingLesson,false);});
test('an unsigned lesson cannot switch the classroom; explicit re-entry restores a manually left lesson',async()=>{
 const {context:c,calls}=fixture();
 c.state.lesson={id:'3',problems:[]};
 c.manuallyLeftLessons.add('1');
 await c.refresh();
 assert.deepEqual(calls,['/lessons','/checkin']);
 assert.equal(c.state.lesson.id,'3');
 await c.enter('1');
 assert.equal(c.state.lesson.id,'1');
 assert(!c.manuallyLeftLessons.has('1'));
});
test('failed leave or failed manual entry preserves the appropriate entry intent',async()=>{const {context:c}=fixture();c.state.lesson={id:'1',problems:[]};c.api=async()=>{throw Error('offline');};await assert.rejects(c.leaveClassroom(),/offline/);assert(!c.manuallyLeftLessons.has('1'));assert(!c.leavingLesson);c.manuallyLeftLessons.add('1');await assert.rejects(c.enter('1'),/offline/);assert(c.manuallyLeftLessons.has('1'));});
test('a scan requirement waits for server-reported entry without repeating automatic check-in',async()=>{
 const {context:c,calls}=fixture(),notices=[];
 const status={};
 const button={dataset:{enter:'1'},removeAttribute(){},setAttribute(){},closest:()=>({querySelector:selector=>selector==='.lesson-verification'?status:null})};
 c.$$=()=>[button];
 c.toast=message=>notices.push(message);
 let locallyJoined=false,serverJoined=false;
 c.api=async(route,body)=>{
  calls.push(route);
  if(route==='/lessons')return {lessons:[{id:'1',rawJoined:locallyJoined||serverJoined,serverJoined}]};
  if(route==='/checkin')throw Object.assign(Error('scan required'),{code:50070});
  if(route==='/enter'&&serverJoined)return {lesson:{id:body.id}};
  throw Error('unexpected route '+route);
 };
 await c.refresh();
 assert.equal(c.classroomScanRequired.get('1'),false);
 assert.equal(button.textContent,'扫码后进入');
 assert.equal(status.textContent,'请用手机扫描老师投屏的动态二维码。');
 c.autoAttempted.clear();
 await c.refresh();
 locallyJoined=true;
 await c.refresh();
 assert.equal(button.textContent,'扫码后进入');
 serverJoined=true;
 await c.refresh();
 assert.equal(button.textContent,'进入课堂');
 assert.equal(status.textContent,'雨课堂已同步入班。');
 assert.equal(c.state.lesson,null);
 assert.deepEqual(calls,['/lessons','/checkin','/lessons','/lessons','/lessons']);
 assert.deepEqual(notices,['请用手机扫描老师投屏的动态二维码。']);
 await c.enter('1');
 assert.equal(c.state.lesson.id,'1');
 assert(!c.classroomScanRequired.has('1'));
});
test('a rejected manual entrance requires an explicit retry',async()=>{
 const {context:c,calls}=fixture();
 const status={};
 const button={dataset:{enter:'1'},removeAttribute(){},setAttribute(){},closest:()=>({querySelector:selector=>selector==='.lesson-verification'?status:null})};
 c.$$=()=>[button];
 c.activeLessons=[{id:'1',rawJoined:true,serverJoined:true}];
 c.api=async route=>{
  calls.push(route);
  if(route==='/lessons')return {lessons:c.activeLessons};
  throw Object.assign(Error('scan required'),{code:50070});
 };
 await assert.rejects(c.enter('1'),/scan required/);
 await c.refresh();
 assert.equal(c.classroomScanRequired.get('1'),true);
 assert.equal(status.textContent,'请用手机扫描老师投屏的动态二维码。');
 assert.deepEqual(calls,['/enter','/lessons']);
 c.api=async()=>({lesson:{id:'1'}});
 await c.enter('1');
 assert.equal(c.state.lesson.id,'1');
 assert(!c.classroomScanRequired.has('1'));
});

test('the scan sync button reads status without checking in or entering any classroom',async()=>{
 const {context:c,calls}=fixture();
 const status={},syncButton={setAttribute(){}};
 const enterButton={
  dataset:{enter:'1'},removeAttribute(){},setAttribute(){},
  closest:()=>({querySelector:selector=>selector==='[data-sync-scan]'?syncButton:status})
 };
 c.$$=()=>[enterButton];
 c.$('#lessons').querySelectorAll=selector=>selector==='[data-sync-scan]'?[syncButton]:[enterButton];
 let joined=false;
 c.settings.checkin='off';
 c.classroomScanRequired.set('1',false);
 c.api=async route=>{
  calls.push(route);
  assert.equal(route,'/lessons');
  return {lessons:[{id:'1',name:'动态课堂',serverJoined:joined,rawJoined:joined},{id:'2',name:'普通课堂',rawJoined:false}]};
 };
 await c.refresh();
 assert.equal(syncButton.hidden,false);
 assert.equal(syncButton.disabled,false);
 c.settings.checkin='immediate';
 joined=true;
 const pending=syncButton.onclick();
 assert.equal(syncButton.disabled,true);
 await pending;
 assert.deepEqual(calls,['/lessons','/lessons']);
 assert.equal(syncButton.hidden,true);
 assert.equal(enterButton.textContent,'进入课堂');
 assert.equal(status.textContent,'雨课堂已同步入班。');
 assert.equal(c.state.lesson,null);
});

test('manual reentry and repeated failures share one check-in notice per lesson and outcome',async()=>{
 const {context:c}=fixture(),notices=[];
 c.toast=message=>notices.push(message);
 c.activeLessons=[{id:'1',name:'示例课程'}];
 c.showEnterError('1',Object.assign(Error('稍后重试'),{checkinFailed:true}));
 c.showEnterError('1',Object.assign(Error('仍需重试'),{checkinFailed:true}));
 assert.equal(c.checkinResults.get('1'),'签到失败：仍需重试');
 c.api=async()=>({lesson:{id:'1',name:'示例课程',confirmed:true}});
 await c.enter('1');
 await c.enter('1');
 assert.deepEqual(notices,['「示例课程」签到失败：稍后重试','「示例课程」签到成功']);
 assert.equal(c.checkinResults.get('1'),'签到成功');
 c.reportCheckin('2',null,{name:'其他课堂'});
 assert.equal(notices.at(-1),'「其他课堂」签到成功');
});
test('refresh reconciles uncertain attendance without repeating a dispatched check-in',async()=>{
 for(const error of [Error('disconnected'),{code:503},{code:409,status:400,unconfirmed:true},{code:-1,unconfirmed:true}]){
  const {context:c}=fixture(),writes=[],notices=[];
  let joined=false;
  c.toast=message=>notices.push(message);
  c.api=async(route,data)=>{
   if(route==='/lessons')return {lessons:[{id:'1',name:'课程',rawJoined:joined,serverJoined:joined}]};
   assert.equal(route,'/checkin');
   writes.push([data.id,data.owner]);
   throw error;
  };
  await c.refresh();
  await c.refresh();
  assert.match(c.checkinResults.get('1'),/结果待确认/);
  joined=true;
  await c.refresh({checkin:false});
  await c.refresh();
  assert.equal(c.checkinResults.get('1'),'签到成功');
  assert.equal(c.classroomEntryErrors.has('1'),false);
  assert.deepEqual(writes,[['1','7']]);
  assert.equal(notices.length,2);
 }
});
test('a local mutation lock can retry, a remote rejection with the same code cannot',async()=>{
 for(const status of [400,409]){
  const {context:c}=fixture();
  let writes=0;
  c.api=async route=>{
   if(route==='/lessons')return {lessons:[{id:'1',rawJoined:false}]};
   if(++writes===1)throw Object.assign(Error('busy'),{code:409,status});
   return {accepted:true};
  };
  await c.refresh();
  await c.refresh();
  await c.refresh();
  assert.equal(writes,status===409?2:1);
 }
});
test('an uncertain check-in offers a read-only status check before manual entry',async()=>{
 const {context:c,calls}=fixture();
 const actions=()=>({classList:{toggle(name,on){this[name]=on;}},removeAttribute(){},setAttribute(){}});
 const notices=[];
 c.toast=message=>notices.push(message);
 const status={},sync=Object.assign(actions(),{dataset:{syncScan:'1'}}),enter=Object.assign(actions(),{
  dataset:{enter:'1'},closest:()=>({querySelector:selector=>selector==='[data-sync-scan]'?sync:status})
 });
 c.$$=()=>[enter];
 c.$('#lessons').querySelectorAll=selector=>selector==='[data-sync-scan]'?[sync]:[enter];
 let joined=false;
 c.api=async route=>{
  calls.push(route);
  if(route==='/checkin')throw Object.assign(Error('timeout'),{unconfirmed:true,code:-1});
  if(route==='/lessons')return {lessons:[{id:'1',serverJoined:joined,rawJoined:joined}]};
  throw Error('unexpected write');
 };
 await c.refresh();
 assert.equal(enter.textContent,'手动进班');
 assert.equal(enter.classList.secondary,true);
 assert.equal(sync.hidden,false);
 assert.equal(sync.classList.primary,true);
 assert.equal(sync.textContent,'同步签到状态');
 await sync.onclick();
 assert.match(notices.at(-1),/官方小程序核对/);
 joined=true;
 const pending=sync.onclick();
 assert.equal(enter.disabled,true);
 await pending;
 assert.equal(sync.hidden,true);
 assert.equal(enter.classList.primary,true);
 assert.equal(enter.textContent,'进入课堂');
 assert.equal(status.textContent,'签到成功');
 assert.deepEqual(calls,['/lessons','/checkin','/lessons','/lessons']);
});
