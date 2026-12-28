const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {createSettingsStore,desktopPreferences}=require('../lib/settings-store.cjs');
const notice=require('../public/notice.js');
const {version,licenseVersion}=notice;
const accepted=store=>desktopPreferences(store.desktop,{}).noticeAccepted;
function fixture(t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-consent-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const open=()=>createSettingsStore({directory});
 return {store:open(),open};
}

test('upgrades preserve existing preferences without granting consent to the new license',t=>{
 const {store,open}=fixture(t);
 store.setDesktop({noticeAccepted:true,noticeVersion:version-1,autoLogin:false,closeAction:'quit'});
 store.flush();
 const before=fs.readFileSync(store.file,'utf8');
 const upgraded=open();
 assert.equal(accepted(upgraded),false);
 assert.equal(fs.readFileSync(store.file,'utf8'),before);
 upgraded.setUI({themeColor:'lavender'});
 upgraded.acceptNotice(version,licenseVersion);
 for(const target of [upgraded.file,upgraded.backup]){
  const {desktop,ui}=JSON.parse(fs.readFileSync(target,'utf8'));
  assert.equal(desktop.noticeVersion,version);
  assert.equal(desktop.licenseVersion,licenseVersion);
  assert.equal(desktop.noticeAccepted,true);
  assert.equal(desktop.autoLogin,false);
  assert.equal(desktop.closeAction,'quit');
  assert.equal(ui.themeColor,'lavender');
 }
 assert.equal(accepted(open()),true);
 fs.writeFileSync(store.file,'damaged');
 assert.equal(accepted(open()),true);
});

test('preload forwards both versions, main rejects stale and foreign confirmations before saving',async t=>{
 const {store,open}=fixture(t);
 const origin='http://127.0.0.1:12345',mainFrame={url:origin+'/',parent:null};
 const window={webContents:{mainFrame}},event={sender:window.webContents,senderFrame:mainFrame},logged=[];
 const actions=[];
 let api,accept;
 const context={notice,window,URL,origin,desktopPrefs:store.desktop,settingsStore:store,activated:false,desktopLoaded:true,
  local:{activate(){assert.equal(accepted(open()),true);actions.push('login');}},
  updates:{start(){actions.push('updates');}},
  ipcMain:{handle:(channel,fn)=>{assert.equal(channel,'notice-accept');accept=fn;}},
  log:{write:name=>logged.push(name)}};
 const main=fs.readFileSync(require.resolve('../electron/main.cjs'),'utf8');
 vm.runInNewContext(main.slice(main.indexOf(" ipcMain.handle('notice-accept'"),main.indexOf(' const startup=createStartup(')),context);
 const ipcRenderer={sendSync(){},async invoke(channel,...args){assert.equal(channel,'notice-accept');return accept(event,...args);}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'),'utf8'),{
  require:()=>({ipcRenderer,contextBridge:{exposeInMainWorld:(_,value)=>{api=value;}}})
 });
 assert.throws(()=>accept({sender:{}},version,licenseVersion),/主窗口/);
 assert.throws(()=>accept({...event,senderFrame:{...mainFrame}},version,licenseVersion),/主窗口/);
 mainFrame.url='https://example.org/';
 assert.throws(()=>accept(event,version,licenseVersion),/主窗口/);
 mainFrame.url=origin+'/';
 mainFrame.parent={};
 assert.throws(()=>accept(event,version,licenseVersion),/主窗口/);
 mainFrame.parent=null;
 for(const args of [[],[version],[version-1,licenseVersion],[String(version),licenseVersion],[version,'0.9'],[version,1]]){
  await assert.rejects(api.acceptNotice(...args),/版本不匹配/);
 }
 assert.equal(accepted(open()),false);
 assert.deepEqual(logged,[]);
 fs.mkdirSync(store.backup+'.tmp');
 await assert.rejects(api.acceptNotice(version,licenseVersion),/无法保存/);
 assert.equal(accepted(store),false);
 assert.equal(context.desktopPrefs.noticeAccepted,false);
 assert.deepEqual(logged,[]);
 assert.deepEqual(actions,[]);
 fs.rmdirSync(store.backup+'.tmp');
 assert.deepEqual({...await api.acceptNotice(version,licenseVersion)},{accepted:true});
 assert.deepEqual(logged,['notice.accept']);
 assert.equal(accepted(open()),true);
 await api.acceptNotice(version,licenseVersion);
 assert.deepEqual(actions,['login','updates']);
});

for(const target of ['file','backup'])test('failed '+target+' commit grants no consent in memory, on restart or from backup',t=>{
 const {store,open}=fixture(t);
 const rename=fs.renameSync;
 const failure=t.mock.method(fs,'renameSync',(source,destination)=>{
  if(destination===store[target])throw Error('denied');
  return rename(source,destination);
 });
 assert.throws(()=>store.acceptNotice(version,licenseVersion),/无法保存/);
 failure.mock.restore();
 assert.equal(accepted(store),false);
 assert.equal(accepted(open()),false);
 fs.writeFileSync(store.file,'damaged');
 assert.equal(accepted(open()),false);
 store.setDesktop({autoLogin:false});
 store.flush();
 assert.equal(accepted(open()),false);
 store.acceptNotice(version,licenseVersion);
 assert.equal(accepted(open()),true);
});

test('recovery ignores uncommitted consent if both the main write and backup rollback failed',t=>{
 const {store,open}=fixture(t);
 store.setDesktop({autoLogin:false});
 store.flush();
 fs.writeFileSync(store.file,'damaged');
 const recovered=open(),rename=fs.renameSync;
 let readonly=false;
 const failure=t.mock.method(fs,'renameSync',(source,target)=>{
  if(target===store.file)readonly=true;
  if(readonly)throw Error('read only');
  return rename(source,target);
 });
 assert.throws(()=>recovered.acceptNotice(version,licenseVersion),/无法保存/);
 failure.mock.restore();
 const retry=open();
 assert.equal(accepted(retry),false);
 assert.equal(retry.desktop.autoLogin,false);
 retry.acceptNotice(version,licenseVersion);
 assert.equal(accepted(open()),true);
 fs.writeFileSync(store.file,'damaged');
 assert.equal(accepted(open()),true);
});

test('until consent, update status is readable but focus, resume and IPC cannot check or install',async t=>{
 const {EventEmitter}=require('node:events');
 const {bindUpdates}=require('../electron/updates.cjs');
 const {store}=fixture(t),directory=path.dirname(store.file);
 const origin='http://127.0.0.1:12345',mainFrame={url:origin+'/',parent:null};
 const webContents={mainFrame,isDestroyed:()=>false,send(){}};
 const window=Object.assign(new EventEmitter(),{webContents,isDestroyed:()=>false});
 const powerMonitor=new EventEmitter(),handlers={};
 const event={sender:webContents,senderFrame:mainFrame};
 let activated=false,checks=0;
 const updates=bindUpdates({window,origin,directory,powerMonitor,currentVersion:'1.0.0',
  ipcMain:{handle:(key,fn)=>{handlers[key]=fn;},removeHandler:key=>delete handlers[key]},
  canUpdate:()=>activated,fetcher:async()=>{checks++;return Response.json([]);},
  startupDelayMs:60000
 });
 t.after(()=>updates.stop());
 updates.start();
 powerMonitor.emit('resume');
 window.emit('focus');
 assert.equal(handlers['updates-status'](event).checking,false);
 for(const [key,action] of Object.entries(handlers)){
  if(key!=='updates-status')assert.throws(()=>action(event,true),/同意/);
 }
 assert.equal(checks,0);
 assert.equal(fs.existsSync(path.join(directory,'updates.json')),false);
 activated=true;
 updates.start();
 await handlers['updates-check'](event);
 assert.equal(checks,1);
});

test('an unaccepted trial can be healthy while hidden and closes without a tray or draft prompt',async()=>{
 const main=fs.readFileSync(require.resolve('../electron/main.cjs'),'utf8');
 assert.match(main,/createServer\(\{deferActivation:!activated/);
 assert.match(main,/getWindow:\(\)=>desktopLoaded&&activated\?window:null/);
 const calls=[],handlers={};
 const window={on:(name,fn)=>{handlers[name]=fn;},loadURL:async()=>calls.push('loaded'),
  webContents:{executeJavaScript:async code=>{assert.match(code,/pojingApplicationReady/);return true;}}
 };
 const context=vm.createContext({window,origin:'http://127.0.0.1:12345',process:{argv:['--autostart']},
  app:{quit:()=>calls.push('quit')},log:{write:name=>calls.push(name)},boot:{trial:true},
  updates:{start:()=>calls.push('updates')},updateStore:{healthy:()=>calls.push('healthy')},
  activated:false,quitting:false,desktopLoaded:false,dev:false
 });
 const boot=main.slice(main.indexOf(' await window.loadURL(origin);'),main.indexOf('}).catch(error=>{log?.error(error,{source:'));
 await vm.runInContext('(async()=>{'+boot+'})()',context);
 assert.equal(context.desktopLoaded,true);
 assert.deepEqual(calls,['loaded','healthy','app.ready']);
 vm.runInContext(main.slice(main.indexOf(" window.on('close',event=>"),main.indexOf(' const terms=')),context);
 handlers.close({preventDefault:()=>calls.push('prevent')});
 assert.deepEqual(calls.slice(-2),['prevent','quit']);
});
