'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
const notices=source.slice(source.indexOf('const notificationsPanel='),source.indexOf("notificationsPanel.addEventListener('beforetoggle'"));
const announcement=(id,description,extra={})=>({
 id:'announcement:42:'+id,kind:'课程公告',title:'公告'+id,course:'课程',at:Date.now(),description,read:false,...extra
});
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(entries,{quota=Infinity}={}){
 const elements=new Map(),requests=[],errors=[],cache=new Map();
 const state={profile:{id:'7'}};
 const key=id=>'pojing-learning-notices:'+id;
 const seed=(id,items)=>cache.set(key(id),JSON.stringify({entries:items,unreadPolicy:1,pending:['homework:9'],nav:true}));
 seed('7',entries);
 function element(){
  const listeners=new Map();
  return {children:[],textContent:'',open:false,hidePopover(){},
   classList:{contains:()=>true,toggle(){},add(){}},
   append(...nodes){this.children.push(...nodes);},replaceChildren(){this.children=[];},
   addEventListener(type,listener){listeners.set(type,listener);},
   close(){this.open=false;listeners.get('close')?.({currentTarget:this});}
  };
 }
 function $(selector){
  if(!elements.has(selector))elements.set(selector,element());
  return elements.get(selector);
 }
 const context=vm.createContext({
  state,$,AbortController,URLSearchParams,document:{createElement:element},
  window:{pojingMotion:{attachOutsideDismiss(){}}},pojingDesktop:{reportError:kind=>errors.push(kind)},
  dialogTransitions:{closeNow:dialog=>dialog.close()},showAnimated:selector=>{$(selector).open=true;},
  localStorage:{
   getItem:name=>cache.get(name),
   setItem(name,value){
    if(value.length>quota)throw Object.assign(Error('full'),{name:'QuotaExceededError'});
    cache.set(name,value);
   }
  },
  api(url,body,{signal}){
   // Simulate a response already in transit, even after cancellation.
   return new Promise((resolve,reject)=>requests.push({url,signal,body,resolve,reject}));
  }
 });
 vm.runInContext(notices,context);
 context.loadLocalNotices();
 return {context,requests,errors,seed,dialog:$('#notification-detail-dialog'),
  open:(index=0)=>$('#notifications-list').children[index].onclick(),
  title:()=>$('#notification-detail-title').textContent,
  rowTitle:(index=0)=>$('#notifications-list').children[index].children[1].textContent,
  body:()=>$('#notification-detail-body').children.at(-1)?.textContent,
  saved:(id='7')=>JSON.parse(cache.get(key(id)))
 };
}

test('a corrected title updates the list, detail and cache even when the body is missing or unchanged',async()=>{
 const original=announcement(1,'原摘要',{title:'课 程 公 告',descriptionFormat:2});
 const ui=fixture([original]);
 ui.context.recordCourseNotices([{...original,title:' 课程公告 ',description:'',descriptionFormat:undefined}]);
 assert.equal(ui.rowTitle(),'课程公告');
 assert.equal(ui.saved().entries[0].read,false);
 ui.open();
 assert.equal(ui.title(),'课程公告');
 assert.equal(new URLSearchParams(ui.requests[0].url.split('?')[1]).get('title'),'课程公告');
 ui.requests[0].resolve({description:'完整内容',descriptionFormat:2});
 await settle();
 ui.context.recordCourseNotices([{...original,title:'课程公告（更正）'}]);
 for(const title of ['',null,'   '])ui.context.recordCourseNotices([{...original,title}]);
 assert.equal(ui.rowTitle(),'课程公告（更正）');
 assert.equal(ui.title(),'课程公告（更正）');
 assert.equal(ui.body(),'完整内容');
 assert.equal(ui.saved().entries[0].read,true);
 ui.context.loadLocalNotices();
 assert.equal(ui.rowTitle(),'课程公告（更正）');
 assert.equal(ui.saved().entries[0].description,'完整内容');
});

test('title refresh is limited to the matching course announcement',async()=>{
 const first=announcement(1,'甲'),second=announcement(2,'乙');
 const homework={id:'homework:9',kind:'学习任务',title:'作业原名',read:false};
 const ui=fixture([first,second,homework]);
 ui.open();
 ui.context.recordCourseNotices([{...second,title:'乙更名'},{...first,id:homework.id,title:'错误类型'}]);
 ui.context.recordHomeworkNotices([{id:'9',title:'作业新名'}]);
 assert.equal(ui.title(),first.title);
 assert.equal(ui.saved().entries.find(entry=>entry.id===second.id).title,'乙更名');
 assert.deepEqual(ui.saved().entries.find(entry=>entry.id===homework.id),homework);
 ui.requests[0].resolve({description:'甲',descriptionFormat:2});
 await settle();
 assert.equal(ui.title(),first.title);
});

test('legacy announcement text is hidden while loading, with offline fallback and no homework side effects',async()=>{
 const old='服 务 时 间\n\n\n请 留 意';
 const homework={id:'homework:9',kind:'学习任务',description:'原 作 业\n\n\n正文',read:false};
 const ui=fixture([announcement(1,old),homework]);
 ui.open();
 assert.equal(ui.body(),'正在加载公告…');
 assert.equal(ui.requests[0].body,undefined);
 assert.match(ui.requests[0].url,/^\/notifications\/detail\?id=announcement%3A42%3A1/);
 ui.requests[0].reject(Error('offline'));
 await settle();
 assert.equal(ui.body(),old);
 assert.deepEqual(ui.errors,[]);
 assert.equal(ui.saved().entries[0].read,true);
 assert.deepEqual(ui.saved().entries[1],homework);
 assert.deepEqual(ui.saved().pending,['homework:9']);
 assert.equal(ui.saved().nav,true);
 ui.open(1);
 assert.equal(ui.body(),homework.description);
 assert.equal(ui.requests.length,1);
});

test('clean summaries replace legacy spacing without reopening unread notices or erasing a longer offline copy',async()=>{
 const old='今 天 开 会\n\n\n携 带 证 件';
 const ui=fixture([announcement(1,old,{read:true})]);
 const summary=announcement(1,'今天开会',{descriptionFormat:2});
 ui.context.recordCourseNotices([summary]);
 assert.equal(ui.saved().entries[0].read,true);
 assert.equal(ui.saved().entries[0].description,'今天开会');
 ui.context.loadLocalNotices();
 ui.open();
 assert.equal(ui.body(),'今天开会');
 ui.requests[0].resolve({description:'',descriptionFormat:2});
 await settle();
 assert.equal(ui.body(),old);
 ui.open();
 const full='今天开会\n携带证件\nRoom A 204';
 ui.requests[1].resolve({description:full,descriptionFormat:2});
 await settle();
 assert.equal(ui.body(),full);
 ui.context.recordCourseNotices([{...summary,description:'列表截取的一小段'}]);
 assert.equal(ui.saved().entries[0].description,full);
 assert(!JSON.stringify(ui.saved()).includes('携 带'));
 ui.context.loadLocalNotices();
 ui.context.recordCourseNotices([summary]);
 ui.open();
 assert.equal(ui.body(),full);
 ui.requests[2].reject(Error('offline'));
 await settle();
 assert.equal(ui.body(),full);
});

test('redundant legacy spaces and obsolete versions never replace the refreshed text during an outage',async()=>{
 for(const old of ['今 天 开 会\n\n\nRoom A 204','原计划在另一栋楼上课，地点未定']){
  const ui=fixture([announcement(1,old)]);
  const description='今天开会\nRoom A 204';
  ui.context.recordCourseNotices([announcement(1,description,{descriptionFormat:2})]);
  assert.equal(ui.saved().entries[0].read,false);
  assert.equal(ui.saved().entries[0].offlineDescription,undefined);
  ui.open();
  assert.equal(ui.body(),description);
  ui.requests[0].reject(Error('offline'));
  await settle();
  assert.equal(ui.body(),description);
 }
});

test('a missing offline copy still surfaces the active announcement access error',async()=>{
 const ui=fixture([announcement(1,'')]);
 ui.open();
 ui.requests[0].reject(Object.assign(Error('无法读取该公告'),{code:403}));
 await settle();
 assert.equal(ui.body(),'无法读取该公告');
 assert.deepEqual(ui.errors,['notices']);
});

test('a late result cannot change the current announcement or cross a login boundary',async()=>{
 const ui=fixture([announcement(1,'一'),announcement(2,'二')]);
 ui.open(0);ui.open(1);
 assert(ui.requests[0].signal.aborted);
 ui.requests[0].resolve({description:'迟到的第一条',descriptionFormat:2});
 await settle();
 assert.equal(ui.body(),'正在加载公告…');
 assert.equal(ui.saved().entries[0].description,'一');
 ui.seed('8',[announcement(2,'另一位用户',{descriptionFormat:2})]);
 ui.context.state.profile={id:'8'};
 ui.context.loadLocalNotices();
 assert.equal(ui.dialog.open,false);
 assert.equal(ui.body(),undefined);
 assert(ui.requests[1].signal.aborted);
 ui.open();
 ui.requests[1].resolve({description:'上一位用户',descriptionFormat:2});
 await settle();
 assert.equal(ui.body(),'另一位用户');
 assert.equal(ui.saved('8').entries[0].description,'另一位用户');
 ui.dialog.close();
 ui.requests[2].reject(Error('late failure'));
 await settle();
 assert(ui.requests[2].signal.aborted);
 assert.deepEqual(ui.errors,[]);
});

for(const quota of [Infinity,1800,500]){
 test('only the stored notice is clipped and read markers survive quota '+quota,async()=>{
  const ui=fixture([announcement(1,'摘要',{descriptionFormat:2})],{quota});
  const full='字'.repeat(11998)+'🌙'+'后续内容'.repeat(2000);
  ui.open();
  ui.requests[0].resolve({description:full,descriptionFormat:2});
  await settle();
  assert.equal(ui.body(),full);
  const saved=ui.saved(),cached=saved.entries[0];
  assert.equal(cached.read,true);
  assert.deepEqual(saved.pending,['homework:9']);
  assert.equal(saved.nav,true);
  assert(cached.description.length<=(quota===Infinity?12000:quota===1800?1000:0));
  if(quota!==500)assert(cached.description.endsWith('…'));
  assert.doesNotMatch(cached.description,/[\uD800-\uDBFF]…/);
  ui.open();
  assert.equal(ui.body(),full);
  ui.requests[1].reject(Error('offline'));
  await settle();
  assert.equal(ui.body(),full);
  if(!cached.description){
   ui.context.loadLocalNotices();
   ui.context.recordCourseNotices([announcement(1,'新摘要',{descriptionFormat:2})]);
   ui.open();
   assert.equal(ui.body(),'新摘要');
   ui.requests[2].reject(Error('offline'));
   await settle();
  }
 });
}
