const {WebContentsView,session}=require('electron');
const {DEFAULT_ORIGIN,rainOrigin}=require('../lib/rain-node.cjs');
const {courseOffset}=require('../public/ui-motion.js');
function officialCourses(window,getCookie,onActivityUrl=()=>{},getExamSession=()=>null,getOrigin=()=>DEFAULT_ORIGIN){
 let view,attached=false,loadedCookie='',targetBounds,activeCourse='',ready=false,wantsVisible=false,revision=0,timer;
 const storage=session.fromPartition('persist:pojing-official');
 let currentOrigin=DEFAULT_ORIGIN;
 const allowed=url=>require('./official-navigation.cjs').allowedOfficialNavigation(url,currentOrigin);
 function detach(){clearTimeout(timer);if(view&&attached){window.contentView.removeChildView(view);attached=false;}}
 function attach(){if(view&&ready&&wantsVisible&&!attached){window.contentView.addChildView(view);attached=true;}}
 function resize(b){
  if(!view||!b)return;const [width,height]=window.getContentSize();
  const x=Math.min(Math.max(64,Math.round(Number(b.x)||80)),width-1),y=Math.min(Math.max(42,Math.round(Number(b.y)||130)),height-1);
  targetBounds={x,y,width:Math.max(1,Math.min(Math.round(Number(b.width)||1),width-x)),height:Math.max(1,Math.min(Math.round(Number(b.height)||1),height-y))};
  view.setBounds(targetBounds);
 }
 function reveal(motion,request){
  attach();if(!attached||!targetBounds)return;
  const start=Number(motion?.start)||Date.now(),duration=Math.max(0,Math.min(500,Number(motion?.duration)||0)),distance=Math.max(0,Math.min(24,Number(motion?.distance)||0));
  const frame=()=>{if(request!==revision||!attached||!view)return;const elapsed=Date.now()-start,offset=Math.round(courseOffset(elapsed,duration,distance));
   view.setBounds({...targetBounds,y:targetBounds.y+offset,height:Math.max(1,targetBounds.height-offset)});
   if(elapsed<duration)timer=setTimeout(frame,16);
  };frame();
 }
 async function open({id,bounds,reveal:revealNow=true,unfinished=false,activity=null}){
  if(id&&!/^\d+$/.test(id))throw Error('课程编号无效');
  const cookie=getCookie();if(!cookie)throw Error('请先登录雨课堂');
  ready=false;detach();
  const origin=rainOrigin(getOrigin());
  if(origin!==currentOrigin){
   const clearing=clear(),switchRevision=revision;
   await clearing;
   if(switchRevision!==revision||rainOrigin(getOrigin())!==origin||getCookie()!==cookie)return {opened:false};
   currentOrigin=origin;
  }
  const request=++revision;
  activeCourse=String(id||'');
  wantsVisible=revealNow;
  if(cookie!==loadedCookie){if(!loadedCookie)await storage.clearStorageData({storages:['cookies']});else{const names=new Set(cookie.split(';').map(part=>part.split('=')[0].trim()));for(const part of loadedCookie.split(';')){const name=part.split('=')[0].trim();if(name&&!names.has(name))await storage.cookies.remove(origin,name);}}
   for(const part of cookie.split(';')){const i=part.indexOf('=');if(i>0)await storage.cookies.set({url:origin,name:part.slice(0,i).trim(),value:part.slice(i+1).trim(),path:'/',secure:true});}loadedCookie=cookie;}
  if(request!==revision)return {opened:false};
  if(!view){view=new WebContentsView({webPreferences:{session:storage,nodeIntegration:false,contextIsolation:true,sandbox:true}});
   view.setBorderRadius(12);
   require('./text-menu.cjs').attachTextMenu(view.webContents,window);
   view.webContents.on('will-navigate',(event,url)=>{if(!allowed(url))event.preventDefault();});
   view.webContents.on('will-redirect',(event,url,_inPlace,isMainFrame)=>{if(isMainFrame&&!allowed(url))event.preventDefault();});
   view.webContents.setWindowOpenHandler(({url})=>{if(allowed(url))view.webContents.loadURL(url);return {action:'deny'};});
   const contents=view.webContents;contents.on('did-frame-navigate',(_event,url)=>onActivityUrl(url));contents.on('did-navigate-in-page',(_event,url)=>onActivityUrl(url));contents.on('did-finish-load',()=>{contents.insertCSS('html,body,body *{-webkit-user-select:none!important;user-select:none!important}input,textarea,[contenteditable=true],[contenteditable=true] *{-webkit-user-select:text!important;user-select:text!important}').catch(()=>{});});
  }
  resize(bounds);
  const exam=activity?await getExamSession(id,activity):null;if(request!==revision)return {opened:false};if(exam){if(!allowed(exam.origin+'/exam/'+exam.examId)||!/^\d+$/.test(exam.examId))throw Error('考试会话地址无效');for(const [name,value]of exam.cookies)await storage.cookies.set({url:exam.origin,name,value,path:'/',secure:true,httpOnly:name!=='csrftoken'});}
  if(request!==revision)return {opened:false};
  const contents=view.webContents;
  const url=exam?exam.origin+'/exam/'+exam.examId+'?isFrom=2':activity?origin+require('./course-route.cjs').activityPath(id,activity):id?origin+'/v2/web/studentLog/'+id+(unfinished?'?tab=unfinished':''):origin+'/v2/web/index';
  const loading=contents.loadURL(url);
  if(activity){
   try{await require('../lib/homework-read.cjs').readHomeworkStep(loading,35000,'雨课堂试卷页面加载超时，可返回后重试');}
   catch(error){if(request!==revision)return {opened:false};contents.stop?.();throw error;}
  }else await loading;
  if(request!==revision)return {opened:false};view.webContents.setAudioMuted?.(false);ready=true;if(revealNow)reveal(null,request);return {opened:true};
 }
 function show(value){view?.webContents.setAudioMuted?.(false);wantsVisible=true;clearTimeout(timer);reveal(value?.motion,revision);}
 function hide(){wantsVisible=false;if(view){view.webContents.setAudioMuted?.(true);const pause="document.querySelectorAll('audio,video').forEach(media=>media.pause())";const frames=view.webContents.mainFrame?.framesInSubtree;if(frames?.length){for(const frame of frames){try{frame.executeJavaScript(pause).catch(()=>{});}catch{}}}else view.webContents.executeJavaScript?.(pause).catch(()=>{});}detach();}
 function suspend(){++revision;ready=false;hide();if(view){view.webContents.close();view=null;}}
 async function clear(){suspend();loadedCookie='';await storage.clearStorageData();}
 async function activeExamSession(course,examId){
  if(!ready||activeCourse!==String(course)||loadedCookie!==getCookie()||!/^\d+$/.test(String(examId)))return null;
  const request=revision;
  const urls=view?.webContents.mainFrame?.framesInSubtree||[];
  for(const frame of urls){
   if(!allowed(frame.url))continue;
   const url=new URL(frame.url);
   if(url.origin===currentOrigin||url.pathname.split('/').filter(Boolean).slice(0,2).join('/')!=='exam/'+examId)continue;
   const cookies=await storage.cookies.get({url:url.href});
   if(request!==revision||loadedCookie!==getCookie()||!cookies.length)return null;
   return {origin:url.origin,cookies:cookies.map(({name,value})=>[name,value])};
  }
  return null;
 }
 return {open,resize,hide,show,clear,suspend,activeExamSession};
}
async function readOfficialCookie(origin){const node=rainOrigin(origin),cookies=await session.fromPartition('persist:pojing-official').cookies.get({url:node+'/'});return cookies.map(cookie=>cookie.name+'='+cookie.value).join('; ');}
module.exports={officialCourses,readOfficialCookie};
