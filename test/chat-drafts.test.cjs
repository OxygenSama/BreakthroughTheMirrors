'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {memoryChatHistory}=require('../lib/chat-history.cjs');
const {createRestart}=require('../electron/restart.cjs');

// Exercise the shipped renderer handlers with in-memory history, a controlled
// save timer and synthetic NDJSON streams. No account or desktop app is opened.
const app=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
function section(start,end){
 const from=app.indexOf(start),to=app.indexOf(end,from);
 assert.ok(from>=0&&to>from,start);
 return app.slice(from,to);
}
const script=new vm.Script([
 section('function createChatThread()', 'function stopChatWelcome()'),
 section('function selectChat(', 'function chatTimeMarkup('),
 section('function syncChatModels(', 'function chatFigure('),
 section('function renderChatDraft()', "$('#ai-chat-page').addEventListener('click'"),
 section("$('#chat-capture-slide').onclick=", 'let connectionDelete=null;'),
].join('\n'));
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const file=name=>({kind:'text',name:name+'.txt',text:'sample '+name});
const thread=id=>({id,title:id,messages:[{role:'user',content:id}],draftText:id,draftAttachments:[file(id)]});

async function fixture(ids=[]){
 const history=memoryChatHistory(),state={profile:{id:'one'}},chatState={};
 history.save('one',ids.map(thread));
 const nodes=new Map(),timers=new Map(),notices=[],events=[];
 let timer=0;
 function $(id){
  if(!nodes.has(id))nodes.set(id,{
   value:'',style:{},listeners:{},classList:{contains:()=>true},getAttribute:()=>null,focus(){},
   querySelectorAll(selector){
    if(selector!=='[data-remove-attachment]')return [];
    this.buttons=[...this.innerHTML.matchAll(/data-remove-attachment="(\d+)"/g)].map(m=>({dataset:{removeAttachment:m[1]}}));
    return this.buttons;
   },
   addEventListener(type,listener){this.listeners[type]=listener;},
   fire(type,props={}){this.listeners[type]?.({target:this,...props});},
  });
  return nodes.get(id);
 }
 const input=$('#chat-input');
 async function api(path,data){
  if(path==='/ai/chats')return {threads:history.load(state.profile.id)};
  if(path==='/ai/chats/save'){
   assert.equal(data.owner,state.profile.id);
   events.push('write');
   return history.save(data.owner,data.threads);
  }
  if(path==='/ai/chat-attachment')return file(data.name.split('.')[0]);
  if(path==='/ai/chat-title')return {title:'sample'};
  throw Error('unexpected API call '+path);
 }
 const context=vm.createContext({
  state,chatState,$,api,crypto,AbortController,AbortSignal,loggingOut:false,esc:x=>x,task:fn=>fn,key:'fixture',
  window:{pojingChatFiles:{supported:()=>true},pojingChatView:require('../public/chat-view.js'),pojingChatProgress:require('../public/chat-progress.js')},
  setTimeout(fn){timers.set(++timer,fn);return timer;},clearTimeout:id=>timers.delete(id),
  setInterval(){},clearInterval(){},requestAnimationFrame:()=>1,cancelAnimationFrame(){},
  updateCanPrompt:true,connectionWrite:null,connectionTest:null,enteringRoom:null,leavingLesson:false,slideDownloading:false,speechUI:{isBusy:()=>false},
  homeworkScheduledStart:false,homeworkOpening:false,pendingPlanRequests:0,homeworkJobs:[],
  connectionData:{connections:[{id:'model'}]},connectionModelLabel:c=>c.id,
  readAttachmentData:async()=>'',resetChatMenu(){},renderChat(){},renderChatThreads(){},toast:s=>notices.push(s),
 });
 script.runInContext(context);
 const restart=createRestart({
  getWindow:()=>({isDestroyed:()=>false,webContents:{executeJavaScript:code=>vm.runInContext(code,context)}}),
  app:{relaunch:()=>events.push('relaunch'),quit:()=>events.push('quit')},flush:()=>events.push('settings'),
  args:[],onError:assert.fail,
 });
 await context.resetChat();
 return {api,events,history,context,state,chatState,$,notices,input,
  flush:context.window.pojingFlushChatDrafts,restart:()=>restart({forUpdate:true}),
  async tick(){for(const [id,fn] of [...timers]){timers.delete(id);fn();}await settle();},
  write(text,isComposing=false){input.value=text;input.fire('input',{isComposing});},
  saved:()=>history.load('one'),
 };
}

test('chat checks login and AI setup separately without consuming text or attachments',async()=>{
 const f=await fixture(['A']);
 f.context.connectionData={connections:[]};
 f.context.syncChatModels();
 f.context.fetch=assert.fail;
 f.write('question');
 const send=()=>f.$('#chat-form').onsubmit({preventDefault(){}});
 await send();
 assert.equal(f.notices.pop(),'请先在设置中添加 AI 连接');
 assert.equal(f.$('#chat-model').value,'__configure');
 assert.equal(f.input.value,'question');
 assert.equal(f.chatState.threads[0].messages.length,1);
 assert.deepEqual(f.chatState.threads[0].draftAttachments,[file('A')]);
 f.state.sessionRestore={checkingOwner:'one'};
 await send();
 assert.equal(f.notices.pop(),'正在确认登录状态，请稍候');
 f.state.profile=null;
 f.state.sessionRestore={pending:true};
 await send();
 assert.equal(f.notices.pop(),'正在确认登录状态，请稍候');
 f.state.sessionRestore={pending:false};
 await send();
 assert.equal(f.notices.pop(),'请先登录雨课堂');
 assert.equal(f.input.value,'question');
});

test('the picker uses newly saved models and restores the conversation model if still available',async()=>{
 const f=await fixture(['A','B']);
 f.state.ai={connections:[]}; // A state event can arrive later than the save response.
 f.context.connectionData={activeId:'new',connections:[{id:'new'},{id:'other'}]};
 f.context.syncChatModels();
 f.context.selectChat('B');
 assert.equal(f.chatState.connectionId,'new');
 f.history.save('one',[{...thread('A'),connectionId:'other'}]);
 await f.context.resetChat();
 assert.equal(f.$('#chat-model').value,'other');
 f.context.connectionData={activeId:'removed',connections:[{id:'new'}]};
 f.context.syncChatModels();
 assert.equal(f.chatState.connectionId,'new');
});

test('an unattended restart leaves API edits, open papers and a pending login alone',async()=>{
 const f=await fixture();
 const prepare=()=>f.context.window.pojingPrepareRestart(true);
 f.context.hasUnsavedConnection=()=>true;
 assert.equal(await prepare(),false);
 f.context.hasUnsavedConnection=()=>false;
 for(const id of ['#homework-plan-dialog','#homework-overwrite-dialog']){
  f.$(id).open=true;
  assert.equal(await prepare(),false);
  f.$(id).open=false;
 }
 f.state.sessionRestore={pending:true};
 assert.equal(await prepare(),false);
 f.state.sessionRestore.pending=false;
 f.write('待发送草稿');
 assert.equal(await prepare(),true);
 assert.equal(f.saved()[0].draftText,'待发送草稿');
});

test('a newly detected paper awaiting its start delay defers the update prompt and relaunch',async()=>{
 const f=await fixture();
 f.context.homeworkScheduledStart=true;
 assert.equal(f.context.canPromptUpdate(),false);
 assert.equal((await f.restart()).error,'busy');
 assert.deepEqual(f.events,[]);
 f.context.homeworkScheduledStart=false;
 assert.equal(f.context.canPromptUpdate(),true);
 assert.equal((await f.restart()).error,'');
});

test('a first text or attachment draft survives a deferred exit without generating extra empty chats',async()=>{
 for(const kind of ['text','attachment']){
  const f=await fixture();
  assert.equal(await f.flush(),true);
  assert.deepEqual(f.saved(),[]);
  if(kind==='text')f.write('first');
  else await f.context.attachChatFiles([{name:'first.txt',size:5}]);
  await f.tick();
  assert.equal(f.saved().length,1);
  f.context.newChat();
  f.context.newChat();
  assert.equal(await f.flush(),true);
  await f.context.resetChat();
  assert.equal(f.chatState.threads.length,1);
  if(kind==='text')assert.equal(f.input.value,'first');
  else assert.deepEqual(f.saved()[0].draftAttachments,[file('first')]);
 }
});

test('immediate restart saves both text and attachments before the debounce and before relaunch',async()=>{
 const f=await fixture();
 f.write('first');
 await f.context.attachChatFiles([{name:'first.txt',size:5}]);
 assert.equal((await f.restart()).error,'');
 assert.deepEqual(f.events,['write','settings','relaunch','quit']);
 assert.equal(f.saved()[0].draftText,'first');
 assert.deepEqual(f.saved()[0].draftAttachments,[file('first')]);
});

test('browsing saved threads does not rewrite chat history or replace its backup',async()=>{
 const f=await fixture(['A','B']);
 for(const id of ['A','B','A','A','B'])f.context.selectChat(id);
 await f.tick();
 assert.equal(await f.flush(),true);
 assert.deepEqual(f.events,[]);
 assert.equal(f.input.value,'B');
 f.write('changed B');
 f.context.selectChat('A');
 f.context.selectChat('B');
 await f.tick();
 assert.equal(await f.flush(),true);
 assert.deepEqual(f.events,['write']);
 assert.equal(f.saved()[1].draftText,'changed B');
});

test('a newly created conversation is saved once and reused when opened again',async()=>{
 const f=await fixture(['A']);
 f.context.newChat();
 assert.equal(await f.flush(),true);
 assert.equal(f.saved().length,2);
 const empty=f.chatState.active;
 f.context.selectChat('A');
 f.context.newChat();
 assert.equal(f.chatState.active,empty);
 assert.equal(await f.flush(),true);
 assert.deepEqual(f.events,['write']);
});

test('changing threads preserves each draft, including a late attachment and a subsequent removal',async()=>{
 const f=await fixture(['A','B']),gate=Promise.withResolvers();
 f.write('edited A');
 f.context.readAttachmentData=()=>gate.promise;
 const upload=f.context.attachChatFiles([{name:'extra.txt',size:5}]);
 assert.equal(await f.flush(),false);
 f.context.selectChat('B');
 f.write('edited B');
 gate.resolve('');
 await upload;
 assert.equal(await f.flush(),true);
 const [a,b]=f.saved();
 assert.deepEqual([a.draftText,b.draftText],['edited A','edited B']);
 assert.deepEqual(a.draftAttachments,[file('A'),file('extra')]);
 assert.deepEqual(b.draftAttachments,[file('B')]);
 f.context.selectChat('A');
 f.$('#chat-attachments').buttons[1].onclick();
 await f.tick();
 assert.deepEqual(f.saved()[0].draftAttachments,[file('A')]);
});

test('uncommitted IME text prevents send, thread changes and restart, then persists the committed text',async()=>{
 const f=await fixture(['A','B']);
 f.$('#chat-form').requestSubmit=()=>assert.fail('IME Enter submitted');
 f.input.fire('compositionstart');
 f.write('pin',true);
 f.input.fire('keydown',{key:'Enter',isComposing:false});
 f.context.selectChat('B');
 assert.equal(f.chatState.active,'A');
 assert.equal(await f.flush(),false);
 assert.equal((await f.restart()).error,'busy');
 assert.deepEqual(f.events,[]);
 f.input.value='拼';
 f.input.fire('compositionend');
 assert.equal(await f.flush(),true);
 assert.equal(f.saved()[0].draftText,'拼');
});

test('failed and unacknowledged saves block exit without clearing drafts and a later retry succeeds',async()=>{
 const f=await fixture(['A']);
 f.write('keep me');
 for(const result of [async()=>{throw Error('full');},async()=>({saved:false})]){
  f.context.api=result;
  assert.equal(await f.flush(),false);
  assert.equal((await f.restart()).error,'busy');
  assert.equal(f.input.value,'keep me');
  assert.equal(f.saved()[0].draftText,'A');
  assert.ok(f.notices.at(-1).includes('未保存'));
  assert.ok(!f.events.includes('quit'));
 }
 f.context.api=f.api;
 assert.equal(await f.flush(),true);
 assert.equal(f.saved()[0].draftText,'keep me');
});

test('a later edit during a save cannot be acknowledged by the old snapshot',async()=>{
 const f=await fixture(['A']),gate=Promise.withResolvers();
 f.context.api=async(path,data)=>{await gate.promise;return f.api(path,data);};
 f.write('old');
 const preparing=f.restart();
 await settle();
 f.write('changed while saving');
 gate.resolve();
 assert.equal((await preparing).error,'busy');
 assert.deepEqual(f.events,['write']);
 assert.equal(await f.flush(),true);
 assert.equal(f.saved()[0].draftText,'changed while saving');
});

test('a flush shares an identical in-flight write and refuses to exit on its failure',async()=>{
 const f=await fixture(['A']),gate=Promise.withResolvers();
 let writes=0;
 f.context.api=async()=>{writes++;return gate.promise;};
 f.write('keep');
 await f.tick();
 const saving=f.flush();
 gate.reject(Error('full'));
 assert.equal(await saving,false);
 assert.equal(writes,1);
 f.context.api=f.api;
 assert.equal(await f.flush(),true);
 assert.equal(f.saved()[0].draftText,'keep');
});

test('an owner change drops a stale attachment and clears the previous composer even if loading fails',async()=>{
 const f=await fixture(['A']),gate=Promise.withResolvers();
 f.context.readAttachmentData=()=>gate.promise;
 const upload=f.context.attachChatFiles([{name:'old.txt',size:3}]);
 f.state.profile.id='two';
 f.context.api=async()=>{throw Error('unreadable');};
 await f.context.resetChat();
 assert.equal(f.input.value,'');
 assert.equal(f.$('#chat-attachments').innerHTML,'');
 gate.resolve('');
 await upload;
 assert.deepEqual(f.history.load('two'),[]);
 assert.deepEqual(f.saved()[0].draftAttachments,[file('A')]);
 f.input.value='unsaved';
 assert.equal(await f.flush(),false);
});

test('a stream blocks exit and saves its partial and final text even after switching threads',async()=>{
 const f=await fixture(['A','B']);
 let body;
 f.context.fetch=async()=>new Response(new ReadableStream({start(controller){body=controller;}}));
 const sending=f.$('#chat-form').onsubmit({preventDefault(){}});
 await settle();
 f.context.selectChat('B');
 body.enqueue(Buffer.from('{"delta":"part A"}\n'));
 await settle();
 await f.tick();
 assert.equal(await f.flush(),false);
 assert.equal((await f.restart()).error,'busy');
 assert.equal(f.saved()[0].messages.at(-1).content,'part A');
 body.enqueue(Buffer.from('{"delta":" + B"}\n{"done":true,"completedAt":100}\n'));
 body.close();
 await sending;
 assert.equal((await f.restart()).error,'');
 assert.equal(f.saved()[0].messages.at(-1).content,'part A + B');
 assert.equal(f.saved()[0].messages.at(-1).pending,false);
 assert.deepEqual(f.saved()[1].draftAttachments,[file('B')]);
});

test('a session change while finishing the first reply never sends the old question to another account for a title',async()=>{
 const f=await fixture(),saved=Promise.withResolvers(),finish=Promise.withResolvers();
 let titles=0;
 f.context.api=async(path,data)=>{
  if(path==='/ai/chat-title')titles++;
  const result=await f.api(path,data);
  if(path==='/ai/chats/save'&&data.threads[0]?.messages.at(-1)?.completedAt){
   saved.resolve();
   await finish.promise;
  }
  return result;
 };
 f.context.fetch=async()=>new Response('{"delta":"answer"}\n{"done":true,"completedAt":100}\n');
 f.write('old question');
 const sending=f.$('#chat-form').onsubmit({preventDefault(){}});
 await saved.promise;
 f.state.profile.id='two';
 await f.context.resetChat();
 finish.resolve();
 await sending;
 assert.equal(titles,0);
 assert.deepEqual(f.history.load('two'),[]);
 assert.equal(f.saved()[0].messages.at(-1).content,'answer');
});

test('failed, stopped and unfinished turns never resend their question or attachments in the next request',async()=>{
 const f=await fixture();
 const ok=[{role:'user',content:'保留的提问',attachments:[file('good')]},{role:'assistant',content:'保留的回答'}];
 const broken=[{error:'模型接口返回 HTTP 413'},{error:'已停止生成'},{pending:true},{content:''}];
 const history=[...ok,...broken.flatMap((props,i)=>[
  {role:'user',content:'被排除的提问'+i,attachments:[file('bad'+i)]},
  {role:'assistant',content:'半段回答',...props}
 ])];
 const before=structuredClone(history);
 const next={role:'user',content:'下一条',attachments:[file('current')]};
 const context=f.context.chatContext([...history,next]);
 assert.equal(context.length,3);
 assert.match(context[0].content,/sample good/);
 assert.equal(context[1].content,'保留的回答');
 assert.match(context[2].content,/sample current/);
 assert.doesNotMatch(JSON.stringify(context),/被排除|半段|bad/);
 assert.deepEqual(history,before);
});
test('old turns remain paired when the 20 message limit or an orphaned reply is reached',async()=>{
 const f=await fixture();
 const messages=[{role:'assistant',content:'无对应问题'}];
 for(let i=1;i<=14;i++)messages.push({role:'user',content:'问题'+i},{role:'assistant',content:'回复'+i});
 const context=f.context.chatContext([...messages,{role:'user',content:'新问题'}]);
 assert.equal(context.length,19);
 assert.equal(context[0].content,'问题6');
 assert.equal(context.at(-2).content,'回复14');
 assert.equal(context.at(-1).content,'新问题');
 for(const [index,m] of context.entries())assert.equal(m.role,index%2?'assistant':'user');
});
test('reopening marks a partial stream as interrupted and keeps its local content out of model history',async()=>{
 const f=await fixture();
 const messages=[{role:'user',content:'旧问题',attachments:[file('previous')]},{role:'assistant',content:'还没写完',pending:true}];
 f.history.save('one',[{id:'interrupted',title:'保留原文',messages}]);
 await f.context.resetChat();
 const restored=f.chatState.threads[0].messages;
 assert.equal(restored[1].pending,false);
 assert.match(restored[1].error,/回复中断/);
 assert.equal(restored[1].content,'还没写完');
 const sent=f.context.chatContext([...restored,{role:'user',content:'新提问'}]);
 assert.equal(sent.length,1);
 assert.equal(sent[0].content,'新提问');
});
