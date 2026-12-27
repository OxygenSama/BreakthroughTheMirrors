const fs=require('node:fs'),path=require('node:path');
const {mergeSettings}=require('../public/settings.js');
const desktopDefaults={startup:true,autoLogin:true,closeAction:'minimize',closePromptSeen:false,noticeAccepted:false};
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function createSettingsStore({directory,legacyDesktopFiles=[],onError=()=>{}}={}){
 fs.mkdirSync(directory,{recursive:true});
 const file=path.join(directory,'user-settings.json'),backup=path.join(directory,'user-settings.backup.json');
 let data,dirty=false,timer;
 for(const candidate of [file,backup]){
  if(!fs.existsSync(candidate))continue;
  try{const saved=JSON.parse(fs.readFileSync(candidate,'utf8'));if(!object(saved)||!object(saved.desktop)||!object(saved.ui))throw Error('invalid');data=saved;break;}catch{}
 }
 if(!data){
  if(fs.existsSync(file)||fs.existsSync(backup))throw Error('设置文件及备份均无法读取，已保留原文件，请检查设置文件。');
  let legacy={};for(const candidate of legacyDesktopFiles){try{const saved=JSON.parse(fs.readFileSync(candidate,'utf8'));if(object(saved)){legacy=saved;break;}}catch{}}
  data={format:1,desktop:{...desktopDefaults,...legacy},ui:{}};dirty=true;
 }
 data={...data,desktop:{...desktopDefaults,...data.desktop},ui:{...data.ui}};
 function flush(){
  clearTimeout(timer);timer=null;if(!dirty)return;
  const text=JSON.stringify(data,null,2)+'\n';
  for(const target of [file,backup]){const temporary=target+'.tmp';fs.writeFileSync(temporary,text,'utf8');fs.renameSync(temporary,target);}
  dirty=false;
 }
 function schedule(){dirty=true;clearTimeout(timer);timer=setTimeout(()=>{try{flush();}catch(error){onError(error);}},120);timer.unref?.();}
 function setDesktop(value){const next={...data.desktop,...value};if(JSON.stringify(next)!==JSON.stringify(data.desktop)){data.desktop=next;schedule();}return {...data.desktop};}
 function setUI(value){if(!object(value))throw Error('设置格式无效');const next=mergeSettings(data.ui,value);if(JSON.stringify(next)!==JSON.stringify(data.ui)){data.ui=next;schedule();}return {...data.ui};}
 // Never clear browser storage or rewrite existing values as part of a version upgrade.
 flush();
 return {file,backup,get desktop(){return {...data.desktop};},get ui(){return {...data.ui};},setDesktop,setUI,flush};
}
function desktopPreferences(prefs,{canSetStartup,systemDark}){
 return {
  startup:prefs.startup===true,autoLogin:prefs.autoLogin===true,
  closeAction:prefs.closeAction==='quit'?'quit':'minimize',
  noticeAccepted:prefs.noticeAccepted===true,canSetStartup,systemDark
 };
}
module.exports={createSettingsStore,desktopPreferences};
