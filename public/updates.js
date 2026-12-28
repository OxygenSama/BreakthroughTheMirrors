(function(root){
 'use strict';

 const dateFormat=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const time=value=>dateFormat.format(value);
 const errors={
  access:'无法读取私库，请检查授权', 'rate-limit':'GitHub 暂时限制了检查次数',
  network:'暂时无法连接 GitHub', timeout:'连接 GitHub 超时', redirect:'发布地址发生变化',
  'invalid-version':'当前版本号无法识别', response:'发布数据格式异常', incomplete:'未能核对全部版本',
  aborted:'更新检查已中断', storage:'本机无法保存授权', busy:'检查中，请稍后再试',
  'invalid-token':'请填写有效的 GitHub 访问令牌',
  asset:'发布的更新包无效', integrity:'更新包校验失败', signature:'无法验证更新包签名',
  runtime:'当前运行环境不支持此更新包，请查看发布页'
 };
 const errorText=code=>Object.hasOwn(errors,code)?errors[code]:'检查失败，请稍后再试';
 const installing=phase=>['downloading','verifying','installing'].includes(phase);
 function percent({done,total}){
  if(!Number.isFinite(done)||!Number.isFinite(total)||total<=0)return null;
  return Math.min(100,Math.max(0,Math.floor(100*done/total)));
 }
 function describe(state){
  const {enabled,checking,lastCheckedAt,nextCheckAt,available,retryAt,error,installation}=state;
  const phase=installation?.phase,version=installation?.version||available?.version;
  const label=version?' '+version:'';
  const reason=error||installation?.error;
  if(phase==='downloading'){
   const progress=percent(installation);
   return {status:'正在下载'+label+(progress===null?'…':' · '+progress+'%'),detail:''};
  }
  if(phase==='verifying')return {status:'正在验证更新包'+label+'…',detail:''};
  if(phase==='installing')return {status:'正在安装'+label+'…',detail:''};
  if(phase==='ready')return {status:'已安装'+label,detail:'重启破镜后生效'};
  if(phase==='rollback'&&!checking&&!error)return {status:'已恢复到上一版本',detail:'新版本'+label+' 未能正常启动'};
  if(phase==='failed'&&!checking){
   const detail=reason==='storage'?'无法保存更新文件，请检查磁盘空间和写入权限':
    Object.hasOwn(errors,reason)?errors[reason]:'请稍后重试';
   const retry=retryAt?'，请在 '+time(retryAt)+' 后重试':'';
   return {status:version?'安装'+label+' 失败':'安装失败',detail:detail+retry};
  }
  if(phase==='manual'&&!checking&&!error)return {status:'发现新版'+label,
   detail:reason==='runtime'?errors.runtime:'此版本需要手动安装'};
  let status=lastCheckedAt?'已是最新版本':'尚未检查更新';
  let detail=lastCheckedAt?'上次检查 '+time(lastCheckedAt):'更新来源为 GitHub Releases';
  if(available)status='发现新版 '+available.version;
  if(error){
   if(!available)status=error==='access'&&!state.hasToken?'私有仓库尚未授权':errorText(error);
   const retry=enabled&&nextCheckAt?'将在 '+time(nextCheckAt)+' 重试':retryAt?'请在 '+time(retryAt)+' 后重试':'';
   detail=[available?errorText(error):'',retry].filter(Boolean).join(' · ');
  }
  if(checking){status='正在检查更新…';detail=lastCheckedAt?'上次检查 '+time(lastCheckedAt):'正在连接 GitHub';}
  return {status,detail};
 }

 function bind({desktop,toast,showAnimated,dismissAnimated,canPromptUpdate=()=>true,hasUnsavedConnection=()=>false}){
  const $=id=>document.getElementById(id);
  const toggle=$('automatic-updates'),check=$('check-updates'),release=$('view-release'),access=$('update-access');
  const dialog=$('update-dialog'),input=$('update-token'),form=$('update-form'),error=$('update-access-error');
  const action=$('update-action'),progress=$('update-progress'),ready=$('update-ready-dialog');
  const later=$('update-later'),restart=$('update-restart');
  let state,manual=false,saving=false,generation=0;
  let restarting=false,promptTimer,rollbackShown=false;
  const deferred=new Set();
  const supported=()=>!!state.installation&&typeof desktop.installUpdate==='function'&&typeof desktop.restartForUpdate==='function';
  const readyVersion=()=>supported()&&state.installation.phase==='ready'?state.installation.version:'';
  let warned=false;
  function describeRestart(){
   warned=hasUnsavedConnection();
   $('update-ready-body').textContent=warned?'API 设置尚未保存，重启后将丢失这些更改。':'重启后即可使用新版本。';
   restart.textContent=warned?'仍然重启':'立即重启';
  }

  function dismissReady(){
   if(restarting)return;
   deferred.add($('update-ready-version').textContent);
   clearTimeout(promptTimer);
   promptTimer=null;
   dismissAnimated('#update-ready-dialog');
  }
  // A ready snapshot may arrive during onboarding, while editing, or while the
  // window is in the tray. Recheck only while a prompt is pending or visible.
  function checkPrompt(){
   promptTimer=null;
   const version=readyVersion();
   if(restarting||!version||deferred.has(version))return;
   const busy=saving||!canPromptUpdate()||document.querySelector('dialog[open]:not(#update-ready-dialog)');
   if(ready.open){
    if(busy||$('update-ready-version').textContent!==version)dismissAnimated('#update-ready-dialog');
    else if(warned!==hasUnsavedConnection())describeRestart();
   }else if(!busy&&!document.hidden&&document.hasFocus()&&
     !document.querySelector('[popover]:popover-open:not(#toast-stack)')&&
     !document.activeElement?.matches('textarea,input:not([type=checkbox]),select,[contenteditable=true]')){
    $('update-ready-version').textContent=version;
    describeRestart();
    showAnimated('#update-ready-dialog');
   }
   promptTimer=setTimeout(checkPrompt,1500);
  }
  function syncPrompt(){
   const version=readyVersion();
   if(version&&!deferred.has(version)){
    if(!promptTimer&&!restarting)promptTimer=setTimeout(checkPrompt,500);
   }else{
    clearTimeout(promptTimer);
    promptTimer=null;
    if(ready.open)dismissAnimated('#update-ready-dialog');
   }
  }
  later.onclick=dismissReady;
  ready.addEventListener('cancel',event=>{event.preventDefault();dismissReady();});
  root.pojingMotion.attachOutsideDismiss(ready,dismissReady);

  function syncControls(){
   const phase=state.installation?.phase,working=installing(phase);
   const busy=state.checking||working||manual||restarting||saving;
   check.disabled=access.disabled=action.disabled=busy;
   check.textContent=state.checking&&!working?'检查中…':'检查更新';
   let label='';
   if(supported()){
    if(phase==='ready')label='立即重启';
    else if(phase==='failed'||phase==='rollback')label='重试安装';
    else if(phase==='idle'&&state.available)label='安装更新';
   }
   action.hidden=!label;
   action.textContent=label;
   release.hidden=!!label||working||(!state.available&&state.error!=='access'&&phase!=='manual');
   release.textContent=state.available||phase==='manual'?'查看新版':'发布页';
   release.className=state.available||phase==='manual'?'primary':'secondary';
   restart.disabled=later.disabled=restarting;
  }

  function render(next,notify=false){
   state=next;
   const {status,detail}=describe(state);
   const phase=state.installation?.phase;
   $('updates').hidden=false;
   $('automatic-updates-label').textContent=supported()?'自动更新':'自动检查更新';
   toggle.checked=state.enabled;
   $('update-status').textContent=status;
   $('update-time').textContent=detail;
   const hideTiming=state.error==='access'&&!state.hasToken&&!state.checking;
   $('update-time').hidden=!detail||hideTiming;
   $('update-status').title=hideTiming?detail:'';
   progress.hidden=!installing(phase);
   const value=phase==='downloading'?percent(state.installation):null;
   if(value===null)progress.removeAttribute('value');
   else progress.value=value;
   access.hidden=!state.hasToken&&state.error!=='access';
   access.textContent=state.hasToken?'管理授权':'私库授权';
   syncControls();
   syncPrompt();
   if(phase==='rollback'&&!rollbackShown){
    rollbackShown=true;
    toast('新版本未能正常启动，已恢复到上一版本，可在「关于破镜」重试安装');
   }else if(notify&&state.available&&!manual&&!saving&&(!supported()||phase==='manual')){
    toast('发现新版 '+state.available.version+'，可在「关于破镜」查看');
   }
  }
  desktop.onUpdateChange((next,notify)=>{generation++;render(next,notify);});
  async function refresh(){
   const initial=generation;
   try{const next=await desktop.updateStatus();if(generation===initial)render(next);}
   catch{toast('无法读取更新设置');}
  }
  refresh();
  toggle.onchange=async()=>{
   toggle.disabled=true;
   const initial=generation;
   try{const next=await desktop.enableUpdates(toggle.checked);if(initial===generation)render(next);}
   catch{toggle.checked=state.enabled;toast('无法保存更新设置');}
   finally{toggle.disabled=false;}
  };
  async function run(install){
   if(manual||state.checking||installing(state.installation?.phase)||restarting||saving)return;
   manual=true;
   syncControls();
   const initial=generation;
   try{
    const result=await (install?desktop.installUpdate():desktop.checkUpdates());
    if(initial===generation)render(result);
    const phase=state.installation?.phase;
    if(phase==='failed')toast(describe(state).detail);
    else if(phase!=='ready'&&!installing(phase))toast(state.error?errorText(state.error):describe(state).status);
   }catch{toast(install?'暂时无法安装更新':'暂时无法检查更新');}
   finally{manual=false;syncControls();}
  }
  async function restartNow(){
   if(restarting||!readyVersion())return;
   if(canPromptUpdate()&&hasUnsavedConnection()&&(!ready.open||!warned)){
    deferred.delete(readyVersion());
    $('update-ready-version').textContent=readyVersion();
    describeRestart();
    if(!ready.open)showAnimated('#update-ready-dialog');
    syncPrompt();
    return;
   }
   restarting=true;
   syncControls();
   let reason;
   try{
    reason=canPromptUpdate()?(await desktop.restartForUpdate()).error:'busy';
    if(reason==='')return;
   }catch{reason='failed';}
   restarting=false;
   syncControls();
   if(ready.open)dismissReady();
   if(reason==='unavailable')refresh();
   toast(reason==='busy'?'当前任务尚未结束，请稍后重启':reason==='unavailable'?'更新尚未就绪，请重新检查':'无法重启，请稍后重试');
  }
  restart.onclick=restartNow;
  check.onclick=()=>run(false);
  action.onclick=()=>readyVersion()?restartNow():run(true);
  release.onclick=()=>desktop.openRelease().catch(()=>toast('无法打开 GitHub 发布页'));

  const dismiss=()=>{
   if(saving)return;
   input.value='';
   dismissAnimated('#update-dialog');
  };
  access.onclick=()=>{
   input.value='';
   $('update-forget').hidden=!state.hasToken;
   input.placeholder=state.hasToken?'输入新令牌可替换原授权':'github_pat_…';
   error.hidden=true;
   showAnimated('#update-dialog');
  };
  $('update-close').onclick=$('update-cancel').onclick=dismiss;
  dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
  dialog.addEventListener('close',()=>{input.value='';});
  root.pojingMotion.attachOutsideDismiss(dialog,dismiss);
  function showError(message){error.textContent=message;error.hidden=false;}
  async function changeAccess(remove){
   if(saving)return;
   if(!remove&&!input.value.trim()){showError(errorText('invalid-token'));input.focus();return;}
   saving=true;
   for(const control of form.elements)control.disabled=true;
   $('update-save').textContent=remove?'验证并保存':'验证中…';
   error.hidden=true;
   let done=false;
   try{
    const initial=generation;
    const pending=desktop.setUpdateAccess(remove?null:input.value.trim());
    input.value='';
    const result=await pending;
    if(result.state&&initial===generation)render(result.state);
    if(result.error)showError(errorText(result.error));
    else{done=true;toast(remove?'已移除本机授权':'授权已保存，'+describe(result.state).status);}
   }catch{showError('暂时无法更改授权');}
   finally{
    saving=false;
    syncControls();
    for(const control of form.elements)control.disabled=false;
    $('update-save').textContent='验证并保存';
    if(done)dismiss();
    else input.focus();
   }
  }
  form.onsubmit=event=>{event.preventDefault();changeAccess(false);};
  $('update-forget').onclick=()=>changeAccess(true);
 }
 const api={bind,describe};
 if(typeof module==='object'&&module.exports)module.exports=api;
 else root.pojingUpdates=api;
})(globalThis);
