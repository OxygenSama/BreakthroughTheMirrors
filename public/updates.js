(function(root){
 'use strict';

 const dateFormat=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const time=value=>dateFormat.format(value);
 const errors={
  access:'无法读取私库，请检查授权', 'rate-limit':'GitHub 暂时限制了检查次数',
  network:'暂时无法连接 GitHub', timeout:'连接 GitHub 超时', redirect:'发布地址发生变化',
  'invalid-version':'当前版本号无法识别', response:'发布数据格式异常', incomplete:'未能核对全部版本',
  aborted:'已取消检查', storage:'本机无法保存授权', busy:'检查中，请稍后再试',
  'invalid-token':'请填写有效的 GitHub 访问令牌'
 };
 const errorText=code=>errors[code]||'检查失败，请稍后再试';
 function describe(state){
  const {enabled,checking,lastCheckedAt,nextCheckAt,available,retryAt,error}=state;
  const schedule=enabled?'每天检查一次，发现新版时提醒':'已关闭，仍可手动检查';
  let status=lastCheckedAt?'已是最新版本':'尚未检查更新';
  let detail=lastCheckedAt?'上次检查 '+time(lastCheckedAt):'更新来源为 GitHub Releases';
  if(available)status='发现新版 '+available.version;
  if(error){
   if(!available)status=error==='access'&&!state.hasToken?'私有仓库尚未授权':errorText(error);
   const retry=enabled&&nextCheckAt?'将在 '+time(nextCheckAt)+' 重试':retryAt?'请在 '+time(retryAt)+' 后重试':'';
   detail=[available?errorText(error):'',retry].filter(Boolean).join(' · ');
  }
  if(checking){status='正在检查更新…';detail=lastCheckedAt?'上次检查 '+time(lastCheckedAt):'正在连接 GitHub';}
  return {status,detail,schedule};
 }

 function bind({desktop,toast,showAnimated,dismissAnimated}){
  const $=id=>document.getElementById(id);
  const toggle=$('automatic-updates'),check=$('check-updates'),release=$('view-release'),access=$('update-access');
  const dialog=$('update-dialog'),input=$('update-token'),form=$('update-form'),error=$('update-access-error');
  let state,manual=false,saving=false,generation=0;

  function render(next,notify=false){
   state=next;
   const {status,detail,schedule}=describe(state);
   $('updates').hidden=false;
   toggle.checked=state.enabled;
   $('updates-schedule').textContent=schedule;
   $('update-status').textContent=status;
   $('update-time').textContent=detail;
   $('update-time').hidden=!detail;
   check.disabled=state.checking||manual;
   check.textContent=state.checking?'检查中…':'检查更新';
   access.hidden=!state.hasToken&&state.error!=='access';
   access.disabled=state.checking;
   access.textContent=state.hasToken?'管理授权':'私库授权';
   release.hidden=!state.available&&state.error!=='access';
   release.textContent=state.available?'查看新版':'发布页';
   release.className=state.available?'primary':'secondary';
   if(notify&&state.available&&!manual&&!saving)toast('发现新版 '+state.available.version+'，可在「关于破镜」查看');
  }
  desktop.onUpdateChange((next,notify)=>{generation++;render(next,notify);});
  const initial=generation;
  desktop.updateStatus().then(value=>{if(generation===initial)render(value);}).catch(()=>toast('无法读取更新设置'));
  toggle.onchange=async()=>{
   toggle.disabled=true;
   try{render(await desktop.enableUpdates(toggle.checked));}
   catch{toggle.checked=state.enabled;toast('无法保存更新设置');}
   finally{toggle.disabled=false;}
  };
  check.onclick=async()=>{
   if(manual||state.checking)return;
   manual=true;
   check.disabled=true;
   try{
    const result=await desktop.checkUpdates();
    render(result);
    toast(result.error?errorText(result.error):describe(result).status);
   }catch{toast('暂时无法检查更新');}
   finally{manual=false;check.disabled=state.checking;}
  };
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
    const pending=desktop.setUpdateAccess(remove?null:input.value.trim());
    input.value='';
    const result=await pending;
    if(result.state)render(result.state);
    if(result.error)showError(errorText(result.error));
    else{done=true;toast(remove?'已移除本机授权':'授权已保存，'+describe(result.state).status);}
   }catch{showError('暂时无法更改授权');}
   finally{
    saving=false;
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
