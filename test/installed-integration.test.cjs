const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {createStartup}=require('../electron/startup.cjs');
const execPath='D:\\Test App\\App\\BreakthroughTheMirrors.exe';
const command={path:execPath,args:['--autostart']};
const entry={...command,name:'BreakthroughTheMirrors',scope:'user',enabled:true};

function fixture({installed=true,items=[],occupied=false,denied=false}={}){
 const writes=[],queries=[];
 const app={
  getLoginItemSettings(options){
   queries.push(options);
   return {openAtLogin:false,launchItems:items};
  },
  setLoginItemSettings(options){
   writes.push(options);
   if(!denied)items=options.openAtLogin?[entry]:[];
  }
 };
 return {queries,writes,startup:createStartup({app,installed,execPath,isOccupied:()=>occupied})};
}

test('the client leaves shortcuts to the installer and never applies startup on launch',()=>{
 const main=fs.readFileSync(require.resolve('../electron/main.cjs'),'utf8');
 assert.doesNotMatch(main,/writeShortcutLink|setLoginItemSettings|applyStartup/);
 const {startup,writes,queries}=fixture();
 assert.deepEqual(queries,[]);
 assert.equal(startup.read(),false);
 assert.deepEqual(queries,[command]);
 assert.deepEqual(writes,[]);
});

test('source and portable builds never access login items even with a shared preference',()=>{
 const {startup,writes,queries}=fixture({installed:false,items:[entry]});
 assert.equal(startup.read(),null);
 assert.equal(startup.set(true),null);
 assert.equal(startup.set(false),null);
 assert.deepEqual(queries,[]);
 assert.deepEqual(writes,[]);
});

test('desktop IPC reads the OS and ignores shared defaults and legacy form submissions',()=>{
 const main=fs.readFileSync(require.resolve('../electron/main.cjs'),'utf8');
 const handlers={},desktopPrefs={startup:true,autoLogin:true};
 const {startup,writes}=fixture();
 vm.runInNewContext(main.slice(main.indexOf(' const startup=createStartup('),main.indexOf(" ipcMain.handle('window-appearance'")),{
  createStartup:()=>startup,app:{},installed:true,process:{execPath},desktopPrefs,
  desktopPreferences:require('../lib/settings-store.cjs').desktopPreferences,readSystemDark:()=>false,
  settingsStore:{setDesktop(){},flush(){}},ipcMain:{handle:(key,fn)=>{handlers[key]=fn;}}
 });
 const read=handlers['desktop-preferences'],save=handlers['save-desktop-preferences'];
 assert.equal(read().startup,false);
 assert.equal(desktopPrefs.startup,true);
 save(null,{autoLogin:false,startup:true,closeAction:'minimize'});
 assert.equal(desktopPrefs.autoLogin,false);
 assert.deepEqual(writes,[]);
 save(null,{startup:true});
 assert.equal(read().startup,true);
 assert.equal(writes.length,1);
});

test('an explicit toggle changes only the installed user item and verifies the result',()=>{
 const {startup,writes}=fixture();
 assert.equal(startup.set(false),false);
 assert.equal(startup.set(true),true);
 assert.equal(startup.set(true),true);
 assert.equal(startup.set(false),false);
 assert.deepEqual(writes,[true,false].map(openAtLogin=>({
  ...command,name:entry.name,openAtLogin,enabled:true
 })));
 const denied=fixture({denied:true});
 assert.throws(()=>denied.startup.set(true),/未能修改/);
 assert.equal(denied.startup.read(),false);
});

test('Task Manager status wins over shared preferences and the default AppUserModelID',()=>{
 const disabled=fixture({items:[{...entry,args:[],enabled:false}],occupied:true});
 assert.equal(disabled.startup.read(),false);
 assert.deepEqual(disabled.writes,[]);
 assert.equal(disabled.startup.set(true),true);
 const enabled=fixture({items:[{...entry,path:execPath.toLowerCase(),args:[]}]});
 assert.equal(enabled.startup.read(),true);
 assert.deepEqual(enabled.writes,[]);
});

test('foreign, machine, legacy and conflicting entries are never overwritten',()=>{
 const foreign=fixture({items:[{...entry,scope:'machine'},{...entry,name:'破镜'}],occupied:true});
 assert.equal(foreign.startup.read(),false);
 assert.equal(foreign.startup.set(false),false);
 assert.throws(()=>foreign.startup.set(true),/占用/);
 assert.deepEqual(foreign.writes,[]);
 for(const conflict of [{path:'D:\\Other\\App.exe'},{args:['other']}]) {
  const {startup,writes}=fixture({items:[{...entry,...conflict}]});
  assert.equal(startup.read(),null);
  assert.throws(()=>startup.set(false),/占用/);
  assert.deepEqual(writes,[]);
 }
});

test('only the startup checkbox sends startup and a failed write restores the switch',async()=>{
 const source=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
 const init=source.slice(source.indexOf('async function initDesktop()'),source.indexOf('let updateCanPrompt='));
 const saves=[],nodes={},messages=[];
 const $=id=>nodes[id]??={classList:{remove(){}}};
 const desktop={
  preferences:async()=>({canSetStartup:true,startup:false,autoLogin:true,noticeAccepted:true}),
  slideDownloadFolder:async()=>{throw Error('unavailable');},onSystemTheme(){},
  async savePreferences(patch){saves.push({...patch});if(patch.startup)throw Error('denied');}
 };
 const result=await vm.runInNewContext(init+'\ninitDesktop()',{
  $,window:{pojingDesktop:desktop},applyAppearance(){},task:fn=>fn,toast:text=>messages.push(text)
 });
 assert.equal(result.noticeAccepted,true);
 assert.match($('#slide-folder-path').textContent,/暂时无法读取/);
 assert.deepEqual(saves,[]);
 const startup=$('#startup-setting');
 startup.checked=true;
 await $('#autologin-setting').onchange();
 await $('#close-action').onchange();
 await startup.onchange();
 assert.deepEqual(saves,[{autoLogin:true},{closeAction:'minimize'},{startup:true}]);
 assert.equal(startup.disabled,false);
 assert.equal(startup.checked,false);
 assert.match(messages[0],/开机启动/);
});
