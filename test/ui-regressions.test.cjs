const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
function autoRefreshFixture(random){
 let now=100000;
 const timers=[];
 const context=vm.createContext({
  Date:{now:()=>now},Math:{max:Math.max,min:Math.min,floor:Math.floor,random},
  setTimeout(callback,delay){timers.push({callback,delay});}
 });
 vm.runInContext(source.slice(source.indexOf('function refreshDelay('),source.indexOf('const navigationPending=')),context);
 return {...context,timers,runTimer(){const {callback,delay}=timers.shift();now+=delay;return callback();}};
}
test('auto refresh samples a new delay and waits for the in-flight refresh',async()=>{
 const samples=[.25,.75];
 const {scheduleAutoRefresh,timers,runTimer}=autoRefreshFixture(()=>samples.shift());
 let finish;
 scheduleAutoRefresh(30000,()=>new Promise(resolve=>{finish=resolve;}));
 assert.equal(timers[0].delay,31500);
 const run=runTimer();
 assert.equal(timers.length,0);
 finish();
 await run;
 assert.equal(timers[0].delay,34500);
});
test('automatic refresh honors a server retry deadline before adding bounded jitter',async()=>{
 const {scheduleAutoRefresh,timers,runTimer}=autoRefreshFixture(()=>.5);
 const limited=Object.assign(Error('rate limited'),{code:429,retryAt:190000});
 let surfaced;
 scheduleAutoRefresh(30000,async()=>{throw limited;},error=>{surfaced=error;});
 assert.equal(timers[0].delay,33000);
 await runTimer();
 assert.equal(surfaced,limited);
 assert.equal(timers[0].delay,60000);
});
test('manual classroom AI retry works before the pending state event is cleared',async()=>{
 const state={lesson:{id:'room',aiAnswers:[]}};
 const timeout=Object.assign(Error('模型响应超时（90 秒）'),{searchStatus:'found'});
 let requests=0;
 const api=async()=>{
  if(++requests===1){
   state.lesson.aiAnswers=[{problemId:'p1',pending:true,searchStatus:'found'}];
   throw timeout;
  }
  return {answers:['a']};
 };
 const context=vm.createContext({
  window:{pojingClassroomQuestions:require('../public/classroom-questions.js')},
  state,api,aiRequestKey:id=>id,aiRequests:new Map,aiAttempted:new Map,renderProblems(){}
 });
 vm.runInContext(source.slice(source.indexOf('async function solveAI('),source.indexOf('function queueAI(')),context);
 await context.solveAI('p1');
 assert.equal(context.aiAttempted.get('p1').message,timeout.message);
 await context.solveAI('p1');
 assert.deepEqual(state.lesson.aiAnswers[0].result.answers,['a']);
 assert.equal(requests,2);
});
test('sidebar paints the cached avatar first and reuses its image element when the picture matches',async()=>{
 const hidden=()=>({hidden:true,toggle(_name,value){this.hidden=value;}});
 let displayed;
 class Avatar{
  id='account-avatar';alt='';complete=true;naturalWidth=96;classList=hidden();
  hasAttribute(){return !!this.src;}
  removeAttribute(){delete this.src;}
  async decode(){}
  replaceWith(image){displayed=image;}
 }
 displayed=new Avatar;
 const fallback={classList:hidden()},account={classList:{contains:()=>true}};
 const responses=[];
 const context=vm.createContext({
  $:id=>({'#account':account,'#account-avatar':displayed,'#account-avatar-fallback':fallback})[id],
  Image:Avatar,
  api:path=>new Promise(resolve=>responses.push({path,resolve}))
 });
 vm.runInContext(source.slice(source.indexOf("const accountButton = $('#account')"),source.indexOf('async function refreshAccountProfile(')),context);
 const user={id:'7',name:'同学',avatar:'https://example.org/fixed-avatar'};
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 context.renderAccountAvatar(user);
 assert.equal(responses[0].path,'/account/avatar');
 responses.shift().resolve({data:'original'});
 await settle();
 assert.equal(responses[0].path,'/account/avatar?refresh=1');
 assert.equal(displayed.src,'original');
 assert.equal(fallback.classList.hidden,true);
 const original=displayed;
 responses.shift().resolve({data:'original'});
 await settle();
 assert.equal(displayed,original);
 context.renderAccountAvatar(user,true);
 await settle();
 responses.shift().resolve({data:'replacement'});
 await settle();
 assert.equal(displayed.src,'replacement');
 assert.notEqual(displayed,original);
 context.renderAccountAvatar({id:'8',name:'新账号'});
 assert.equal(displayed.src,undefined);
 assert.equal(fallback.classList.hidden,false);
});
test('page-number dragging survives touch capture transfer and allows the next tap',()=>{
 const handlers=new Map,button={};
 const strip={dataset:{},scrollLeft:0,scrollWidth:700,clientWidth:200,
  addEventListener(type,listener){handlers.set(type,listener);},
  setPointerCapture(){},
  scrollTo({left}){this.scrollLeft=left;}
 };
 const context=vm.createContext({strip,cancelAnimationFrame(){},reducedMotion:()=>true});
 vm.runInContext(source.slice(source.indexOf('function attachPagerDrag('),source.indexOf("attachPagerDrag($('#thumbnails'))"))+
  'attachPagerDrag(strip);',context);
 const send=(type,data={})=>handlers.get(type)({pointerType:'touch',isPrimary:true,button:0,pointerId:1,
  clientX:180,clientY:10,timeStamp:10,...data});
 send('pointerdown',{target:button});
 send('pointermove',{target:button,clientX:150,timeStamp:25});
 send('lostpointercapture',{target:button});
 send('pointermove',{target:strip,clientX:90,timeStamp:40});
 assert.equal(strip.scrollLeft,90);
 assert.equal(strip.dataset.dragging,'true');
 send('pointerup',{target:strip});
 assert.equal(strip.dataset.dragging,undefined);
 const click=detail=>{
  let prevented=false;
  send('click',{detail,preventDefault(){prevented=true;},stopImmediatePropagation(){}});
  return prevented;
 };
 assert.equal(click(0),false);
 assert.equal(click(1),true);
 send('pointerdown',{target:button});
 send('pointermove',{target:strip,clientX:120,timeStamp:25});
 send('pointerup',{target:strip});
 send('pointerdown',{target:button});
 send('pointerup',{target:button});
 assert.equal(click(1),false);
});
test('later scans archive backfilled notices and keep recent unread and explicit read states',()=>{
 const now=Date.UTC(2026,10,21),recent=now-1000,old=now-2*86400000;
 let saved=JSON.stringify({
  entries:[{id:'homework:old',at:old,read:false},{id:'announcement:recent',at:recent,read:false}],
  pending:['homework:old'],nav:true,baseline:true,
 });
 const context=vm.createContext({
  state:{profile:{id:'7'}},Date:{now:()=>now},renderNotices(){},
  localStorage:{getItem:()=>saved,setItem:(_key,value)=>{saved=value;}},
  $:()=>({classList:{contains:()=>true,toggle(){}}}),
 });
 vm.runInContext(source.slice(source.indexOf('let localNotices='),source.indexOf('function notificationDate(')),context);
 const entry=id=>JSON.parse(saved).entries.find(item=>item.id===id);
 context.loadLocalNotices();
 assert.equal(entry('homework:old').read,true);
 assert.equal(entry('announcement:recent').read,false);
 assert.deepEqual(JSON.parse(saved).pending,[]);
 assert.equal(JSON.parse(saved).nav,false);

 context.recordHomeworkNotices([
  {id:'already-published',publishedAt:recent},
  {id:'late-from-baseline',publishedAt:recent},
 ],['already-published','late-from-baseline']);
 assert.equal(entry('homework:already-published').read,true);
 assert.equal(entry('homework:late-from-baseline').read,true);
 assert.deepEqual(JSON.parse(saved).pending,[]);
 assert.equal(JSON.parse(saved).nav,false);
 assert.equal(entry('announcement:recent').read,false);

 context.recordHomeworkNotices([{id:'today',publishedAt:recent}]);
 context.recordHomeworkNotices([{id:'backfill',publishedAt:old},{id:'undated',deadline:now+86400000}]);
 context.recordCourseNotices([{id:'announcement:undated',at:null}]);
 assert.equal(entry('homework:backfill').read,true);
 assert.equal(entry('homework:undated').read,true);
 assert.equal(entry('announcement:undated').read,true);
 assert.equal(entry('homework:today').read,false);
 assert.deepEqual(JSON.parse(saved).pending,['homework:today']);

 context.recordHomeworkNotices([{id:'today',publishedAt:old}],['today']);
 assert.equal(entry('homework:today').at,old);
 assert.equal(entry('homework:today').read,false);
 assert.deepEqual(JSON.parse(saved).pending,['homework:today']);

 context.markNoticesRead('homework:today');
 context.loadLocalNotices();
 context.recordHomeworkNotices([{id:'today',publishedAt:recent}],['today']);
 assert.equal(entry('homework:today').read,true);
});
test('an exam refresh forwards existing IDs after an older list request finishes',async()=>{
 let release;
 const calls=[],notices=[],nodes=new Map();
 const c=vm.createContext({
  $:id=>{
   if(!nodes.has(id))nodes.set(id,{classList:{contains:()=>false}});
   return nodes.get(id);
  },
  state:{profile:{id:'7'}},homeworkLoading:false,homeworkRefreshPending:false,
  homeworkMode:'pending',homeworkCache:[],Date,
  setRefreshBusy(button,busy){button.disabled=busy;},
  viewingHomeworkHistory:()=>false,
  recordHomeworkNotices(items,existingIds){notices.push({items,existingIds});},
  renderHomework(){},
  loadHomeworkJobs:async()=>{},
  api:route=>{
   calls.push(route);
   if(calls.length===1)return new Promise(resolve=>release=resolve);
   return Promise.resolve({items:[{id:'existing'},{id:'new'}],existingIds:['existing']});
  },
 });
 vm.runInContext(source.slice(source.indexOf('async function loadHomework('),source.indexOf('async function openHomework(')),c);
 const old=c.loadHomework();
 await c.loadHomework({force:true});
 release({items:[]});
 await old;
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['/homework','/homework?refresh=1']);
 assert.deepEqual(notices,[
  {items:[],existingIds:undefined},
  {items:[{id:'existing'},{id:'new'}],existingIds:['existing']},
 ]);
 assert.deepEqual(c.homeworkCache,[{id:'existing'},{id:'new'}]);
});
test('logout resets API form fields and selectors instead of retaining the previous account',()=>{
 const elements=Object.fromEntries(['id','name','url','model','key'].map(name=>[name,{value:'previous-account-data'}]));
 const nodes=new Map;
 const get=id=>{if(!nodes.has(id))nodes.set(id,{classList:{toggle(){},add(){}},elements,reset(){for(const field of Object.values(elements))field.value='';}});return nodes.get(id);};
 const context={$:get,state:{profile:null},connectionSignature:'',connectionForm:get('#ai-form'),connectionModels:['old-model'],aiReady:true,window:{syncSelects(){}},renderCoursePolicies(){},renderClassroomAI(){},syncChatModels(){},showFormErrors(){},renderConnectionModels(){},esc:String};vm.createContext(context);
 context.window.pojingForms=require('../public/form-validation.js');
 Object.assign(context,{connectionWrite:null,connectionTest:null,savedConnection:null,enteredKeyAddress:''});
 vm.runInContext(source.slice(source.indexOf('function cancelConnectionTest('),source.indexOf('function hasUnsavedConnection('))+
  source.slice(source.indexOf('function editConnection('),source.indexOf("$('#ai-connections').onchange")),context);
 context.showConnections({configured:false,connections:[]});
 for(const field of Object.values(elements))assert.equal(field.value,'');
 assert.equal(get('#api-account-controls').disabled,true);assert.equal(get('#ai-connections').innerHTML,'');assert.equal(context.aiReady,false);
 assert.equal(context.connectionModels.length,0);assert.equal(get('#ai-delete-slot').inert,true);
});

test('the API form keeps a typed key only at the chosen destination, without retaining the key in the saved data',()=>{
 const values={name:'test',url:'https://provider.example/v1',key:''};
 const elements=Object.fromEntries(Object.entries(values).map(([name,value])=>[name,{value}]));
 const messages=[],savedConnection={name:values.name,url:values.url,hasKey:true,models:['a']};
 const c=vm.createContext({window:{pojingForms:require('../public/form-validation.js')},
  connectionForm:{elements},savedConnection,enteredKeyAddress:'',state:{profile:{id:'7'}},
  connectionModels:['a'],modelInput:{value:''},toast:message=>messages.push(message)});
 vm.runInContext(source.slice(source.indexOf('function updateConnectionKeyHint('),source.indexOf("connectionForm.addEventListener('input'")),c);
 c.updateConnectionKeyHint();
 assert.equal(c.hasUnsavedConnection(),false);
 assert.equal(elements.key.placeholder,'留空保留原密钥');
 elements.key.value='typed-fixture';
 c.updateConnectionKeyHint(true);
 assert.equal(c.hasUnsavedConnection(),true);
 elements.url.value=values.url+'/chat/completions/';
 c.updateConnectionKeyHint();
 assert.equal(elements.key.value,'typed-fixture');
 elements.url.value='https://other.example/v1';
 assert.equal(c.updateConnectionKeyHint(),false);
 assert.equal(elements.key.value,'');
 assert.match(elements.key.placeholder,/不使用密钥/);
 assert.equal(messages.length,1);
 assert(!JSON.stringify([messages,savedConnection]).includes('typed-fixture'));
 elements.url.value=values.url;
 c.updateConnectionKeyHint();
 assert.equal(c.hasUnsavedConnection(),false);
 c.connectionModels.push('b');
 assert.equal(c.hasUnsavedConnection(),true);
});

test('a pending connection write cannot replace a new account or unlock another save',async()=>{
 const first=Promise.withResolvers(),second=Promise.withResolvers();
 const applied=[],controls={},select={},pending=[first,second];
 const c=vm.createContext({
  state:{profile:{id:'7'}},connectionWrite:null,savedConnection:{id:'old'},window:{syncSelects(){}},
  $:selector=>selector==='#api-account-controls'?controls:select,
  api:()=>pending.shift().promise,cancelConnectionTest(){},showConnections:value=>applied.push(value)
 });
 vm.runInContext(source.slice(source.indexOf('async function writeConnection('),source.indexOf('connectionForm.onsubmit=')),c);
 const a=c.writeConnection('config',{owner:'7'});
 assert(controls.disabled);
 assert.equal(await c.writeConnection('select',{owner:'7'}),false);
 c.state.profile.id='8';
 c.connectionWrite=null;
 const b=c.writeConnection('config',{owner:'8'});
 first.resolve('previous');
 assert.equal(await a,false);
 assert(controls.disabled);
 assert.deepEqual(applied,[]);
 second.resolve('new');
 assert.equal(await b,true);
 assert(!controls.disabled);
 assert.deepEqual(applied,['new']);
 c.api=async()=>{throw Error('save failed');};
 await assert.rejects(c.writeConnection('select',{owner:'8'}),/save failed/);
 assert.equal(select.value,'old');
 assert(!controls.disabled);
});

function logoutFixture({save=async()=>true,discard=false}={}){
 const calls=[],nodes=new Map();
 const context={
  state:{profile:{id:'one'}},chatSession:{owner:'one'},
  window:{pojingFlushChatDrafts:async()=>{calls.push('save');return save();}},
  api:async(path,body)=>{if(path==='/logout')assert.equal(body.owner,'one');calls.push(path);return {profile:null};},
  render(){calls.push('render');},autoAttempted:new Set(),drafts:new Map(),aiAttempted:new Set(),
  $:id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);},
  confirmDraftLogout:async()=>{calls.push('confirm');return discard;},
  dismissAnimated:async()=>calls.push('close-profile'),tab:()=>calls.push('home'),showLogin:()=>calls.push('login')
 };
 vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('let loggingOut='),source.indexOf('function confirmDraftLogout(')),context);
 return {calls,context};
}

test('logout saves drafts and opens QR login only after closing the profile dialog',async()=>{
 const f=logoutFixture();
 await f.context.logoutAccount();
 assert.deepEqual(f.calls,['save','/logout','/state','render','close-profile','home','login']);
});

test('logging out after an incomplete draft requires explicit discard',async()=>{
 for(const discard of [false,true]){
  const f=logoutFixture({save:async()=>false,discard});
  await f.context.logoutAccount();
  assert.deepEqual(f.calls.slice(0,2),['save','confirm']);
  assert.equal(f.calls.includes('/logout'),discard);
  assert.equal(f.calls.includes('login'),discard);
 }
});

test('a late draft response cannot log out a replacement session or send duplicate logouts',async()=>{
 const pending=Promise.withResolvers(),f=logoutFixture({save:()=>pending.promise});
 const first=f.context.logoutAccount();
 await f.context.logoutAccount();
 f.context.chatSession={owner:'one'};
 pending.resolve(true);
 await first;
 assert.deepEqual(f.calls,['save']);
});
test('course navigation preserves the complete card markup on success and failure',async()=>{
 const context={navigationPending:new WeakSet,toast(){},setTimeout(){}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function task('),source.indexOf('function tab(')),context);
 const button={tagName:'BUTTON',innerHTML:'<span>图标</span><strong>课程</strong><small>教师</small><span>→</span>',matches:()=>true,classList:{add(){throw Error('card feedback should not run');},remove(){}}};
 const before=button.innerHTML;
 await context.task(async()=>{})({currentTarget:button});assert.equal(button.innerHTML,before);assert.equal(button.disabled,undefined);
 await context.task(async()=>{throw Error('navigation failed');})({currentTarget:button});assert.equal(button.innerHTML,before);
});
test('regular action feedback restores original child markup',async()=>{
 const context={navigationPending:new WeakSet,toast(){},setTimeout(){}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function task('),source.indexOf('function tab(')),context);
 const button={tagName:'BUTTON',innerHTML:'<svg></svg>测试连接',matches:()=>false,classList:{add(){},remove(){}}};
 await context.task(async()=>{})({currentTarget:button});assert.equal(button.innerHTML,'<svg></svg>测试连接');assert.equal(button.disabled,false);
});
test('classroom actions use the two-state switch and omit retired settings',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 for(const id of ['auto-checkin','delayed-checkin']){
  const checkin=html.match(new RegExp('<input\\b[^>]*\\bid="'+id+'"[^>]*>'))?.[0];
  assert.ok(checkin);
  assert.match(checkin,/\brole="switch"/);
  assert.match(checkin,new RegExp('aria-labelledby="'+id+'-label"'));
  assert.doesNotMatch(checkin,/\baria-disabled="true"/);
  assert.doesNotMatch(checkin,/\s(?:checked|disabled)(?:\s|=|>)/);
 }
 for(const id of ['startup-automation-setting','overtime-setting','rollcall-setting','checkin-mode','homework-notify'])assert(!html.includes('id="'+id+'"'));
 assert(html.includes('id="allow-retry"'));
});
test('both check-in switches persist the setting and refresh only when automatic sign-in is enabled',async()=>{
 const controls={'#auto-checkin':{},'#delayed-checkin':{}},settings={checkin:'off',delayedCheckin:false};
 const saved=[];
 let refreshes=0,resets=0;
 const context={$:selector=>controls[selector],settings,state:{profile:{id:'7'}},
  refresh:async()=>{refreshes++;},saveSettings:()=>saved.push({...settings}),
  delayedCheckins:{reset:()=>{resets++;}},toast:()=>assert.fail('unexpected toast')};
 const start=source.indexOf('function applyCheckinPreference()'),end=source.indexOf('let qrGenerating=',start);
 vm.runInNewContext(source.slice(start,end),context);
 const change=(id,checked)=>controls[id].onchange({currentTarget:{checked}});
 change('#delayed-checkin',true);
 change('#auto-checkin',true);
 change('#auto-checkin',false);
 assert.deepEqual(saved,[{checkin:'off',delayedCheckin:true},{checkin:'immediate',delayedCheckin:true},{checkin:'off',delayedCheckin:true}]);
 assert.equal(refreshes,1);
 assert.equal(resets,3);
});
test('official course view uses native rounded clipping and respects updated bounds',async()=>{
 let radius,bounds,now=0;const children=new Set,pending=new Map;let timerId=0;
 const storage={clearStorageData:async()=>{},cookies:{set:async()=>{}}};
 class FakeView{constructor(){this.webContents={on(){},setWindowOpenHandler(){},loadURL:async()=>{},close(){}};}setBorderRadius(value){radius=value;}setBounds(value){bounds=value;}}
 const context={module:{exports:{}},URL,clearTimeout:id=>pending.delete(id),setTimeout:fn=>{pending.set(++timerId,fn);return timerId;},Date:{now:()=>now},require:name=>name==='./text-menu.cjs'?{attachTextMenu(){}}:name==='electron'?({WebContentsView:FakeView,session:{fromPartition:()=>storage}}):require('node:module').createRequire(require.resolve('../electron/official.cjs'))(name)};vm.createContext(context);
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../electron/official.cjs'),'utf8'),context);
 const window={getContentSize:()=>[1200,900],contentView:{addChildView:view=>children.add(view),removeChildView:view=>children.delete(view)}};
 const official=context.module.exports.officialCourses(window,()=> 'sessionid=test');
 await official.open({id:'42',reveal:false,bounds:{x:100,y:150,width:1000,height:650}});assert.equal(radius,12);assert.equal(bounds.y,150);assert.equal(children.size,0);official.show({motion:{start:0,duration:320,distance:16}});assert.equal(bounds.y,166);now=160;const first=pending.values().next().value;first();assert.equal(bounds.y,152);now=320;for(const fn of pending.values())fn();assert.equal(children.size,1);assert.equal(bounds.y,150);assert.equal(bounds.height,650);
 official.resize({x:100,y:120,width:1000,height:700});assert.equal(bounds.y,120);assert.equal(bounds.height,700);
 official.hide();assert.equal(children.size,0);official.show();assert.equal(children.size,1);await official.clear();assert.equal(children.size,0);
});

test('official course entry animates before a slow load and reveals the loaded page at rest',async()=>{
 const calls=[],entry=Promise.withResolvers(),load=Promise.withResolvers();
 const elements=new Map();
 const $=selector=>{
  if(!elements.has(selector))elements.set(selector,{
   classList:{contains:()=>selector==='#homework-page',add(){},remove(){}},
   setAttribute(){},getBoundingClientRect:()=>({x:80,y:110,width:600,height:470})
  });
  return elements.get(selector);
 };
 $('main').animate=()=>{calls.push('animate');return {finished:entry.promise};};
 const desktop={
  openCourse(options){assert.equal(options.bounds.y,110);assert.equal(options.reveal,false);calls.push('load');return load.promise;},
  courseBounds(){calls.push('position');},
  showCourse(...options){assert.equal(options.length,0);calls.push('show');}
 };
 const context=vm.createContext({$,officialHomework:null,renderOfficialAI(){},syncOfficialOverlays(){},courseCache:[],reducedMotion:()=>false,
  tab:page=>calls.push(page),document:{querySelector:()=>null},
  window:{pojingDesktop:desktop,pojingMotion:require('../public/ui-motion.js')}
 });
 vm.runInContext(source.slice(source.indexOf('let courseTransition='),source.indexOf("$('#courses-login')?.addEventListener")),context);
 const opened=context.openOfficial('42');
 assert.deepEqual(calls,['official-page','animate','load']);
 entry.resolve();
 load.resolve({opened:true});
 await opened;
 assert.deepEqual(calls,['official-page','animate','load','position','show']);
});

function paperOverlay({compact=false,official=true}={}){
 const calls=[];
 const media={matches:compact,addEventListener(name,fn){assert.equal(name,'change');this.resize=fn;}};
 const input={focus({preventScroll}){assert(preventScroll);calls.push('focus');}};
 function surface(label){
  const classes=new Set();
  return {open:false,modal:false,classList:{
   add:key=>classes.add(key),remove:key=>classes.delete(key),contains:key=>classes.has(key),
   toggle(key,on){if(on)classes.add(key);else classes.delete(key);}
  },contains:el=>el===input,show(){assert(!this.open);this.open=true;calls.push(label+' side');},
  showModal(){assert(!this.open);this.open=this.modal=true;calls.push(label+' modal');},
  close(){this.open=this.modal=false;calls.push(label+' closed');}};
 }
 const paper=surface('paper'),confirm=surface('confirm');
 const elements={'#official-page':{classList:{contains:()=>!official}},
  '#homework-plan-dialog':paper,'#homework-overwrite-dialog':confirm,'#notifications-panel':{matches:()=>false}};
 const context=vm.createContext({
  $:id=>elements[id],matchMedia:()=>media,syncOfficialOverlays(){},reducedMotion:()=>true,
  document:{activeElement:input,querySelector:()=>paper.modal||confirm.modal},
  window:{pojingMotion:require('../public/ui-motion.js'),pojingDesktop:{hideCourse:()=>calls.push('hide'),showCourse:()=>calls.push('show')}}
 });
 vm.runInContext(source.slice(source.indexOf('const dialogTransitions='),source.indexOf('if(runtimeInfo?.updates)'))+
  source.slice(source.indexOf('const compactPaperWindow='),source.indexOf("for(const dialog of [$('#notification-detail-dialog')")),context);
 return {calls,context,paper,resize(small){media.matches=small;media.resize();}};
}

test('small course windows and standalone papers open as modals immediately',()=>{
 for(const options of [{compact:true},{official:false}]){
  const {calls,context}=paperOverlay(options);
  context.showPaperDialog();
  assert.deepEqual(calls,['hide','paper modal']);
 }
});

test('shrinking an open course paper preserves focus and waits for dismissal before restoring the course',async()=>{
 const {calls,context,paper,resize}=paperOverlay();
 context.showPaperDialog();resize(true);resize(false);
 assert.deepEqual(calls,['paper side','paper closed','hide','paper modal','focus']);
 assert(!paper.classList.contains('course-side-dialog'));
 await context.dismissAnimated('#homework-plan-dialog');
 context.showPaperDialog();
 assert.deepEqual(calls.slice(-3),['paper closed','show','paper side']);
});

test('an overwrite prompt stays on top during resize without revealing the course between dialogs',async()=>{
 const {calls,context,resize}=paperOverlay();
 context.showPaperDialog();context.showAnimated('#homework-overwrite-dialog');
 resize(true);
 assert.deepEqual(calls,['paper side','hide','confirm modal']);
 await context.dismissAnimated('#homework-overwrite-dialog');
 assert(!calls.includes('show'));
 assert.deepEqual(calls.slice(-4),['paper closed','hide','paper modal','focus']);
 await context.dismissAnimated('#homework-plan-dialog');
 assert.equal(calls.at(-1),'show');
});

test('opening login starts QR generation immediately',()=>{
 const dialog={open:false,addEventListener(){}},calls=[];
 const context={state:{profile:null},$:()=>dialog,tab(){},syncLoginNode(){},showAnimated(){dialog.open=true;calls.push('open');},generateQr(){calls.push('qr');}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function showLogin(){'),source.indexOf("$('#account').addEventListener('dragstart'")),context);
 context.showLogin();assert.deepEqual(calls,['open','qr']);context.showLogin();assert.equal(calls.length,2);
});

test('the login node follows the last supported school host before a profile loads',()=>{
 const select={options:['www.yuketang.cn','changjiang.yuketang.cn','huanghe.yuketang.cn','pro.yuketang.cn'].map(value=>({value}))};
 const context={state:{profile:null,rainOrigin:'https://huanghe.yuketang.cn'},$:()=>select,window:{},URL};
 vm.runInNewContext(source.slice(source.indexOf('function syncLoginNode(){'),source.indexOf('function loginNodeChanged(){')),context);
 context.syncLoginNode();
 assert.equal(select.value,'huanghe.yuketang.cn');
 context.state.rainOrigin='https://campus.yuketang.cn';context.syncLoginNode();
 assert.equal(select.value,'changjiang.yuketang.cn');
});
test('QR expiry retains the original image and shows its refresh overlay',async()=>{
 function element(hidden=false){const classes=new Set(hidden?['hidden']:[]);return {open:true,classList:{add:(...values)=>values.forEach(value=>classes.add(value)),remove:(...values)=>values.forEach(value=>classes.delete(value)),contains:value=>classes.has(value)}};}
 const nodes={'#rain-node':{value:'changjiang.yuketang.cn'},'#qr-box':element(),'#qr-image':element(true),'#qr-refresh':element(true),'#qr-placeholder':element(),'#login-status':element(),'#login-dialog':element()},calls=[];
 const context={$:selector=>nodes[selector],pollGeneration:0,safeImage:value=>value,setTimeout,afterLogin:async()=>{},api:async path=>{calls.push(path);return path==='/login/qr'?{image:'data:image/png;base64,test'}:path==='/login/poll'?{status:'expired'}:{};}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('let qrGenerating=false;'),source.indexOf("$('#login-dialog').addEventListener('close'")),context);
 await context.generateQr();assert.equal(nodes['#qr-image'].src,'data:image/png;base64,test');assert(nodes['#qr-box'].classList.contains('qr-expired'));assert(!nodes['#qr-refresh'].classList.contains('hidden'));assert.equal(nodes['#login-status'].textContent,'二维码已过期');assert.deepEqual(calls,['/login/cancel','/login/qr','/login/poll']);
});
test('background course refresh preserves an open policy editor when its content has not changed',()=>{
 const rows={dataset:{},querySelectorAll:()=>[]};let paints=0,html='';Object.defineProperty(rows,'innerHTML',{set(value){paints++;html=value;}});
 const context={$:id=>id==='#course-ai-rows'?rows:id==='#course-ai-dialog'?{open:true}:{dataset:{},classList:{add(){},toggle(){}},querySelectorAll:()=>[]},state:{profile:{id:'7'}},connectionData:{connections:[],activeId:null},settings:{automation:true,aiGenerate:false,aiSubmit:false,homeworkCoursePolicies:{}},courseCache:[{id:'42',name:'课程A'},{id:'43',name:'课程B'}],esc:String,connectionModelLabel:model=>model.name,window:{pojingAIPolicy:require('../public/ai-policy.js'),refreshSelects(){}}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function renderCoursePolicies('),source.indexOf("$('#course-ai-settings').onclick")),context);
 context.renderCoursePolicies();context.courseCache.reverse();context.renderCoursePolicies();assert.equal(paints,1);
 const savedPolicy={7:{42:{generate:'on',submit:'inherit',autoStart:'on'}}};
 context.settings.homeworkCoursePolicies=savedPolicy;context.renderCoursePolicies();assert.equal(paints,2);
 assert.equal((html.match(/class="secondary policy-model-unavailable" aria-disabled="true"/g)||[]).length,4);
 assert.doesNotMatch(html,/<select|type="number"/);
 context.connectionData={connections:[{id:'model-id',name:'模型'}],activeId:'model-id'};
 context.renderCoursePolicies();assert.match(html,/<option value="on" selected>立即开始<\/option>/);
 context.connectionData={connections:[],activeId:null};context.renderCoursePolicies();
 assert.equal((html.match(/policy-model-unavailable/g)||[]).length,4);
 assert.equal(context.settings.homeworkCoursePolicies,savedPolicy);
});
