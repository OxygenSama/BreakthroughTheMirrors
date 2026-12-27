const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeHomework,createHomeworkService}=require('../lib/homework.cjs');
test('homework scan includes unfinished assignments and papers but excludes attendance, completed items and invalid IDs',()=>{
 const items=normalizeHomework({result:[{leaf_id:1,type:6,name:'<b>作业</b>',deadline:1800000000},{leaf_id:2,type:5,title:'试卷'},{leaf_id:3,type:8},{leaf_id:4,type:6,completed:true},{leaf_id:'bad',type:6}]},{id:'42',name:'课程'},9);
 assert.equal(items.length,2);assert.equal(items[0].title,'作业');assert.equal(items[0].deadline,1800000000000);assert.equal(items[1].kind,'试卷');assert.throws(()=>normalizeHomework({}, {id:'42'},9),/格式异常/);
});
function platform(){const calls=[];let fail=false;return {profile:{id:'7'},requireLogin(){assert(this.profile);},calls,setFail:value=>fail=value,async request(url){calls.push(url);if(url.includes('/courses/list'))return {body:{data:{list:[{classroom_id:42,course:{name:'课程'}}]}}};if(url.includes('/classrooms/'))return {body:{errcode:0,data:{sku_id:9}}};if(url.includes('/logs/learn/'))return {body:{data:{activities:[],has_more:false}}};if(url.includes('/todo_list/'))return {body:fail?{success:false}:{success:true,data:{result:[{leaf_id:1,type:6,name:'作业'}]}}};if(url.includes('/leaf_info/42/1/'))return {body:{success:true,data:{content:'<p>求解方程</p>',secret:'should-not-send'}}};throw Error('unexpected route');}};}
test('a fresh login with the same account invalidates cached and in-flight homework scans',async()=>{
 const p=platform(), service=createHomeworkService();
 p.epoch=0;
 await service.scan(p);
 const originalRequest=p.request.bind(p);
 let resume,started;
 const pending=new Promise(resolve=>{started=resolve;});
 const pause=new Promise(resolve=>{resume=resolve;});
 p.request=async(url,options)=>{
  if(url.includes('/courses/list')){started();await pause;}
  return originalRequest(url,options);
 };
 p.epoch++;
 const scan=service.scan(p);
 await pending;
 p.epoch++;
 resume();
 await assert.rejects(scan,{code:409});
 assert.equal((await service.scan(p)).items.length,1);
});
test('scan caches only the current account and refreshes explicitly; errors remain visible',async()=>{
 const p=platform(),service=createHomeworkService();let result=await service.scan(p);assert.equal(result.items.length,1);const count=p.calls.length;await service.scan(p);assert.equal(p.calls.length,count);
 p.setFail(true);result=await service.scan(p,{force:true});assert.equal(result.failedCourses,1);assert.equal(result.scanned,0);
 p.setFail(false);p.profile={id:'8'};result=await service.scan(p);assert.equal(result.items.length,1);assert(p.calls.length>count);
});
test('homework routing uses only a current item and does not fetch hidden question fields',async()=>{
 const p=platform(),service=createHomeworkService();
 const target=await service.target(p,'42:1');
 assert.equal(target.activity.kind,'exercise');
 assert.equal(target.activity.courseId,'42');
 assert.equal(await service.findItem(p,'42:2'),undefined);
 await assert.rejects(service.target(p,'42:2'),/暂不可查看/);
 assert(!JSON.stringify(target).includes('should-not-send'));
 assert(!p.calls.some(url=>/leaf_info|apply|submit/.test(url)));
});
test('legacy plan and import endpoints cannot trigger model calls or platform writes',async t=>{
 const {EventEmitter}=require('node:events'),{createServer}=require('../server.cjs');
 const p=Object.assign(new EventEmitter,platform());
 p.publicLesson=()=>null;p.cookie=()=>'';p.logout=()=>{};p.connection='offline';
 const app=createServer({port:0,platform:p}),origin=await app.start();
 t.after(()=>new Promise(resolve=>{app.server.close(resolve);app.server.closeAllConnections();}));
 const boot=await fetch(origin+'/api/bootstrap').then(r=>r.json()),headers={'X-Local-Token':boot.token,'Content-Type':'application/json'};
 const list=await fetch(origin+'/api/homework',{headers}).then(r=>r.json());assert.equal(list.items.length,1);
 const before=p.calls.length;
 for(const route of ['plan','import-exam']){
  const response=await fetch(origin+'/api/homework/'+route,{method:'POST',headers,body:JSON.stringify({id:'42:1'})});
  assert.equal(response.status,404);
 }
 assert.equal(p.calls.length,before);
});
