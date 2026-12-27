// Only identifiers are durable. Logging in can never authorize a job left in an older queue.
function createHomeworkDiscovery({initial=[],resolvePolicy,now=Date.now,persist=()=>{}}){
 const knownByOwner=new Map(),sessions=new Map();
 for(const row of initial){
  if(!row||typeof row.owner!=='string')continue;
  const ids=new Set(Array.isArray(row.known)?row.known.filter(id=>typeof id==='string'):[]);
  if(Array.isArray(row.pending))for(const entry of row.pending)if(typeof entry?.id==='string')ids.add(entry.id);
  knownByOwner.set(row.owner,ids);
 }
 function save(){
  persist([...knownByOwner].map(([owner,known])=>({owner,known:[...known]})));
 }
 function begin(owner,previous=[]){
  sessions.clear();
  if(!owner)return;
  const known=knownByOwner.get(owner)||new Set();
  for(const item of previous)for(const id of keys(item))known.add(id);
  knownByOwner.set(owner,known);
  sessions.set(owner,{since:now(),known,existing:new Set(known),pending:new Map(),covered:new Set(),complete:false});
 }
 function state(owner){
  if(!sessions.has(owner))begin(owner);
  return sessions.get(owner);
 }
 function keys(item,coverage){
  const exam=item.type===5&&(item.examId||item.resourceId);
  const key=exam?item.courseId+':exam:'+exam:item.id;
  return new Set([item.id,key,...(coverage?.aliases?.get(key)||[])]);
 }
 function startedOrEnded(item,time){
  return item.status==='in-progress'||item.status==='submitted'||item.completed||item.expired||
   item.deadline>0&&item.deadline<=time;
 }
 function available(item,time){
  return item&&!startedOrEnded(item,time)&&!item.locked&&item.canOpen!==false&&!item.detailsUnavailable;
 }
 function removePending(s,record){
  if(record)for(const id of record.ids)s.pending.delete(id);
 }
 function update(owner){
  const s=state(owner);
  // Disabling a course drops delayed starts. Re-enabling it must not resurrect them.
  for(const record of s.pending.values())if(!resolvePolicy(owner,record.courseId).autoStart)removePending(s,record);
  return s;
 }
 function observe(owner,items,{coverage,partial=false}={}){
  const s=update(owner),time=now(),existingIds=[];
  s.listed=new Map();
  const size=s.known.size;
  // A completed paper disappears from the pending list. Remember its aliases
  // so a delayed row from the other source cannot revive it.
  for(const item of coverage?.completed||[])for(const id of keys(item,coverage)){
   removePending(s,s.pending.get(id));
   s.known.add(id);
   s.existing.add(id);
  }
  for(const item of items){
   const ids=keys(item,coverage);
   const queued=new Set();
   for(const id of ids){
    const record=s.pending.get(id);
    if(!record)continue;
    queued.add(record);
    for(const alias of record.ids)ids.add(alias);
    removePending(s,record);
   }
   const allIds=[...ids],seen=allIds.some(id=>s.known.has(id));
   const source=item.courseId+(item.source==='classroom-exam'?':exam':':todo');
   const fromTodo=allIds.some(id=>coverage?.todoPublished?.has(id));
   const baseline=coverage?s.covered.has(source)&&(!fromTodo||s.covered.has(item.courseId+':todo')):s.complete;
   // A later, more complete cover can reveal that this paper predates login.
   const predatesLogin=date=>date>0&&date<=s.since;
   const existing=!!item.observedOnly||allIds.some(id=>s.existing.has(id))||
    (!seen&&!baseline)||predatesLogin(item.publishedAt)||allIds.some(id=>
     predatesLogin(coverage?.todoPublished?.get(id))||predatesLogin(coverage?.examPublished?.get(id)));
   for(const id of ids){
    s.known.add(id);
    if(existing)s.existing.add(id);
   }
   if(existing)existingIds.push(item.id);
   // Classroom and course lists can choose different IDs for the very same exam.
   if(existing||startedOrEnded(item,time))continue;
   if((queued.size||!seen)&&[5,6,9].includes(item.type)&&resolvePolicy(owner,item.courseId).autoStart){
    const previous=[...queued];
    const record=previous.find(entry=>entry.claimed)||previous[0]||{courseId:item.courseId};
    record.detectedAt=Math.min(time,...previous.map(entry=>entry.detectedAt));
    record.ids=ids;
    s.listed.set(item.id,item);
    for(const id of ids)s.pending.set(id,record);
   }
  }
  // Failed courses and incomplete classroom logs get their own first successful scan.
  if(coverage)for(const source of coverage.complete)s.covered.add(source);
  else if(!partial)s.complete=true;
  if(s.known.size!==size)save();
  return existingIds;
 }
 function candidates(owner,items){
  const s=update(owner),ready=[],time=now(),included=new Set();
  for(const item of items){
   const record=s.pending.get(item.id);
   if(!record||record.claimed||included.has(record)||!available(item,time))continue;
   const policy=resolvePolicy(owner,item.courseId);
   if(policy.autoStart&&time>=Math.max(Number(item.publishedAt)||0,record.detectedAt)+policy.startDelayMs){
    included.add(record);
    ready.push({item,record:{id:item.id,courseId:item.courseId,detectedAt:record.detectedAt,policy}});
   }
  }
  return ready;
 }
 // Keep the original detection time while the cover or listening model loads.
 // Rechecking after every await lets a later scan invalidate this claim.
 function claim(owner,id){
  const s=sessions.get(owner),record=s?.pending.get(id);
  if(!record||record.claimed)return;
  record.claimed=true;
  return {
   get valid(){return sessions.get(owner)===s&&s.pending.get(id)===record;},
   due(policy){
    const item=s.listed.get(id),time=now();
    return available(item,time)&&time>=Math.max(Number(item.publishedAt)||0,record.detectedAt)+policy.startDelayMs;
   },
   finish(){
    if(!this.valid)return;
    if(this.deferred)record.claimed=false;
    else removePending(s,record);
   }
  };
 }
 function consume(owner,id){
  const s=state(owner);
  removePending(s,s.pending.get(id));
  if(!s.known.has(id)){s.known.add(id);save();}
 }
 function existing(owner,item){
  const s=state(owner);
  return !!item.observedOnly||[...keys(item)].some(id=>s.existing.has(id))||item.publishedAt>0&&item.publishedAt<=s.since;
 }
 // A restart intentionally drops session-only starts. Defer the update
 // while a new, open paper is waiting for its delay or a processing slot.
 function hasScheduledStart(owner){
  const session=sessions.get(owner),time=now();
  if(!session?.pending.size)return false;
  for(const item of session.listed.values()){
   if(!session.pending.has(item.id)||!available(item,time)||item.publishedAt>time)continue;
   if(resolvePolicy(owner,item.courseId).autoStart)return true;
  }
  return false;
 }
 return {begin,update,observe,candidates,claim,consume,existing,hasScheduledStart,hasPending:owner=>!!sessions.get(owner)?.pending.size,close:save};
}
module.exports={createHomeworkDiscovery};
