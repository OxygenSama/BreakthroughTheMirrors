"use strict"
const fs = require("node:fs")
const path = require("node:path")
const { app, BrowserWindow } = require("electron")
const { createServer } = require("../../server.cjs")

app.disableHardwareAcceleration()
app
  .whenReady()
  .then(async () => {
    const local = createServer({ port: 0 })
    const origin = await local.start()
    const win = new BrowserWindow({
      show: false,
      frame: false,
      width: 1196,
      height: 820,
      webPreferences: { backgroundThrottling: false },
    })
    const view = win.webContents
    view.session.webRequest.onBeforeRequest((details, reply) =>
      reply({ cancel: new URL(details.url).origin !== origin }),
    )
    await win.loadURL(origin)
    const checks = await view.executeJavaScript(`(async()=>{
  await window.pojingApplicationReady;
  document.querySelector('#notice-dialog').close();
  tab('settings');
  const speech=document.querySelector('#speech-setting');
  const folder=document.querySelector('#slide-folder-setting');
  const insets=button=>{
    const b=button.getBoundingClientRect();
    const top=button.closest('.setting-row').getBoundingClientRect().top;
    const bottom=button.closest('.card').getBoundingClientRect().bottom;
    return [b.top-top,bottom-b.bottom];
  };
  folder.classList.remove('hidden');
  speech.hidden=false;
  const deploy=document.querySelector('#speech-setting-deploy');
  deploy.disabled=true;
  deploy.textContent='已部署';
  document.querySelector('#speech-setting-suffix').hidden=true;
  const deployed=insets(deploy);
  speech.hidden=true;
  const folderOnly=insets(document.querySelector('#slide-folder-choose'));
  folder.classList.add('hidden');
  const card=document.querySelector('.api-card');
  card.style.boxSizing='content-box';
  const opacity=selector=>Number(getComputedStyle(document.querySelector(selector)).opacity);
  const fields=()=>({
   plain:opacity('#ai-form [name=name]'),model:opacity('#api-model-editor'),
   nested:opacity('#api-model-input'),placeholder:document.querySelector('#api-model-input').placeholder
  });
  const disabled=fields();
  document.querySelector('#api-account-controls').disabled=false;
  const enabled=fields();
  const result=[];
  for(const saved of [false,true]){
   editConnection(saved?{name:'测试',url:'https://example.com/v1',models:['sample-'+ 'v'.repeat(100),'fast'],hasKey:true}:null);
   if(saved)showFormErrors({url:'请检查接口地址',model:'请检查模型名称',key:'请输入 API Key'});
   // Exercise both natural metrics and a wider fallback or user spacing.
   card.style.letterSpacing=saved?'.05em':'normal';
   for(const width of [480,352,310]){
    card.style.width=width+'px';
    await document.fonts.load(getComputedStyle(card.querySelector('.api-field > span')).font,'连接名称');
    await document.fonts.ready;
    const rows=Array.from(document.querySelectorAll('.api-field'),field=>{
     const label=field.firstElementChild,range=document.createRange();
     range.selectNodeContents(label);
     const l=label.getBoundingClientRect(),c=label.nextElementSibling.getBoundingClientRect();
     const error=field.querySelector('.field-error:not(:empty)');
     return {label:label.textContent,lines:range.getClientRects().length,
      room:l.width,textWidth:range.getBoundingClientRect().width,x:c.left,sideGap:c.left-l.right,
      topGap:c.top-l.bottom,errorOffset:error?Math.abs(error.getBoundingClientRect().left-c.left):0};
    });
    result.push({width,scale:devicePixelRatio,rows,overflow:card.scrollWidth-card.clientWidth});
   }
  }
  // Detached popovers and dialogs must follow the chat typography too.
  const family=selector=>getComputedStyle(document.querySelector(selector)).fontFamily;
  const ui=family('.api-field > span'),title=family('.api-heading h2');
  tab('ai-chat-page');
  syncChatModels({connections:[]});
  await document.querySelector('#chat-model + button').onclick();
  const picker=family('.select-menu[data-anchor="chat-model"] .select-option');
  await window.closeSelects();
  showChatMenu({target:document.querySelector('#chat-threads'),clientX:100,clientY:120},[{label:'置顶对话'}]);
  const chat=['#chat-new','.chat-main','#chat-input','.chat-context-option','#chat-delete-confirm','#chat-image-close'].map(family);
  const headings=['#chat-welcome h2','#chat-delete-title'].map(family);
  await closeChatMenu(true);
  const weights=['body','.api-field > span','.api-card h2','#chat-input'].map(s=>Number(getComputedStyle(document.querySelector(s)).fontWeight));
  return {checks:result,deployed,folderOnly,fields:{disabled,enabled},fonts:{ui,title,chat,picker,headings,nav:family('#advanced'),weights}};
 })()`)
    async function resize(width, height) {
      win.setContentSize(width, height)
      for (let attempt = 0; attempt < 8; attempt++) {
        const [w, h] = await view.executeJavaScript("[innerWidth,innerHeight]")
        if (Math.abs(w - width) <= 2 && Math.abs(h - height) <= 2)
          return
        await view.capturePage(
          { x: 0, y: 0, width: 1, height: 1 },
          { stayHidden: true, stayAwake: true },
        )
      }
      throw new Error(`Window did not resize to ${width} x ${height}`)
    }
    await resize(522, 330)
    checks.composer = await view.executeJavaScript(`(async()=>{
  const send=document.querySelector('#chat-send');
  const button=()=>({
   type:send.type,label:send.getAttribute('aria-label'),
   arrow:!!send.querySelector('path')?.getBoundingClientRect().width,
   stop:!!send.querySelector('rect')?.getBoundingClientRect().width
  });
  const initial=button();
  const input=document.querySelector('#chat-input'),previous=state.profile;
  state.profile={id:'test-account'};
  input.value='test question';
  for(let i=0;i<3;i++)send.click();
  state.profile=previous;
  const hints=Array.from(document.querySelectorAll('#toast-stack .toast-card'),card=>card.textContent);
  const keptInput=input.value==='test question';
  chatState.busy=true;
  renderChat();
  const busy=button();
  chatState.busy=false;
  renderChat();
  const name='文档 & '+ 'x'.repeat(105)+'.txt',model='课程连接 · '+ 'long-model-'.repeat(9);
  syncChatModels({connections:[{id:'model-id',name:model}],activeId:'model-id'});
  input.value=('示例信息'+String.fromCharCode(10)).repeat(12);
  input.dispatchEvent(new Event('input'));
  chatDraft.push({name,kind:'text'},...Array(4).fill({name:'资料.txt',kind:'text'}));
  renderChatDraft();
  await document.fonts.ready;
  document.getAnimations().forEach(a=>{if(a.effect?.getTiming().iterations<Infinity)a.finish()});
  const stage=document.querySelector('.chat-stage'),box=document.querySelector('#chat-attachments');
  const composer=document.querySelector('#chat-form').getBoundingClientRect();
  const hint=document.querySelector('#toast-stack').getBoundingClientRect();
  const trigger=document.querySelector('#chat-model + button');
  const remove=box.querySelector('button'),first=remove.closest('.chat-draft');
  const fits=el=>{
   const r=el.getBoundingClientRect();
   return r.width>0&&r.height>0&&r.left>=composer.left&&r.right<=Math.min(composer.right,innerWidth)+1&&
    r.top>=composer.top&&r.bottom<=Math.min(composer.bottom,innerHeight)+1;
  };
  const nav=document.querySelector('#primary-navigation .active').getBoundingClientRect();
  const bar=document.querySelector('#sidebar-indicator').getBoundingClientRect();
  const summary={initial,busy,idle:button(),width:innerWidth,height:innerHeight,
   hints,keptInput,hintAbove:hint.height>0&&hint.top>=0&&hint.bottom<=composer.top&&
    Math.abs(hint.left+hint.width/2-composer.left-composer.width/2)<1,
   accessible:[trigger,send,remove].every(fits),attachmentOverflow:box.scrollWidth-box.clientWidth,
   fullName:first.title===name,fullModel:trigger.title===model,room:stage.clientHeight,
   offset:Math.abs(bar.top+bar.height/2-nav.top-nav.height/2),
   navigation:Array.from(document.querySelectorAll('#primary-navigation .nav-label')).every(el=>el.scrollWidth<=el.clientWidth+1)};
  remove.click();
  return {...summary,removed:chatDraft.length===4&&!chatDraft.some(item=>item.name===name)};
 })()`)
    await resize(480, 250)
    checks.compact = await view.executeJavaScript(`(()=>{
  const rect=s=>document.querySelector(s).getBoundingClientRect();
  const input=rect('#chat-input'),files=rect('#chat-attachments'),send=rect('#chat-send');
  return {room:rect('.chat-stage').height,sideBySide:files.left>=input.right-1&&files.top<input.bottom,
   visible:send.bottom<=innerHeight&&send.right<=innerWidth};
 })()`)
    checks.account = await view.executeJavaScript(`(async()=>{
  const input=document.querySelector('#chat-input'),send=document.querySelector('#chat-send');
  const picker=document.querySelector('#chat-model'),originalFetch=window.fetch;
  // Start with an empty composer. The preceding layout check deliberately filled it.
  input.value='';
  chatDraft.length=0;
  const draft={id:'draft',title:'草稿',messages:[],connectionId:'saved',draftText:'unfinished',
    draftAttachments:[{name:'notes.txt',kind:'text',text:'notes'}]};
  let requests=0;
  window.fetch=async(url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads:[draft]});
    if(String(url).startsWith('/api/ai/')){
      requests++;
      return Response.json({error:'unexpected request'},{status:400});
    }
    return originalFetch(url,options);
  };
  try {
    state.profile={id:'example'};
    state.ai={connections:[]};
    connectionData={activeId:'latest',connections:[{id:'latest',name:'Latest'},{id:'saved',name:'Saved'}]};
    await resetChat();
    const restored=picker.value;
    connectionData={activeId:'removed',connections:[{id:'latest',name:'Latest'}]};
    syncChatModels();
    const fallback=picker.value;
    connectionData={connections:[]};
    syncChatModels();
    const hint=()=>{
      send.click();
      return Array.from(document.querySelectorAll('#toast-stack .toast-card'),el=>el.textContent);
    };
    state.sessionRestore={checkingOwner:'example'};
    const checking=hint();
    state.profile=null;
    state.sessionRestore={pending:true};
    const pending=hint();
    state.sessionRestore={pending:false};
    const signedOut=hint();
    state.profile={id:'example'};
    const missing=hint();
    return {restored,fallback,checking,pending,signedOut,missing,requests,text:input.value,
      files:Array.from(document.querySelectorAll('#chat-attachments .chat-draft'),el=>el.title)};
  } finally {
    window.fetch=originalFetch;
  }
 })()`)
    checks.drafts = await view.executeJavaScript(`(async()=>{
  const input=$('#chat-input'),original=window.fetch;
  const previous={id:'old',title:'旧对话',messages:[],draftText:'上次编辑的内容',
    draftAttachments:[{name:'notes.txt',kind:'text',text:'notes'}]};
  let sends=0, switches=0, writable=false;
  const groups=['A','B'].map(id=>({id,name:id,model:'example',models:['example']}));
  const config=id=>({activeGroupId:id,activeId:id,groups,connections:groups});
  window.fetch=async(url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads:[previous]});
    if(url==='/api/ai/chats/save')return Response.json({saved:writable});
    if(url==='/api/ai/select'){
      switches++;
      return Response.json(config(JSON.parse(options.body).id));
    }
    if(url==='/api/ai/chat-stream')sends++;
    return Response.json({error:'unexpected request'},{status:400});
  };
  try {
    state.profile=null;
    await resetChat();
    input.value='  登录前的提问  ';
    input.dispatchEvent(new Event('input'));
    state.profile={id:'example'};
    showConnections(config('A'));
    await resetChat();
    const guest=input.value;
    writable=true;
    await window.pojingFlushChatDrafts();
    $('[data-thread="old"]').click();
    writable=false;
    await $('#chat-form').onsubmit({preventDefault(){}});
    const afterSend=[input.value,$('.chat-draft')?.title,$('.chat-thread.active')?.title,sends];
    $('.chat-thread.active').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));
    await [...document.querySelectorAll('.chat-context-option')].find(b=>b.textContent==='删除对话').onclick();
    await $('#chat-delete-confirm').onclick();
    const afterDelete=[input.value,$('.chat-draft')?.title,!!$('[data-thread="old"]')];
    writable=true;
    await $('#chat-delete-confirm').onclick();
    const removed=!$('[data-thread="old"]');
    const picker=$('#ai-connections'),name=$('#ai-form [name=name]');
    name.value='修改中';
    const quitEditing=await window.pojingPrepareQuit();
    const switchToB=async button=>{
      picker.value='B';
      const pending=picker.onchange({target:picker});
      if($('#connection-draft-dialog')?.open)$(button).click();
      await pending;
    };
    await switchToB('#connection-draft-back');
    const cancelled=[picker.value,name.value,switches];
    await switchToB('#connection-draft-confirm');
    const quitSaved=await window.pojingPrepareQuit();
    return {guest,afterSend,afterDelete,removed,cancelled,confirmed:[picker.value,name.value,switches],quitEditing,quitSaved};
  } finally {
    window.fetch=original;
  }
 })()`)
    checks.interrupted = await view.executeJavaScript(`(async()=>{
  const input=$('#chat-input'),original=window.fetch;
  let threads=['first','second'].map(id=>({id,title:id,messages:[],draftText:'old'}));
  threads[1].messages.push({role:'user',content:'sent'});
  window.fetch=async(url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads});
    if(url==='/api/ai/chats/save'){
      threads=JSON.parse(options.body).threads;
      return Response.json({saved:true});
    }
    throw new Error('unexpected request');
  };
  const type=text=>{input.value=text;input.dispatchEvent(new Event('input'))};
  try {
    state.profile={id:'local'};
    await resetChat();
    state.sessionRestore={checkingOwner:'local'};
    type('edited');
    $('[data-thread="second"]').click();
    type('');
    state.profile=null;
    state.sessionRestore={};
    await resetChat();
    const safeToQuit=await window.pojingPrepareQuit();
    type('guest');
    $('#chat-new').click();
    state.profile={id:'local'};
    await resetChat();
    const saved=await window.pojingFlushChatDrafts();
    return {safeToQuit,saved,texts:threads.map(t=>t.draftText),active:input.value};
  } finally {
    window.fetch=original;
  }
 })()`)
    checks.chatActions = await view.executeJavaScript(`(async()=>{
  const requests=[];
  let savedThreads=[];
  window.fetch=async(url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads:[]});
    if(url==='/api/ai/chats/save'){
      savedThreads=JSON.parse(options.body).threads;
      return Response.json({saved:true});
    }
    if(url==='/api/ai/chat-stream')requests.push(JSON.parse(options.body).connectionId);
    if(url==='/api/ai/delete'){
      requests.push(JSON.parse(options.body).id);
      return Response.json({connections:[],groups:[]});
    }
    return Response.json({error:'offline'},{status:400});
  };
  state.profile={id:'chat-actions'};
  connectionData={activeId:'one',connections:['one','two'].map(id=>({id,name:id,model:id}))};
  await resetChat();
  let blocked;
  await addChatAttachments(async append=>{
    append({kind:'text',name:'1.txt',text:'a'});
    blocked=$('#chat-send').disabled;
    $('#chat-send').click();
    $('#chat-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    $('#chat-new').click();
    append({kind:'text',name:'2.txt',text:'b'});
  });
  const files=chatState.threads.map(t=>t.draftAttachments.map(a=>a.name));
  const ready=!$('#chat-send').disabled;
  $('#chat-input').value='test';
  await $('#chat-model').nextElementSibling.onclick();
  const exit=$$(".select-menu[data-anchor='chat-model'] .select-option")[1].onclick();
  await $('#chat-form').onsubmit({preventDefault(){}});
  await exit;
  const [a,b]=chatState.threads;
  $('#chat-model').value='one';
  $('#chat-model').dispatchEvent(new Event('change'));
  selectChat(b.id);
  await $('#chat-model').nextElementSibling.onclick();
  const closing=$$(".select-menu[data-anchor='chat-model'] .select-option")[1].onclick();
  selectChat(a.id);
  await closing;
  await window.pojingFlushChatDrafts();
  const models=[a,b].map(t=>savedThreads.find(s=>s.id===t.id)?.connectionId);
  let stopped;
  await addChatAttachments(async (append,active)=>{
    selectChat(b.id);
    chatState.threads=chatState.threads.filter(t=>t!==a);
    stopped=!active();
    append({kind:'text',name:'late.txt',text:'late'});
  });
  const remaining=chatDraft.map(file=>file.name);
  $('#api-account-controls').disabled=false;
  const group={id:'group',name:'Saved',models:['m'],url:'https://example.invalid/v1'};
  connectionData.groups=[{...group,id:'other'},group];
  editConnection(group);
  connectionForm.elements.name.value='';
  $('#ai-delete').click();
  const duplicate=$('#connection-delete-name').textContent;
  await $('#connection-delete-cancel').onclick();
  await $('#connection-delete-confirm').onclick();
  connectionData.groups=[group];
  editConnection({id:'group',name:'Saved',models:['m'],url:'https://example.invalid/v1'});
  connectionForm.elements.name.value='Edited';
  $('#ai-delete').click();
  const deletion=[$('#connection-delete-name').textContent,!$('#connection-delete-draft').hidden];
  await $('#connection-delete-confirm').onclick();
  return {blocked,ready,files,requests,deletion,duplicate,models,stopped,remaining};
})()`)
    checks.changedModel = await view.executeJavaScript(`(async()=>{
  const original=window.fetch;
  const input=$('#chat-input');
  const provider=url=>({activeId:'id',connections:[{id:'id',url,name:'示例',model:'demo'}]});
  const first='https://first.invalid/v1',second='https://second.invalid/v1';
  const requests=[];
  let saved=[],switchOnSave=true;
  window.fetch=async(url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads:[]});
    if(url==='/api/ai/chats/save'){
      saved=JSON.parse(options.body).threads;
      if(switchOnSave&&saved.some(t=>t.messages.at(-1)?.pending)){
        switchOnSave=false;
        connectionData=provider(second);
        syncChatModels();
      }
      return Response.json({saved:true});
    }
    if(url==='/api/ai/chat-stream'){
      const req=JSON.parse(options.body);
      requests.push(req.expectedConnection);
      if(req.expectedConnection?.url!==second)
        return Response.json({connectionChanged:true,error:'模型连接已变化，未发送问题'},{status:409});
      return new Response([JSON.stringify({delta:'答复'}),JSON.stringify({done:true,completedAt:123})].join(String.fromCharCode(10)));
    }
    if(url==='/api/ai/chat-title'){
      requests.push(JSON.parse(options.body).expectedConnection);
      return Response.json({title:'新对话'});
    }
    return Response.json({jobs:[],items:[]});
  };
  try{
    state.profile={id:'switch-provider'};
    connectionData=provider(first);
    await resetChat();
    input.value='原问题';
    input.dispatchEvent(new Event('input'));
    await addChatAttachments(async append=>append({kind:'text',name:'note.txt',text:'A'}));
    const send=()=>$('#chat-form').onsubmit({preventDefault(){}});
    await send();
    const kept=[input.value,chatDraft[0]?.name,saved[0]?.draftText,saved[0]?.messages.length,requests.length];
    await send();
    await new Promise(resolve=>requestAnimationFrame(resolve));
    await window.pojingFlushChatDrafts();
    return {kept,requests,roles:saved[0]?.messages.map(m=>m.role)};
  } finally {
    window.fetch=original;
  }
})()`)
    checks.earlyImport = await view.executeJavaScript(`(async()=>{
  const input=$('#chat-input');
  let saved=[],release,parse;
  window.fetch=async(url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads:[]});
    if(url==='/api/ai/chats/save'){
      saved=JSON.parse(options.body).threads;
      return Response.json({saved:true});
    }
    if(url==='/api/ai/chat-attachment'){
      const {name}=JSON.parse(options.body);
      if(name==='early.txt'){
        parse();
        await pending;
      }
      return Response.json({kind:'text',name,text:'fixture'});
    }
    return Response.json({});
  };
  const pending=new Promise(resolve=>{release=resolve});
  const parsing=new Promise(resolve=>{parse=resolve});
  const type=text=>{input.value=text;input.dispatchEvent(new Event('input'))};
  state.profile={id:'early-import'};
  connectionData={activeId:'one',connections:['one','two'].map(id=>({id,name:id,model:id}))};
  await resetChat();
  const batch=attachChatFiles(['early.txt','late.txt'].map(name=>new File(['a'],name,{type:'text/plain'})));
  await Promise.race([parsing,batch]);
  type('第一段对话');
  $('#chat-new').click();
  $('#chat-model').value='two';
  $('#chat-model').dispatchEvent(new Event('change'));
  type('第二段对话');
  release();
  await batch;
  await window.pojingFlushChatDrafts();
  const group=saved.map(t=>[t.draftText,t.connectionId,t.draftAttachments.map(a=>a.name)]);
  const active=chatDraft.map(a=>a.name);
  await resetChat();
  await addChatAttachments(async()=>{});
  const cancelled=chatState.threads.length;
  await addChatAttachments(async append=>{
    type('失效的草稿');
    state.profile={id:'different-owner'};
    await resetChat();
    append({kind:'text',name:'expired.txt',text:'old'});
  });
  const other=chatState.threads.length;
  state.profile={id:'early-import'};
  await resetChat();
  await window.pojingFlushChatDrafts();
  return {group,active,cancelled,other,recovered:$('#chat-input').value,files:chatDraft.length};
})()`)
    checks.homework = await view.executeJavaScript(`(async()=>{
  state.profile={id:'7'};
  let jobs=[],logouts=0;
  const reads=[];
  window.fetch=async (url,options)=>{
    if(url==='/api/ai/chats')return Response.json({threads:[]});
    if(url==='/api/homework')return Response.json({items:[]});
    if(url.startsWith('/api/homework/jobs?'))return Response.json({jobs});
    if(url==='/api/homework/preview?id=42%3Aexam%3A93')return Response.json({
      questions:[{type:1,id:'1',body:'合成题',options:[{key:'A',label:'A',content:'甲'}]}],
      responses:[],paperRevision:'draft',status:'in-progress'
    });
    if(url.startsWith('/api/homework/preview?')){
      reads.push([url,options.method]);
      if(!url.includes('refresh=1'))return Response.json({error:'预览超时'},{status:400});
      return Response.json({questions:[]});
    }
    if(url==='/api/logout')logouts++;
    return Response.json({saved:true});
  };
  await resetChat();
  editConnection(null);
  const before=await window.pojingPrepareQuit();
  const classroomExam={id:'42:exam:93',courseId:'42',type:5,examId:'93',title:'合成试卷',status:'in-progress'};
  // The classroom preview can arrive before the first local job snapshot.
  await loadHomeworkJobs({local:true});
  await showHomeworkDetails(classroomExam);
  jobs=[{id:'42:11',courseId:'42',activityType:5,examId:'93',status:'active',
    interactive:true,appStarted:true,paperRevision:'draft'}];
  await loadHomeworkJobs({local:true});
  $('#homework-preview-question [data-option]').click();
  $('#homework-plan-dialog').close();
  await showHomeworkDetails(classroomExam);
  const restored=paperView.entries()[0]?.values[0];
  $('#homework-plan-dialog').close();
  const edited=await window.pojingPrepareQuit();
  const logout=logoutAccount();
  await new Promise(resolve=>requestAnimationFrame(resolve));
  const prompt=$('#logout-draft-dialog').open && $('#logout-draft-note').textContent.includes('手填答案');
  if($('#logout-draft-dialog').open)$('#logout-draft-back').click();
  await logout;
  jobs=[{...jobs[0],status:'saved',savedVerified:true,paperRevision:'new',savedDraftRevision:'other'}];
  await loadHomeworkJobs({local:true});
  paperView.markSaved('8:42:11','draft');
  paperView.markSaved('7:42:12','draft');
  const unrelated=paperView.hasUnsaved();
  jobs[0].savedDraftRevision='draft';
  await loadHomeworkJobs({local:true});
  const saved=await window.pojingPrepareQuit();
  const references=[];
  jobs=[{...jobs[0],hasAnswers:true,generatedAt:1234}];
  await loadHomeworkJobs({local:true});
  const previousFetch=window.fetch;
  for(const fingerprint of ['previous','current',undefined]){
    homeworkAnswers.clear();
    window.fetch=async(url,options)=>{
      if(url.startsWith('/api/homework/answers?'))return Response.json({
        paperFingerprint:fingerprint,answers:[{id:'1',answer:'A',explanation:'示例解析'}]
      });
      if(url.startsWith('/api/homework/preview?'))return Response.json({
        questions:[{type:1,id:'1',body:'新题',options:[{key:'A',label:'A',content:'新选项'}]}],
        responses:[],paperRevision:'new',paperFingerprint:'current',status:'in-progress'
      });
      return previousFetch(url,options);
    };
    await showHomeworkDetails({id:'42:11',courseId:'42',type:5,examId:'93',title:'测试',status:'in-progress'});
    await new Promise(resolve=>requestAnimationFrame(resolve));
    references.push([!![...homeworkAnswers.values()][0]?.answers,!!$('#homework-plan-dialog .answer-explanation')]);
    $('#homework-plan-dialog').close();
  }
  window.fetch=previousFetch;
  homeworkAnswers.clear();
  const first={id:'42:11',title:'原题',courseName:'示例课',description:'旧说明',
    publishedAt:Date.now()-5000,deadline:Date.now()+86400000};
  recordHomeworkNotices([first]);
  const notice=localNotices.find(n=>n.id==='homework:42:11');
  showNotificationDetail(notice);
  const deadline=first.deadline-3600000;
  recordHomeworkNotices([{...first,title:'新题',description:'新说明',deadline}]);
  recordHomeworkNotices([{id:first.id,deadline:null}]);
  const body=$('#notification-detail-body').textContent;
  const updated=[$('#notification-detail-title').textContent,body.includes('新说明'),
    body.includes(new Date(deadline).toLocaleString('zh-CN')),notice.read,notice.deadline===deadline];
  recordHomeworkNotices([{id:first.id,deadline:null,deadlineCleared:true}]);
  const cleared=notice.deadline===null&&!$('#notification-detail-body').textContent.includes('截止时间');
  $('#notification-detail-dialog').close();
  const courseEntry={...first,type:5,id:'42:13',courseId:'42',leafId:'13',resourceId:'95',title:'课程中的试卷'};
  recordHomeworkNotices([courseEntry]);
  const courseNotice=localNotices.find(n=>n.title===courseEntry.title);
  showNotificationDetail(courseNotice);
  const classroomEntry={...first,type:5,id:'42:exam:95',courseId:'42',examId:'95',title:'课堂中的试卷',deadline};
  recordHomeworkNotices([classroomEntry]);
  const aliasNotice=[$('#notification-detail-title').textContent,courseNotice.read,courseNotice.deadline===deadline,
    localNotices.filter(n=>[courseEntry.title,classroomEntry.title].includes(n.title)).length];
  $('#notification-detail-dialog').close();
  loadLocalNotices();
  recordHomeworkNotices([{...courseEntry,title:'课程中的新题目'}]);
  recordHomeworkNotices([{...classroomEntry,id:'43:exam:95',courseId:'43',title:'另一门课程'}],['43:exam:95']);
  const sameExam=localNotices.filter(n=>n.title==='课程中的新题目'||n.title===classroomEntry.title);
  aliasNotice.push(sameExam.length,sameExam[0]?.read,localNotices.find(n=>n.title==='另一门课程')?.read);
  const previews=[],dialog=$('#homework-plan-dialog'),target=$('#homework-placeholder');
  const record=()=>previews.push([target.getAttribute('aria-disabled'),target.textContent,$('#homework-plan-result').textContent]);
  const phases=['preflight','uncertain'].map(submissionIssue=>homeworkCardState(first,{
    status:submissionIssue==='preflight'?'saved':'platform',savedVerified:true,submissionIssue
  })[1]);
  dialog.showModal();
  for(const type of [5,9,6]){
    planItem={...first,id:'42:'+type,type,completed:true,status:'submitted',score:90};
    planHistorical=type===9;
    homeworkPreview=null;
    paperView.open('7:'+planItem.id);
    await loadHomeworkPreview(planItem,++planRevision);
    record();
    const reading=target.onclick();
    target.click();
    await reading;
    record();
    target.click();
  }
  dialog.close();
  planHistorical=false;
  planItem=null;
  const model='00000000-0000-0000-0000-000000000042';
  courseCache=[{id:'42',name:'示例课'}];
  connectionData={connections:[{id:model,model:'test',name:'test'}],activeId:model};
  const modes=[];
  for(const submit of ['1min','5min','2min','on','off']){
    settings.homeworkCoursePolicies={7:{42:{autoStart:'on',generate:model,submit}}};
    renderCoursePolicies();
    modes.push($('.homework-submit-mode').selectedOptions[0].textContent);
  }
  jobs=[{id:'42:11',title:'已安排',courseId:'42',status:'waiting',submitAt:Date.now()+120000}];
  const messages=[],push=toastQueue.push;
  toastQueue.push=message=>messages.push(message);
  try {await notifyHomeworkPolicyChange('7','42','on')} finally {toastQueue.push=push}
  const planned=messages.some(m=>m.includes('原计划')&&m.includes('已安排')&&m.includes(new Date(jobs[0].submitAt).toLocaleString('zh-CN',{hour12:false})));
  return {before,restored,edited,prompt,logouts,unrelated,saved,references,updated,cleared,aliasNotice,previews,reads,phases,modes,planned};
})()`)
    checks.examIdentity = await view.executeJavaScript(`(async()=>{
  const previousFetch=window.fetch;
  const exam={type:5,courseId:'54',examId:'82',id:'54:exam:82',leafId:'82',source:'classroom-exam',
    title:'课堂试卷',status:'in-progress',publishedAt:Date.now()};
  const leaf={id:'54:12',leafId:'12',courseId:'54',resourceId:'82',type:5,title:'课程试卷',status:'in-progress'};
  const editor={id:leaf.id,activityType:5,examId:'82',courseId:'54',status:'active',appStarted:true,interactive:true,paperRevision:'v1'};
  const receipt={...editor,id:exam.id,status:'platform',interactive:false,submissionIssue:'uncertain'};
  let jobs=[],items=[exam],writes=0;
  const dialog=$('#homework-plan-dialog'),submit=$('#homework-plan-submit');
  window.fetch=async(url,options)=>{
    if(options?.method==='POST')writes++;
    if(url.startsWith('/api/homework/jobs?'))return Response.json({jobs});
    if(url.startsWith('/api/homework/preview?'))return Response.json({
      status:'in-progress',paperRevision:'v1',examId:'82',
      questions:[{type:1,id:'1',body:'第一题',options:[{key:'A',label:'A',content:'甲'}]}],
      responses:[{id:'1',values:['A']}]
    });
    return Response.json({items,existingIds:[]});
  };
  try {
    const locked=[];
    for (const pair of [[editor,receipt],[receipt,editor]]) {
      jobs=pair;
      await loadHomeworkJobs({local:true});
      await showHomeworkDetails(exam);
      locked.push([homeworkJobFor(exam)?.submissionIssue,$('#homework-plan-takeover').hidden,submit.disabled]);
      dialog.close();
    }
    jobs=[editor];
    await loadHomeworkJobs({local:true});
    await showHomeworkDetails(leaf);
    submit.click();
    const confirming=!!confirmPaper;
    items=[{...leaf,resourceId:'83',title:'另一张试卷'}];
    await loadHomework({force:true,quiet:true,pendingOnly:true});
    const invalidated=!confirmPaper&&!homeworkJobFor(items[0]);
    if(dialog.open)dialog.close();
    recordHomeworkNotices([exam]);
    const original=localNotices.find(n=>n.id==='homework:'+exam.id);
    const newAlias=original.leafKey;
    original.leafKey='homework:54:82';
    const exercise={...leaf,id:'54:82',leafId:'82',type:6,title:'独立练习',publishedAt:Date.now()};
    recordHomeworkNotices([exercise]);
    const another={...exercise,type:5,id:'54:81',leafId:'81',resourceId:'84',title:'另一个课程任务'};
    recordHomeworkNotices([{...exam,id:'54:exam:81',examId:'81',leafId:'81',title:'第二张试卷'},another]);
    const titles=localNotices.filter(n=>n.id.startsWith('homework:54:')).map(n=>n.title).sort();
    return {locked,confirming,invalidated,writes,newAlias:!!newAlias,titles};
  } finally {
    planItem=null;
    window.fetch=previousFetch;
  }
})()`)
    checks.homeworkRefresh = await view.executeJavaScript(`(async()=>{
  const original=window.fetch;
  const item={id:'42:12',title:'缓存作业',type:5,courseId:'42',courseName:'测试'};
  let list={items:[item],existingIds:[item.id]},tasks={jobs:[{...item,status:'active'}],scheduledStart:true};
  window.fetch=async url=>Response.json(url.startsWith('/api/homework/jobs?')?tasks:list);
  const refresh=async()=>{
    await loadHomework({force:true,quiet:true,pendingOnly:true});
    await loadHomeworkHistory(true,true);
    await loadHomeworkJobs({local:true}).catch(()=>{});
    renderHomework();
    return [homeworkCache[0]?.title,homeworkHistory[0]?.title,homeworkJobs[0]?.status,homeworkScheduledStart,
      !!homeworkScan.readFailed,!!homeworkHistoryScan.readFailed,!!$('[data-homework-reload]')];
  };
  try{
    const states=[await refresh()];
    list={};
    tasks={jobs:[null]};
    states.push(await refresh());
    list={items:[null]};
    tasks={};
    states.push(await refresh());
    list={items:[]};
    tasks={jobs:[]};
    states.push(await refresh());
    return states;
  } finally {
    window.fetch=original;
  }
})()`)
    checks.follow = await view.executeJavaScript(`(async()=>{
  key='fixture';
  const follow=$('#follow'),results=[];
  const lesson={id:'42',owner:'7',presentationId:'A',teacherPresentationId:'A',teacherPage:0,
    slides:[{id:'a1'},{id:'a2'}],presentations:[{id:'A',title:'A'},{id:'B',title:'B'}],problems:[],events:[]};
  for(const desktop of [false,true]){
    let reject=false,deck='A';
    const changes=[],switches=[],snapshot=()=>[state.lesson.presentationId,page,settings.followTeacher,follow.checked];
    settings.followTeacher=true;
    render({...state,lesson});
    window.pojingDesktop=desktop?{saveUserSettings:async next=>{
      if(reject)throw Error('synthetic');
      changes.push(next.followTeacher);
    }}:undefined;
    window.fetch=async (url,options)=>{
      if(url==='/api/room/follow'){
        if(reject)return Response.json({error:'synthetic'},{status:409});
        const body=JSON.parse(options.body);
        changes.push([body.owner,body.lessonId,body.followTeacher]);
      }
      if(url==='/api/presentation'){
        const body=JSON.parse(options.body);
        switches.push([body.id,body.following===true]);
        deck=body.id;
      }
      if(url==='/api/state')return Response.json({...state,lesson:{...state.lesson,presentationId:deck}});
      return Response.json({saved:true});
    };
    await switchPresentation('B');
    render({...state,lesson:{...state.lesson,teacherPage:1}});
    const manual=snapshot(),stored=localStorage.getItem('pojing-settings');
    reject=true;
    follow.checked=true;
    await follow.onchange();
    const failed=snapshot(),restored=localStorage.getItem('pojing-settings')===stored;
    reject=false;
    follow.checked=true;
    await follow.onchange();
    results.push({manual,failed,restored,resumed:snapshot(),changes,switches});
  }
  return results;
})()`)
    checks.manualPaging = await view.executeJavaScript(`(async()=>{
  const follow=$('#follow'),pages=[];
  const snapshot=()=>[page,follow.checked,settings.followTeacher];
  for(const failed of [false,true]){
    settings.followTeacher=true;
    render({...state,lesson:{...state.lesson,teacherPage:0,slides:[{id:'a1'},{id:'a2'},{id:'a3'}]}});
    const write=Promise.withResolvers();
    let count=0;
    window.pojingDesktop={saveUserSettings:async()=>{
      count++;
      await write.promise;
      if(failed)throw Error('busy');
    }};
    goToSlide(1);
    render({...state,lesson:{...state.lesson,teacherPage:0}});
    const pending=snapshot();
    goToSlide(2);
    render({...state,lesson:{...state.lesson,teacherPage:1}});
    write.resolve();
    await settingsWrite;
    await new Promise(resolve=>requestAnimationFrame(resolve));
    pages.push({pending,finished:snapshot(),count});
  }
  return pages;
})()`)
    checks.policySwitch = await view.executeJavaScript(`(async()=>{
  const model='00000000-0000-0000-0000-000000000042';
  const ai={activeId:model,connections:[{id:model,model:'demo',name:'demo',url:'https://example.invalid/v1'}]};
  const policy={generate:model,submit:'off'};
  settings.courseAIPolicies={7:{42:{...policy},43:{...policy}}};
  settings.homeworkCoursePolicies={7:{42:{...policy,autoStart:'on',submit:'on'}}};
  const saved=[];
  window.pojingDesktop={saveUserSettings:async next=>saved.push(next)};
  window.fetch=async()=>Response.json({jobs:[]});
  const enter=course=>render({...state,ai,lesson:{...state.lesson,id:'room-'+course,classroomId:course}});
  enter('42');
  const dialog=$('#room-tools-dialog');
  if(!dialog.open)dialog.showModal();
  const submit=$('#classroom-ai-submit');
  const open=async()=>{
    await submit.nextElementSibling.onclick();
    return $$(".select-menu[data-anchor='classroom-ai-submit'] .select-option");
  };
  const menu=await open();
  const close=menu[2].onclick();
  const clicked=[submit.value,!!settingsWrite];
  enter('43');
  await close;
  await settingsWrite;
  const pending=await open();
  enter('42');
  await pending[3].onclick();
  await settingsWrite;
  const courses=['42','43'].map(id=>settings.courseAIPolicies[7][id].submit);
  dialog.close();
  const mode=$('.homework-submit-mode');
  await mode.nextElementSibling.onclick();
  const closing=$$(".select-menu .select-option").find(row=>row.textContent==='仅保存').onclick();
  const saving=[mode.value,!!settingsWrite];
  await closing;
  await settingsWrite;
  return {clicked,courses,saving,writes:saved.length,homework:saved.at(-1).homeworkCoursePolicies[7][42].submit};
})()`)
    fs.writeFileSync(path.join(app.getPath("userData"), "layout.json"), JSON.stringify(checks))
    win.destroy()
    local.server.closeAllConnections()
    local.server.close()
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
