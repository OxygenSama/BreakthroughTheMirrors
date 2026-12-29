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
  document.querySelector('#notice-dialog').close();
  tab('settings');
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
  return {checks:result,fields:{disabled,enabled},fonts:{ui,title,chat,picker,headings,nav:family('#advanced'),weights}};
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
