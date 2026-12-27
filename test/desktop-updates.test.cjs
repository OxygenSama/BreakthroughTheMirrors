const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {bindUpdates}=require('../electron/updates.cjs');
const {RELEASES_URL}=require('../lib/release-check.cjs');
const {describe}=require('../public/updates.js');

function setup(t,fetcher,options={}){
 const opened=[],events=[],handlers=new Map,monitor=new EventEmitter();
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-setup-'));
 const origin='http://127.0.0.1:12345';
 const mainFrame={url:origin+'/',parent:null};
 const webContents={mainFrame,isDestroyed:()=>false,send:(...args)=>events.push(args)};
 const window=Object.assign(new EventEmitter(),{webContents,isDestroyed:()=>false});
 const ipcMain={handle:(name,fn)=>handlers.set(name,fn),removeHandler:name=>handlers.delete(name)};
 const event={sender:webContents,senderFrame:mainFrame};
 const call=(name,...args)=>handlers.get('updates-'+name)(event,...args);
 const saved=new Map();
 const vault={
  load:file=>saved.get(file),
  save(file,obj){saved.set(file,obj);fs.writeFileSync(file,'encrypted-placeholder');},
  remove(file){saved.delete(file);fs.unlinkSync(file);}
 };
 const controller=bindUpdates({ipcMain,powerMonitor:monitor,shell:{openExternal:url=>opened.push(url)},
  window,origin,directory,vault,currentVersion:'1.0.0',fetcher,startupDelayMs:60000,...options});
 controller.start();
 t.after(()=>{controller.stop();fs.rmSync(directory,{recursive:true,force:true});});
 return {call,handlers,controller,mainFrame,event,directory,monitor,opened,events,window};
}

test('manual checks work with scheduling disabled and only open the fixed release on a user action',async t=>{
 let hits=0;
 const {call,opened,events,controller,monitor,handlers}=setup(t,async(url,options)=>{
  assert.equal(options.headers.Authorization,undefined);
  assert.equal(options.credentials,'omit');
  hits++;
  return Response.json([{tag_name:'v1.0.1',draft:false,prerelease:false,published_at:'2026-01-02T01:02:03Z',html_url:'https://wrong.example/'}]);
 });
 assert.equal(call('status').enabled,true);
 assert.equal(call('enable',false).enabled,false);
 monitor.emit('resume');
 assert.equal(hits,0);
 const next=await call('check');
 assert.equal(next.available.version,'1.0.1');
 assert.equal(next.enabled,false);
 assert.equal(next.nextCheckAt,0);
 assert.equal(events.filter(item=>item[2]).length,1);
 assert.deepEqual(opened,[]);
 await call('open','https://wrong.example/');
 assert.deepEqual(opened,[RELEASES_URL+'/tag/v1.0.1']);
 controller.stop();
 assert.equal(monitor.listenerCount('resume'),0);
 assert.equal(handlers.size,0);
});
test('returning to the window keeps a service retry deadline and releases focus observers on stop',async t=>{
 let requests=0;
 const {call,controller,monitor,window}=setup(t,async()=>{
  requests++;
  return new Response(null,{status:503,headers:{'retry-after':'7200'}});
 });
 assert.equal(window.listenerCount('focus'),1);
 const before=Date.now();
 const blocked=await call('check');
 assert.equal(blocked.error,'network');
 assert(blocked.retryAt>=before+7200000);
 for(let i=0;i<20;i++){
  window.emit('focus');
  monitor.emit('resume');
  await call('check');
 }
 assert.equal(requests,1);
 assert.equal(call('status').nextCheckAt,blocked.retryAt);
 assert.equal((await call('access','x'.repeat(24))).error,'network');
 controller.stop();
 assert.equal(window.listenerCount('focus'),0);
 assert.equal(monitor.listenerCount('resume'),0);
});

test('window identity, top frame, and exact origin gate the updater even for read access',t=>{
 const {handlers,event,mainFrame}=setup(t,()=>assert.fail('network'));
 for(const fn of handlers.values()){
  assert.throws(()=>fn({...event,sender:{}}),/无权/);
  assert.throws(()=>fn({...event,senderFrame:{...mainFrame}}),/无权/);
  mainFrame.url='https://example.org/';
  assert.throws(()=>fn(event),/无权/);
  mainFrame.url='http://127.0.0.1:12345/';
 }
});
test('private access is verified before encryption, replacement is atomic and no secrets leave the main process',async t=>{
 const good='A'.repeat(64),wrong='B'.repeat(64);
 const {call,events,directory,opened}=setup(t,async(_url,{headers})=>{
  return headers.Authorization==='Bearer '+good?Response.json([]):new Response('denied',{status:404});
 });
 const denied=await call('check');
 assert.equal(denied.error,'access');
 assert.equal(denied.hasToken,false);
 await call('open');
 assert.deepEqual(opened,[RELEASES_URL]);
 assert.equal((await call('access','   ')).error,'invalid-token');
 assert.equal((await call('access',wrong)).error,'access');
 assert.deepEqual(fs.readdirSync(directory),['updates.json']);
 const allowed=await call('access',good);
 assert.equal(allowed.error,'');
 assert.equal(allowed.state.hasToken,true);
 assert.equal((await call('access',wrong)).error,'access');
 assert.equal((await call('check')).error,'');
 assert.equal(call('status').hasToken,true);
 const exposed=JSON.stringify({...events,allowed})+fs.readFileSync(path.join(directory,'updates.json'),'utf8');
 for(const secret of [good,wrong])assert(!exposed.includes(secret));
 const removed=await call('access',null);
 assert.equal(removed.state.hasToken,false);
 assert.equal((await call('check')).error,'access');
});
test('errors and old cached releases are distinguishable and a disabled switch does not promise a retry',()=>{
 const state={enabled:true,checking:false,lastCheckedAt:Date.now(),nextCheckAt:Date.now()+1800000};
 assert.match(describe(state).status,/已是最新/);
 assert.match(describe({...state,error:'access',hasToken:false}).status,/尚未授权/);
 assert.match(describe({...state,error:'access',hasToken:true}).status,/检查授权/);
 assert.match(describe({...state,error:'network'}).detail,/重试/);
 assert.doesNotMatch(describe({...state,error:'network',enabled:false,nextCheckAt:0}).detail,/重试/);
 const cached=describe({...state,error:'timeout',available:{version:'1.2.3'}});
 assert.match(cached.status,/1\.2\.3/);
 assert.match(cached.detail,/超时/);
});

const stable=()=>Response.json([{tag_name:'v1.1.0',draft:false,prerelease:false,published_at:'2026-01-02T01:02:03Z'}]);
function installation(options={}){
 let ready='';
 return {
  updateStore:{
   failed:()=>'',
   install(version,file,progress){assert.equal(file.toString(),'package');progress();ready=version;},
   ready:()=>ready,
  },
  download:async({onProgress})=>{
   onProgress({done:4,total:7});onProgress({done:7,total:7});return Buffer.from('package');
  },
  ...options
 };
}

test('download and stage without an external action, restart only on explicit request',async t=>{
 let restarts=0;
 const api=installation({restart:async verify=>{assert(verify());restarts++;return {error:''};}});
 const {call,events,opened}=setup(t,stable,api);
 assert.equal((await call('restart')).error,'unavailable');
 const state=await call('check');
 assert.equal(state.installation.phase,'ready');
 assert.equal(state.installation.version,'1.1.0');
 assert.equal(state.checking,false);
 assert.equal(restarts,0);
 assert.deepEqual(opened,[]);
 assert.deepEqual([...new Set(events.map(event=>event[1].installation.phase))],
  ['idle','downloading','verifying','installing','ready']);
 assert(events.some(event=>event[1].installation.done===7));
 await call('check');
 assert.equal(events.filter(e=>e[1].installation.phase==='installing').length,1);
 assert.equal((await call('restart','untrusted-path')).error,'');
 assert.equal(restarts,1);
 api.updateStore.ready=()=>'';
 assert.equal((await call('restart')).error,'unavailable');
 assert.equal(call('status').installation.error,'integrity');
 assert.equal(restarts,1);
});

test('manual check with automatic updates off waits for installation intent',async t=>{
 const api=installation();
 const {call}=setup(t,stable,api);
 call('enable',false);
 const available=await call('check');
 assert.equal(available.installation.phase,'idle');
 assert.equal(available.available.version,'1.1.0');
 assert.equal(api.updateStore.ready(),'');
 const applied=await call('install',{version:'9.9.9'});
 assert.equal(applied.installation.version,'1.1.0');
 assert.equal(applied.installation.phase,'ready');
 assert.equal(applied.enabled,false);
 assert.equal(applied.nextCheckAt,0);
});

test('disable mid-download cancels and a late completion cannot install',async t=>{
 const started=Promise.withResolvers(),late=Promise.withResolvers();
 const api=installation({download:async({signal})=>{started.resolve(signal);return late.promise;}});
 const {call}=setup(t,stable,api);
 const checking=call('check');
 const signal=await started.promise;
 assert.equal(call('status').installation.phase,'downloading');
 const stopped=call('enable',false);
 assert(signal.aborted);
 assert(!stopped.checking);
 assert.equal(stopped.available.version,'1.1.0');
 assert.match(describe(stopped).status,/发现新版/);
 late.resolve(Buffer.from('package'));
 await checking;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(call('status').installation.phase,'idle');
 assert.equal(api.updateStore.ready(),'');
});

test('unsupported or missing package uses manual release page without executing downloads', async t=>{
 for(const missing of [true,false]){
  const api=installation(missing?{download:async()=>null}:{});
  api.updateStore.install=()=>{throw Object.assign(Error(),{code:'runtime'});};
  const {call,opened}=setup(t,stable,api);
  const state=await call('check');
  assert.equal(state.installation.phase,'manual');
  assert.equal(state.installation.error,missing?'':'runtime');
  assert.deepEqual(opened,[]);
  assert.equal(state.error,'');
  await call('open','https://untrusted.example/');
  assert.deepEqual(opened,[RELEASES_URL+'/tag/v1.1.0']);
 }
});

test('an asset failure retries later and preserves verified authorization and version',async t=>{
 const key='K'.repeat(54),wrong='L'.repeat(55);
 let shouldFail=true;
 const api=installation({download:async({token})=>{
  assert.equal(token,key);
  if(shouldFail)throw Object.assign(Error('hidden'),{code:'signature'});
  return Buffer.from('package');
 }});
 const {call,events,directory}=setup(t,(_url,{headers})=>headers.Authorization==='Bearer '+key?stable():new Response('',{status:404}),api);
 const result=await call('access',key);
 assert.equal(result.error,'');
 assert(result.state.hasToken);
 assert.equal(result.state.available.version,'1.1.0');
 await new Promise(resolve=>setImmediate(resolve));
 const failed=call('status');
 assert.equal(failed.installation.phase,'failed');
 assert.equal(failed.error,'signature');
 assert(failed.nextCheckAt>Date.now()+14*60000);
 assert.equal((await call('access',wrong)).error,'access');
 assert.match(describe(call('status')).detail,/授权/);
 shouldFail=false;
 assert.equal((await call('install')).installation.phase,'ready');
 const exposed=JSON.stringify(events)+fs.readFileSync(path.join(directory,'updates.json'),'utf8');
 for(const hidden of [key,wrong,'hidden'])assert(!exposed.includes(hidden));
});

for(const replacement of [false,true])test('authorization closes before downloading a private update, replacement='+replacement,async t=>{
 let available=false;
 const late=Promise.withResolvers();
 const prior='P'.repeat(52),next='N'.repeat(52);
 const api=installation({download:async({token})=>{assert.equal(token,next);return late.promise;}});
 const {call}=setup(t,(_url,{headers})=>{
  const auth=headers.Authorization;
  return auth==='Bearer '+next?stable():auth==='Bearer '+prior&&!available?Response.json([]):new Response('',{status:404});
 },api);
 if(replacement){
  assert.equal((await call('access',prior)).error,'');
  available=true;
  assert.equal((await call('access','Z'.repeat(52))).error,'access');
 }
 const response=await call('access',next);
 assert.equal(response.error,'');
 assert.equal(response.state.hasToken,true);
 assert.equal(response.state.installation.phase,'downloading');
 assert.equal(response.state.checking,true);
 assert.equal(api.updateStore.ready(),'');
 assert(!JSON.stringify(response).includes(next));
 late.resolve(Buffer.from('package'));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(call('status').installation.phase,'ready');
});

test('a failed trial stays blocked until explicit retry',async t=>{
 const api=installation();
 api.updateStore.failed=()=>'1.1.0';
 const {call}=setup(t,stable,api);
 assert.equal(call('status').installation.phase,'rollback');
 assert.equal((await call('check')).installation.phase,'rollback');
 assert.equal(api.updateStore.ready(),'');
 assert.equal((await call('install')).installation.phase,'ready');
});

test('withdrawn release clears the retry action but cannot re-enable a failed automatic install',async t=>{
 let published=false;
 const api=installation();
 api.updateStore.failed=()=>'1.1.0';
 const {call}=setup(t,()=>published?stable():Response.json([]),api);
 assert.equal(call('status').installation.phase,'rollback');
 assert.equal((await call('install')).installation.phase,'idle');
 assert.equal(call('status').available,null);
 published=true;
 assert.equal((await call('check')).installation.phase,'rollback');
 assert.equal(api.updateStore.ready(),'');
});
