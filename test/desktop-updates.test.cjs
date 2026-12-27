const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {bindUpdates}=require('../electron/updates.cjs');
const {RELEASES_URL}=require('../lib/release-check.cjs');
const {describe}=require('../public/updates.js');

function setup(t,fetcher){
 const opened=[],events=[],handlers=new Map,monitor=new EventEmitter();
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-setup-'));
 const origin='http://127.0.0.1:12345';
 const mainFrame={url:origin+'/',parent:null};
 const webContents={mainFrame,isDestroyed:()=>false,send:(...args)=>events.push(args)};
 const window={webContents,isDestroyed:()=>false};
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
  window,origin,directory,vault,currentVersion:'1.0.0',fetcher,startupDelayMs:60000});
 controller.start();
 t.after(()=>{controller.stop();fs.rmSync(directory,{recursive:true,force:true});});
 return {call,handlers,controller,mainFrame,event,directory,monitor,opened,events};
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
