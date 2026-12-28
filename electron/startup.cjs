const {spawnSync}=require('node:child_process');
const path=require('node:path');
const name='BreakthroughTheMirrors';
const runKey='HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

// Electron only enumerates items targeting this executable. Before claiming a
// new name, check that another installation isn't already using it.
function nameInUse(){
 const reg=path.win32.join(process.env.SystemRoot,'System32','reg.exe');
 const result=spawnSync(reg,['query',runKey,'/v',name],{windowsHide:true,stdio:'ignore',timeout:3000});
 return result.status!==1;
}

function createStartup({app,installed,execPath,isOccupied=nameInUse}){
 const command={path:execPath,args:['--autostart']};
 function lookup(){
  // openAtLogin only checks the AppUserModelID, which differs from our Run value.
  const {launchItems}=app.getLoginItemSettings(command);
  const item=launchItems.find(entry=>entry.scope==='user'&&entry.name.toLowerCase()===name.toLowerCase());
  if(!item)return undefined;
  // Chromium may omit command-line switches from the parsed positional args.
  if(item.path.toLowerCase()!==execPath.toLowerCase()||
     (item.args.length&&!(item.args.length===1&&item.args[0]===command.args[0])))throw Error('启动项已被占用');
  return item.enabled;
 }
 function read(){
  if(!installed)return null;
  try{return lookup()===true;}catch{return null;}
 }
 function set(enabled){
  if(!installed||typeof enabled!=='boolean')return null;
  const current=lookup();
  if((current===true)===enabled)return enabled;
  if(current===undefined&&isOccupied())throw Error('启动项已被占用');
  app.setLoginItemSettings({...command,name,openAtLogin:enabled,enabled:true});
  if(read()!==enabled)throw Error('未能修改开机启动');
  return enabled;
 }
 return {read,set};
}
module.exports={createStartup};
