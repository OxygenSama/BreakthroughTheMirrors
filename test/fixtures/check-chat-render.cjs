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
      width: 940,
      height: 660,
      webPreferences: { backgroundThrottling: false },
    })
    const view = win.webContents
    view.session.webRequest.onBeforeRequest((details, reply) => {
      const url = new URL(details.url)
      reply({ cancel: url.origin !== origin || url.pathname === "/api/ai/source-icon" })
    })
    await win.loadURL(origin)
    const result = await view.executeJavaScript(`(async()=>{
  document.querySelector('#notice-dialog').close();
  tab('ai-chat-page');
  const box=document.querySelector('#chat-messages'),pick=s=>box.querySelector(s);
  const fence=String.fromCharCode(96).repeat(3),nl=String.fromCharCode(10);
  const code=[fence+'js','const x = "'+'abc'.repeat(200)+'";',fence].join(nl);
  const sources=Array.from({length:4},(_,i)=>({url:'https://example.org/'+i,title:'来源 '+i}));
  const thread={id:'one',title:'课后整理',messages:[
   {role:'user',content:'上次的问题'},
   {role:'assistant',content:code,sources,completedAt:1000}
  ]};
  chatState.threads=[thread];
  chatState.active=thread.id;
  renderChat();
  await document.fonts.ready;
  const first=box.firstElementChild,details=pick('.chat-source-more'),pre=pick('pre');
  details.open=true;
  pre.scrollLeft=80;
  const left=pre.scrollLeft;
  const selection=getSelection(),range=document.createRange();
  range.selectNodeContents(first.querySelector('p'));
  selection.removeAllRanges();
  selection.addRange(range);
  const original=selection.toString();
  const answer={role:'assistant',content:'',pending:true,createdAt:2000};
  thread.messages.push({role:'user',content:'新的问题'},answer);
  chatState.busy=true;
  for(const part of ['正文','第一段','第二段']){
   answer.content+=part;
   renderChat();
  }
  const live=box.lastElementChild.textContent.includes('正文第一段第二段');
  window.pojingChatProgress.event(answer,{done:true,completedAt:4000});
  renderChat();
  answer.imageWarning='未能保存图片';
  chatState.busy=false;
  renderChat();
  const completed=box.lastElementChild;
  thread.title='修改标题';
  renderChat();
  const history={left,scroll:pick('pre').scrollLeft,original,selection:selection.toString(),
   stable:box.firstElementChild===first,expanded:details.isConnected&&details.open};
  const final={live,count:box.children.length,reused:completed===box.lastElementChild,
   warning:!!pick('article:last-child .chat-error'),time:!!pick('article:last-child time')};
  thread.messages.splice(1,3,{role:'assistant',content:'替换后的记录'});
  renderChat();
  const replaced=box.children.length===2&&box.lastElementChild.textContent.includes('替换后的记录')&&!details.isConnected;
  chatState.threads=[{id:thread.id,title:'重新载入',messages:[{role:'user',content:'另一个账号'}]}];
  renderChat();
  const isolated=box.children.length===1&&box.textContent==='另一个账号'&&!first.isConnected;
  chatState.active=null;
  renderChat();
  return {history,final,replaced,isolated,empty:!box.childElementCount};
 })()`)
    fs.writeFileSync(path.join(app.getPath("userData"), "chat-render.json"), JSON.stringify(result))
    win.destroy()
    local.server.closeAllConnections()
    local.server.close()
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
