'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createServer}=require('../server.cjs');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('GET /license.txt serves the active application license, independent of the base installation',async t=>{
 const service=createServer({port:0}),origin=await service.start();
 t.after(()=>new Promise(resolve=>{service.server.close(resolve);service.server.closeAllConnections();}));
 const runtime=require('../lib/runtime.cjs'),base=runtime.base;
 runtime.base=__dirname;
 t.after(()=>{runtime.base=base;});
 const url=origin+'/license.txt';
 const response=await fetch(url,{headers:{Origin:origin}});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-type'),'text/plain; charset=utf-8');
 assert.equal(response.headers.get('cross-origin-resource-policy'),'same-origin');
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.equal(await response.text(),read('LICENSE'));
 assert.equal((await fetch(url,{headers:{Origin:'https://example.invalid'}})).status,403);
 assert.equal((await fetch(url,{method:'POST'})).status,405);
 assert.equal((await fetch(origin+'/LICENSE')).status,404);
});

const terms=require('../public/notice.js'),license=read('LICENSE');
const source=read('public/app.js');
const notice=source.slice(source.indexOf('const terms=window.pojingNotice;'),source.indexOf('window.pojingApplicationReady=initDesktop()'));
function fixture({browser=false,stored=null,readText=()=>license,accept=async()=>({accepted:true})}={}){
 const nodes=new Map(),details={hidden:true},calls=[];
 function $(selector){
  if(!nodes.has(selector))nodes.set(selector,{
   open:false,hidden:false,disabled:selector==='#notice-accept',
   closest:()=>details,querySelectorAll:()=>[],addEventListener(){},
   focus(){this.focused=true;},setAttribute(name,value){this[name]=value;},
   replaceChildren(...items){
    this.textContent=items.filter(item=>typeof item==='string').join('');
    this.breaks=items.filter(item=>item?.tag==='wbr').length;
   }
  });
  return nodes.get(selector);
 }
 const context={
  window:{pojingNotice:terms,pojingDesktop:browser?null:{
   acceptNotice(...versions){calls.push(versions);return accept();},
   control(action){calls.push(action);}
  }},
  localStorage:{getItem:()=>stored,setItem:(key,value)=>calls.push([key,value])},
  document:{createElement:tag=>({tag})},AbortSignal,$,$$:()=>[$('privacy'),$('about')],
  fetch:async url=>{
   assert.equal(url,'/license.txt');
   return {ok:true,text:readText};
  },
  showAnimated:id=>{$(id).open=true;},dismissAnimated:async id=>{$(id).open=false;},
  state:{profile:{}},start:async()=>{calls.push('start');}
 };
 const api=vm.runInNewContext(notice+'\n;({onboard,licenseLoaded})',context);
 return {...api,$,details,calls,dialog:$('#notice-dialog'),agree:$('#notice-accept'),retry:$('#notice-retry')};
}

test('both scrollable documents share their full sources and one explicit acceptance',async()=>{
 const html=read('public/index.html');
 for(const name of ['about-notice','about-license','about-history']){
  assert.match(html,new RegExp('class="[^"]*about-scroll" role="region" tabindex="0" aria-labelledby="'+name+'-title"'));
 }
 assert.match(html,/id="notice-accept"[^>]+disabled>同意两项并进入/);
 assert.match(read('public/conversation.css'),/\.about-card \.about-scroll\s*\{[^}]*max-block-size:/);
 assert.match(read('public/style.css'),/\.about-scroll\s*\{[^}]*overflow: hidden auto;[^}]*overscroll-behavior-y: contain/);
 assert.match(terms.html,/仅限非商业用途.*分发或对外提供在线服务.*同一协议公开完整源码.*个人自用.*无需公开/);
 assert.match(terms.html,/优先直连 GitHub.*网络故障.*gh-proxy\.com 仅用于查询公开版本和更新包信息/);
 assert.match(terms.html,/ghproxy\.net 仅用于下载公开更新包.*IP 地址和请求路径.*关闭自动检查更新/);
 const body=Promise.withResolvers(),accept=Promise.withResolvers();
 const f=fixture({readText:()=>body.promise,accept:()=>accept.promise});
 const ready=f.onboard({noticeAccepted:false});
 assert.equal(f.dialog.open,true);
 assert.equal(f.details.hidden,true);
 assert.equal(f.agree.disabled,true);
 await f.agree.onclick();
 assert.deepEqual(f.calls,[]);
 const text=license.replace('一、许可范围','一、许可范围\n<em>原文</em> & 内容');
 body.resolve(text);
 assert.equal(await ready,true);
 assert.equal(f.details.hidden,false);
 for(const id of ['#license-copy','#notice-license-copy']){
  assert.equal(f.$(id).textContent,text);
  assert.equal(f.$(id).innerHTML,undefined);
  assert.equal(f.$(id).breaks,1);
 }
 assert.equal(f.$('privacy').innerHTML,terms.html);
 assert.equal(f.$('about').innerHTML,terms.html);
 assert.equal(f.agree.disabled,false);
 const pending=f.agree.onclick();
 await f.agree.onclick();
 assert.deepEqual(f.calls,[[terms.version,terms.licenseVersion]]);
 assert.equal(f.dialog.open,true);
 assert.equal(f.$('#notice-exit').disabled,true);
 accept.resolve({accepted:true});
 await pending;
 assert.equal(f.dialog.open,false);
 assert.deepEqual(f.calls,[[terms.version,terms.licenseVersion],'start']);
});

test('missing, wrong-version and truncated terms prevent startup until retry loads the full license',async()=>{
 for(const bad of ['',license.replace(terms.licenseVersion,'0.0'),license.slice(0,-25),null]){
  let failed=true;
  const f=fixture({readText:()=>{if(failed&&bad===null)throw Error('offline');return failed?bad:license;}});
  assert.equal(await f.onboard({noticeAccepted:false}),false);
  assert.equal(f.agree.disabled,true);
  assert.equal(f.retry.hidden,false);
  await f.agree.onclick();
  assert.deepEqual(f.calls,[]);
  failed=false;
  await f.retry.onclick();
  assert.equal(f.$('#notice-license-copy').focused,true);
  assert.equal(f.agree.disabled,false);
  assert.equal(f.retry.hidden,true);
  assert.equal(f.$('#license-copy').textContent,license);
  f.$('#notice-exit').onclick();
  assert.deepEqual(f.calls,['quit']);
 }
});

test('failure to persist consent keeps the dialog usable and does not start the session',async()=>{
 let attempt=0;
 const f=fixture({accept:async()=>{
  if(++attempt===1)throw Error('read only');
  return {accepted:attempt===3};
 }});
 await f.onboard({});
 for(let i=0;i<2;i++){
  await f.agree.onclick();
  assert.equal(f.dialog.open,true);
  assert.equal(f.$('#notice-error').hidden,false);
  assert.equal(f.$('#notice-exit').disabled,false);
  assert.equal(f.agree.disabled,false);
  assert(!f.calls.includes('start'));
 }
 await f.agree.onclick();
 assert.equal(f.calls.at(-1),'start');
 assert.equal(f.dialog.open,false);
});

test('browser consent requires both exact versions and ignores legacy acceptance',async()=>{
 const current=terms.version+':'+terms.licenseVersion;
 for(const stored of [null,'true',String(terms.version-1),String(terms.version),terms.version+':0.9',current]){
  const f=fixture({browser:true,stored});
  await f.onboard({noticeAccepted:true});
  if(stored===current){
   assert.deepEqual(f.calls,['start']);
   assert.equal(f.dialog.open,false);
  }else{
   assert.equal(f.dialog.open,true);
   await f.agree.onclick();
   assert.deepEqual(f.calls,[['pojing-notice-accepted',current],'start']);
  }
 }
});
