const test=require('node:test'),assert=require('node:assert/strict');
const withCredentials=require('./fixtures/credential-url.cjs');
const {createClassroomExams,parseClassroomExamUrl}=require('../lib/classroom-exams.cjs'),{createHomeworkService}=require('../lib/homework.cjs'),{ExamClient}=require('../lib/exam-client.cjs'),{activityPath}=require('../electron/course-route.cjs');
function fixture(){let activityRows=[{type:5,courseware_id:'101',title:'课堂试卷',create_time:1000},{type:4,courseware_id:'999',title:'课堂投票'}];const calls=[],p={profile:{id:'7'},epoch:0,requireLogin(){assert(this.profile);},async request(route,options={}){calls.push(route);assert(!options.method||options.method==='GET');let data;if(route.includes('/courses/list'))data={list:[{classroom_id:42,course:{name:'课程'}}]};else if(route.includes('/classrooms/'))data={sku_id:9,course_sign:'sign'};else if(route.includes('/logs/learn/'))data={activities:activityRows,has_more:false};else if(route.includes('/todo_list/'))data={result:[]};else if(route.includes('/v/exam/cover')){const id=new URL(route,'https://example.com').searchParams.get('exam_id');data={classroom_id:42,title:id==='102'?'课堂正在发布的试卷':'课堂试卷',deadline:0,start_time:1000,result:{status:id==='103'?2:0},problem_count:2,total_score:2,limit:0,show_perm:true};}else if(route.includes('/course/chapter'))data={course_chapter:[]};else if(route.includes('/course/schedule'))data={leaf_schedules:{}};else throw Error('unexpected request '+route);return {body:{success:true,data},status:200};}};return {p,calls,setRows:rows=>activityRows=rows};}
test('only official student exam URLs can be captured',()=>{assert.deepEqual(parseClassroomExamUrl('https://changjiang.yuketang.cn/v2/web/exam/42/102?lesson=1&refresh=2'),{courseId:'42',examId:'102'});for(const url of ['https://evil.example/v2/web/exam/42/102','https://changjiang.yuketang.cn/v2/web/exam/42/102?leaf_id=3','https://changjiang.yuketang.cn/teacher/exam/42/102',withCredentials('https://changjiang.yuketang.cn/v2/web/exam/42/102')])assert.equal(parseClassroomExamUrl(url),null);});
test('published classroom exam metadata includes unlimited undated papers and excludes classroom polls',async()=>{const f=fixture(),source=createClassroomExams(),result=await source.list(f.p,{id:'42',name:'课程'});assert.equal(result.items.length,1);assert.equal(result.items[0].source,'classroom-exam');assert.equal(result.items[0].resourceId,'101');assert.equal(result.items[0].deadline,null);assert.equal(result.items[0].completed,false);assert.equal(result.detailFailures,0);assert(!f.calls.some(x=>/start_paper|gen_token|submit|checkin/.test(x)));});
test('viewed exams stay marked as local observations until the official learning log includes them',async()=>{
 const f=fixture();
 const course={id:'42',name:'课程'};
 const url='https://changjiang.yuketang.cn/v2/web/exam/42/102';
 let saved;
 const source=createClassroomExams({persist:value=>saved=value});
 assert(await source.observe(f.p,url+'?lesson=1'));
 assert.equal(await source.observe(f.p,url),false);
 assert.equal(saved.length,1);

 const local=await source.list(f.p,course);
 assert.equal(local.items.length,2);
 const viewed=local.items.find(item=>item.examId==='102');
 assert.equal(viewed.title,'课堂正在发布的试卷');
 assert.equal(viewed.observedOnly,true);
 assert.equal(local.items.find(item=>item.examId==='101').observedOnly,undefined);

 f.setRows([{type:5,courseware_id:'102'}]);
 const official=await source.list(f.p,course);
 assert.equal(official.items.length,1);
 assert.equal(official.items[0].id,viewed.id);
 assert.equal(official.items[0].observedOnly,undefined);

 f.setRows([]);
 f.p.profile={id:'8'};
 assert.deepEqual((await source.list(f.p,course)).items,[]);
});
test('an undated local observation remains distinct even when its exam cover cannot be read',async()=>{
 const f=fixture();
 const course={id:'42',name:'课程'};
 const request=f.p.request.bind(f.p);
 let failedCover=false;
 f.setRows([]);
 f.p.request=async(route,options)=>{
  if(!route.includes('/v/exam/cover'))return request(route,options);
  if(failedCover)throw Error('Fixture cover unavailable');
  return {body:{data:{classroom_id:42,result:{status:0}}},status:200};
 };
 const source=createClassroomExams({initial:[{owner:'7',courseId:'42',examId:'102',seenAt:2710000}]});
 const available=await source.list(f.p,course);
 assert.equal(available.items.length,1);
 assert.equal(available.items[0].publishedAt,null);
 assert.equal(available.items[0].observedOnly,true);
 assert.equal(available.items[0].canOpen,true);

 failedCover=true;
 const unavailable=await source.list(f.p,course);
 assert.equal(unavailable.detailFailures,1);
 assert.equal(unavailable.items[0].id,available.items[0].id);
 assert.equal(unavailable.items[0].publishedAt,null);
 assert.equal(unavailable.items[0].observedOnly,true);
 assert.equal(unavailable.items[0].detailsUnavailable,true);

 f.setRows([{type:5,courseware_id:'102',title:'官方日志中的试卷',create_time:1100}]);
 const official=await source.list(f.p,course);
 assert.equal(official.items.length,1);
 assert.equal(official.items[0].title,'官方日志中的试卷');
 assert.equal(official.items[0].publishedAt,1100000);
 assert.equal(official.items[0].observedOnly,undefined);
});
test('foreign courses are rejected before fetching an exam cover',async()=>{const f=fixture(),source=createClassroomExams();await assert.rejects(source.observe(f.p,'https://changjiang.yuketang.cn/v2/web/exam/999/102'),/不属于/);assert(!f.calls.some(x=>x.includes('/v/exam/cover')));});
test('pending list, history and the native viewer use direct exam identities rather than LMS leaf IDs',async()=>{const f=fixture(),source=createClassroomExams(),service=createHomeworkService({classroomExams:source});await service.observeExam(f.p,'https://changjiang.yuketang.cn/v2/web/exam/42/102?lesson=1');const result=await service.scan(f.p);assert.equal(result.items.length,2);const item=result.items.find(x=>x.examId==='102'),target=await service.target(f.p,item.id);assert.equal(activityPath('42',target.activity),'/v2/web/exam/42/102?lesson=1');const client=new ExamClient(f.p,item);await assert.rejects(client.prepare(),/官方页面开始/);assert(!f.calls.some(x=>/leaf_info|gen_token|start_paper/.test(x)));const history=await service.history(f.p);assert(!history.items.some(x=>x.examId==='102'));});
test('completed classroom exams are historical rather than pending',async()=>{const f=fixture();f.setRows([{type:5,courseware_id:'103'}]);const service=createHomeworkService();const pending=await service.scan(f.p);assert.equal(pending.items.length,0);const historical=await service.history(f.p);assert.equal(historical.items[0].status,'submitted');});
test('partial failures are visible instead of silently reporting a complete list',async()=>{const f=fixture(),original=f.p.request;f.p.request=async(route,options)=>{if(route.includes('/logs/learn/'))throw Error('network');return original(route,options);};const result=await createHomeworkService().scan(f.p);assert.equal(result.detailFailures,1);});
test('a locked assignment remains visible without attempting to read its restricted paper',async()=>{
 const f=fixture(),original=f.p.request;
 f.setRows([]);
 f.p.request=async(route,options)=>{
  if(route.includes('/todo_list/'))return {body:{data:{result:[{id:56,type:5,name:'Reading exercise',is_locked:true,deadline:1800000000}]}}};
  return original(route,options);
 };
 const service=createHomeworkService(),result=await service.scan(f.p);
 assert.equal(result.items.length,1);
 assert.equal(result.items[0].title,'Reading exercise');
 assert.equal(result.items[0].locked,true);
 assert.equal(result.items[0].deadline,1800000000000);
 assert.equal(result.detailFailures,0);
 assert(!f.calls.some(route=>/leaf_info|\/v\/exam\/cover/.test(route)));
 await assert.rejects(service.target(f.p,result.items[0].id),/暂不可查看/);
});
test('capturing an exam during an older scan cannot cache the old incomplete result',async()=>{const f=fixture();let release,began,count=0;const entered=new Promise(resolve=>began=resolve),source={observe:async()=>true,async list(){count++;if(count===1){began();await new Promise(resolve=>release=resolve);return {items:[],detailFailures:0};}return {items:[{id:'42:exam:102',completed:false}],detailFailures:0};}},service=createHomeworkService({classroomExams:source});const pending=service.scan(f.p);await entered;await service.observeExam(f.p,'https://changjiang.yuketang.cn/v2/web/exam/42/102');release();await pending;const current=await service.scan(f.p);assert.equal(count,2);assert.equal(current.items[0].id,'42:exam:102');});
