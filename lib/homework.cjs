const {loadCourses}=require('./courses.cjs');
const {cleanText,PlatformError}=require('./platform.cjs');
const {classify,isListeningCover}=require('./assignment-kind.cjs');
const {publishedLeaves,historyItem,applyExamCover}=require('./homework-history.cjs');
const numeric=value=>/^\d{1,30}$/.test(String(value||''));
const enabled=value=>value===true||value===1||value==='1';
function dataOf(body){if(body?.success===false||body?.errcode!==undefined&&Number(body.errcode)!==0||body?.code!==undefined&&Number(body.code)!==0){const reason=String(body?.errmsg??body?.msg??body?.message??'').replace(/[\r\n]+/g,' ').slice(0,240),error=Error('官方未能返回作业信息'+(reason?'：'+reason:''));if(Number.isFinite(Number(body?.errcode??body?.code)))error.code=Number(body.errcode??body.code);throw error;}const data=body?.data??body;return data?.data&&typeof data.data==='object'?data.data:data;}
function timestamp(value){if(!value)return null;const n=Number(value),result=Number.isFinite(n)?n<1e12?n*1000:n:Date.parse(value);return Number.isFinite(result)?result:null;}
function normalizeHomework(data,course,sku,{includeCompleted=false}={}){const list=Array.isArray(data)?data:data?.result||data?.results||data?.list||data?.items;if(!Array.isArray(list))throw Error('官方作业列表格式异常');const found=new Map;
 for(const item of list){const type=Number(item.type??item.leaf_type??item.activity_type),leaf=String(item.leaf_id??item.leafId??item.id??'');if(![5,6,9].includes(type)||!numeric(leaf))continue;
  const id=course.id+':'+leaf,previous=found.get(id);
  found.set(id,{id,courseId:course.id,courseName:course.name,leafId:leaf,skuId:String(sku),resourceId:String(item.leaf_type_id??''),universityId:String(course.universityId||''),platformId:String(course.platformId||3),courseSign:String(course.courseSign||''),publishedAt:timestamp(item.publish_time??item.start_time??item.create_time),type,kind:({5:'试卷',6:'作业',9:'小测'})[type],title:cleanText(item.name??item.title??item.leaf_name??'未命名作业'),description:cleanText(item.description??item.body??'').slice(0,4000),listening:isListeningCover(item),deadline:timestamp(item.deadline??item.score_deadline??item.score_deadline_ts??item.end_time),expired:!!item.is_expired,locked:!!(item.is_locked||item.locked)});
  const normalized=found.get(id),count=Number(item.question_count??item.problem_count??item.questionCount);
  if(Number.isSafeInteger(count)&&count>0)normalized.questionCount=count;
  if(previous?.publishedAt&&(!normalized.publishedAt||previous.publishedAt<normalized.publishedAt)){
   normalized.publishedAt=previous.publishedAt;
  }
  if(!normalized.resourceId&&previous?.resourceId)normalized.resourceId=previous.resourceId;
  if(previous?.completed||enabled(item.is_completed)||enabled(item.completed)||item.status==='submitted'||
     type===5&&Number(item.result?.status)>=2){
   normalized.completed=true;
   normalized.status='submitted';
  }else if(previous?.status==='in-progress'||item.status==='in-progress'||enabled(item.is_started)||Number(item.result?.status)===1){
   normalized.status='in-progress';
  }
 }return [...found.values()].filter(item=>includeCompleted||!item.completed);
}
function mergeActivities(items){
 const found=new Map();
 for(const item of items){
  const exam=item.type===5&&numeric(item.examId||item.resourceId)?String(item.examId||item.resourceId):null;
  const key=exam?item.courseId+':exam:'+exam:item.id,old=found.get(key);
  if(!old){found.set(key,item);continue;}
  const preferred=item.source==='classroom-exam'?item:old,other=preferred===item?old:item;
  const completed=!!(old.completed||item.completed||old.status==='submitted'||item.status==='submitted');
  const started=old.status==='in-progress'||item.status==='in-progress';
  const merged={...other,...preferred,listening:!!(old.listening||item.listening),completed};
  if(completed)Object.assign(merged,{status:'submitted',statusLabel:'已交卷'});
  else if(started&&!merged.expired)Object.assign(merged,{status:'in-progress',statusLabel:'进行中'});
  found.set(key,merged);
 }
 return [...found.values()];
}
function createHomeworkService({classroomExams=require('./classroom-exams.cjs').createClassroomExams()}={}){const caches=new WeakMap,historyCaches=new WeakMap,pendingScans=new WeakMap,pendingHistory=new WeakMap;let discoveryRevision=0;
 const scanCoverage=new WeakMap();
 function resetSession(platform){
  // A session reset makes cached or in-flight results obsolete for the next scan.
  discoveryRevision++;
  caches.delete(platform);historyCaches.delete(platform);
  pendingScans.delete(platform);pendingHistory.delete(platform);
 }
 function readOnce(platform,options,pending,read){
  const owner=platform.profile?.id,epoch=platform.epoch,revision=discoveryRevision,existing=pending.get(platform);
  if(existing?.owner===owner&&existing?.epoch===epoch&&existing?.revision===revision)return existing.promise;
  const request={owner,epoch,revision};
  request.promise=read(platform,options).finally(()=>{if(pending.get(platform)===request)pending.delete(platform);});
  pending.set(platform,request);
  return request.promise;
 }
 const scan=(platform,options={})=>readOnce(platform,options,pendingScans,scanPending);
 const history=(platform,options={})=>readOnce(platform,options,pendingHistory,scanHistory);
 async function scanPending(platform,{force=false}={}){
  platform.requireLogin();
  const owner=platform.profile.id,epoch=platform.epoch,revision=discoveryRevision,previous=caches.get(platform);
  const check=()=>{if(platform.profile?.id!==owner||platform.epoch!==epoch)throw new PlatformError('登录状态已变化，请重新扫描作业',409);};
  if(!force&&previous?.revision===revision&&previous.owner===owner&&previous.epoch===epoch&&Date.now()-previous.at<60000)return previous.value;
  platform.requestGate?.assert({bypassAuth:true});
  const courses=await loadCourses(platform);check();const items=[],failures=[];let index=0,detailFailures=0;
  // Knowing that one source succeeded must not make another course's backlog eligible.
  const complete=new Set(),aliases=new Map(),todoPublished=new Map(),examPublished=new Map();
  await Promise.all(Array.from({length:Math.min(3,courses.length)},async()=>{while(index<courses.length){const course=courses[index++];check();
   const [classResult,todoResult]=await Promise.allSettled([classroomExams.list(platform,course),(async()=>{
    const info=dataOf((await platform.request('/v2/api/web/classrooms/'+course.id+'?role=5',{headers:{xtbz:'ykt'}})).body);check();const sku=info?.sku_id||info?.free_sku_id;if(!numeric(sku))throw Error('课程未返回作业编号');
    const headers={xtbz:'ykt','classroom-id':course.id},university=info.uv_id||info.university_id;if(numeric(university))headers['university-id']=String(university);
    const data=dataOf((await platform.request('/c27/online_courseware/course/classroom/'+course.id+'/'+sku+'/todo_list/?client_type=web',{headers})).body);check();return normalizeHomework(data,{...course,courseSign:info.course_sign,universityId:university,platformId:info.platform||info.platform_id||3},sku,{includeCompleted:true});
   })()]);check();
   if(classResult.status==='fulfilled'){
    items.push(...classResult.value.items);
    for(const [id,date] of classResult.value.examPublished||[])examPublished.set(id,date);
    detailFailures+=classResult.value.detailFailures;
    if(!classResult.value.listIncomplete)complete.add(course.id+':exam');
   }else detailFailures++;
   if(todoResult.status==='fulfilled'){
    complete.add(course.id+':todo');
    for(let item of todoResult.value){
     // The exam cover reports its opening time. Keep the to-do publication
     // date too, even if the classroom log later supplies the displayed row.
     todoPublished.set(item.id,item.publishedAt);
     if(item.type===5&&!item.locked&&!item.completed){
      try{
       const leaf=dataOf((await platform.request('/mooc-api/v1/lms/learn/leaf_info/'+item.courseId+'/'+item.leafId+
        '/?classroom_id='+item.courseId+'&sku_id='+item.skuId,{headers:homeworkHeaders(item)})).body);
       check();
       const examId=String(leaf.content_info?.leaf_type_id||item.resourceId||'');
       if(!numeric(examId))throw Error('试卷编号缺失');
       // The cover may fail while this same exam later appears under its classroom ID.
       item.resourceId=examId;
       const published=timestamp(leaf.publish_time);
       if(published&&(!item.publishedAt||published<item.publishedAt))todoPublished.set(item.id,published);
       const cover=dataOf((await platform.request('/v/exam/cover?exam_id='+examId+'&classroom_id='+item.courseId,
        {headers:homeworkHeaders(item)})).body);
       check();
       item=applyExamCover(item,leaf,cover,{timestamp});
      }catch{check();detailFailures++;}
     }
     items.push(item);
    }
   }else if(classResult.status==='fulfilled'&&classResult.value.items.length)detailFailures++;
   else failures.push(course.id);
  }}));check();platform.requestGate?.assert({bypassAuth:true});
  // A paper can move between the course to-do list and the classroom exam log.
  // Preserve the leaf ID even when mergeActivities selects the classroom entry.
  for(const item of items){
   const exam=item.examId||item.resourceId;
   if(item.type!==5||!numeric(exam))continue;
   const key=item.courseId+':exam:'+exam;
   if(!aliases.has(key))aliases.set(key,new Set());
   aliases.get(key).add(item.id);
  }
  const merged=mergeActivities(items),unique=merged.filter(x=>!x.completed);
  unique.sort((a,b)=>(a.deadline??Infinity)-(b.deadline??Infinity));
  const value={items:unique.map(classify),scanned:courses.length-failures.length,totalCourses:courses.length,failedCourses:failures.length,detailFailures};
  scanCoverage.set(value,{complete,aliases,todoPublished,examPublished,completed:merged.filter(item=>item.completed)});
  if(revision===discoveryRevision)caches.set(platform,{owner,epoch,revision,at:Date.now(),value});return value;
 }

 async function scanHistory(platform,{force=false,onProgress}={}){
  platform.requireLogin();const owner=platform.profile.id,epoch=platform.epoch,check=()=>{if(platform.profile?.id!==owner||platform.epoch!==epoch)throw Error('账号已切换，请重新读取历史作业');},revision=discoveryRevision,cached=historyCaches.get(platform);
  if(!force&&cached?.revision===discoveryRevision&&cached?.owner===owner&&cached.epoch===epoch&&Date.now()-cached.at<300000)return cached.value;
  platform.requestGate?.assert({bypassAuth:true});
  const courses=await loadCourses(platform);check();const items=[],failures=[],partialCourses=new Set();let index=0,detailFailures=0,lastPublished=0,settled=0;
  const inHistory=item=>item.completed||item.expired;
  const snapshot=()=>({items:mergeActivities(items).filter(inHistory).map(classify).sort((a,b)=>(b.publishedAt||b.deadline||0)-(a.publishedAt||a.deadline||0)),scanned:settled-failures.length,totalCourses:courses.length,failedCourses:failures.length,detailFailures});
  function publish(){if(!onProgress)return;const time=Date.now();if(!items.some(inHistory)||time-lastPublished<350)return;lastPublished=time;onProgress(snapshot());}
  await Promise.all(Array.from({length:Math.min(3,courses.length)},async()=>{while(index<courses.length){
   const course=courses[index++];check();
   const classExamResult=classroomExams.list(platform,course).then(extra=>{
    check();
    items.push(...extra.items);
    detailFailures+=extra.detailFailures;
    if(extra.detailFailures)partialCourses.add(course.id);
    publish();
   }).catch(()=>{
    detailFailures++;
    partialCourses.add(course.id);
   });
   try{
   const info=dataOf((await platform.request('/v2/api/web/classrooms/'+course.id+'?role=5',{headers:{xtbz:'ykt'}})).body);check();const sku=info.sku_id||info.free_sku_id;if(!numeric(sku))throw Error('课程未返回作业编号');
   const context={courseId:course.id,skuId:String(sku),universityId:String(info.uv_id||info.university_id||''),platformId:String(info.platform||info.platform_id||3),courseSign:String(info.course_sign||'')},headers=homeworkHeaders(context),query='?cid='+course.id+'&classroom_id='+course.id+'&sku_id='+sku+'&sign='+encodeURIComponent(context.courseSign);
   const [chapterResult,scheduleResult]=await Promise.allSettled([platform.request('/mooc-api/v1/lms/learn/course/chapter'+query,{headers}).then(r=>dataOf(r.body)),platform.request('/mooc-api/v1/lms/learn/course/schedule'+query,{headers}).then(r=>dataOf(r.body))]);check();
   if(chapterResult.status!=='fulfilled')throw Error('课程目录读取失败');const schedule=scheduleResult.status==='fulfilled'?scheduleResult.value.leaf_schedules||{}:{};if(scheduleResult.status!=='fulfilled'){detailFailures++;partialCourses.add(course.id);}
   const leaves=publishedLeaves(chapterResult.value).sort((a,b)=>Number(Number(a.leaf_type)===5)-Number(Number(b.leaf_type)===5));
   for(const leaf of leaves){
    check();let item=historyItem(leaf,course,context,schedule[leaf.id],{timestamp});
    if(item.type===5&&!item.locked){try{
     const data=dataOf((await platform.request('/mooc-api/v1/lms/learn/leaf_info/'+course.id+'/'+item.leafId+'/?classroom_id='+course.id+'&sku_id='+sku,{headers})).body);check();const examId=String(data.content_info?.leaf_type_id||'');if(!numeric(examId))throw Error('未返回试卷编号');
     const cover=dataOf((await platform.request('/v/exam/cover?exam_id='+examId+'&classroom_id='+course.id,{headers})).body);check();item=applyExamCover(item,data,cover,{timestamp});
    }catch{check();detailFailures++;partialCourses.add(course.id);item={...item,canOpen:false,detailsUnavailable:true};}}
    items.push(item);if(inHistory(item))publish();
   }
   }catch{check();failures.push(course.id);partialCourses.add(course.id);}
   finally{await classExamResult;settled++;}
  }}));
  check();platform.requestGate?.assert({bypassAuth:true});
  if(cached?.owner===owner&&cached.epoch===epoch){
   const known=new Set(items.filter(inHistory).map(item=>item.id));
   for(const item of cached.value.items){
    if(partialCourses.has(item.courseId)&&!known.has(item.id))items.push(item);
   }
  }
  const value=snapshot();
  if(revision===discoveryRevision)historyCaches.set(platform,{owner,epoch,revision,at:value.failedCourses||value.detailFailures?0:Date.now(),value});
  return value;
 }
 async function findItem(platform,id,{historical=false}={}){
  platform.requireLogin();
  const owner=platform.profile.id,epoch=platform.epoch;
  const cache=(historical?historyCaches:caches).get(platform),key=String(id);
  const cached=cache?.owner===owner&&cache.epoch===epoch&&cache.revision===discoveryRevision
   ?cache.value.items.find(item=>item.id===key):null;
  if(cached)return cached;
  const {readHomeworkStep}=require('./homework-read.cjs');
  const list=await readHomeworkStep(historical?history(platform):scan(platform),45000,'读取作业列表超时，可稍后重试');
  if(platform.profile?.id!==owner||platform.epoch!==epoch)throw Error('账号已切换');
  return list.items.find(item=>item.id===key);
 }
 async function target(platform,id,{historical=false}={}){
  const owner=platform.profile?.id,epoch=platform.epoch,item=await findItem(platform,id,{historical});
  if(platform.profile?.id!==owner||platform.epoch!==epoch)throw Error('账号已切换');
  if(!item||item.locked||item.canOpen===false)throw Error('当前作业暂不可查看');
  const activity={courseId:item.courseId,leafId:item.leafId,skuId:item.skuId,kind:item.source==='classroom-exam'?'classroom-exam':({5:'exam',6:'exercise',9:'quiz'})[item.type],examId:item.examId,courseSign:item.courseSign};
  if(item.type===9){const data=dataOf((await platform.request('/edu_admin/leaf_level_info/?leaf_level_id='+item.leafId,{headers:homeworkHeaders(item)})).body);if(platform.profile?.id!==owner||platform.epoch!==epoch)throw Error('账号已切换');if(String(data.classroom_id)!==item.courseId||!numeric(data.courseware_id))throw Error('未取得小测地址');activity.coursewareId=String(data.courseware_id);}
  require('../electron/course-route.cjs').activityPath(item.courseId,activity);return {activity};
 }
 return {scan,resetSession,coverage:list=>scanCoverage.get(list),history,findItem,target,async observeExam(platform,url){const added=await classroomExams.observe(platform,url);if(added){discoveryRevision++;caches.delete(platform);historyCaches.delete(platform);}return added;}};

}
function homeworkHeaders(item){return {xtbz:'ykt','classroom-id':item.courseId,'platform-id':item.platformId||'3',...(numeric(item.universityId)?{'university-id':item.universityId}:{})};}
module.exports={mergeActivities,normalizeHomework,createHomeworkService,homeworkHeaders,dataOf,timestamp};
