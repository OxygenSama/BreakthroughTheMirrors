'use strict';
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const {createServer}=require('../../server.cjs');

app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const local=createServer({port:0});
 const origin=await local.start();
 const win=new BrowserWindow({show:false,width:1196,height:820,webPreferences:{backgroundThrottling:false}});
 const view=win.webContents;
 view.session.webRequest.onBeforeRequest((details,reply)=>reply({cancel:new URL(details.url).origin!==origin}));
 await win.loadURL(origin);
 const checks=await view.executeJavaScript(`(async()=>{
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
 })()`);
 fs.writeFileSync(path.join(app.getPath('userData'),'layout.json'),JSON.stringify(checks));
 win.destroy();
 local.server.closeAllConnections();
 local.server.close();
 app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
