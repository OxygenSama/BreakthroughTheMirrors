const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createServer}=require('../server.cjs');
const {AccountConnections}=require('../lib/account-connections.cjs');

test('logout hides API data, another account is isolated, and the same account restores after restart',async t=>{
 class FakePlatform extends EventEmitter{
  constructor(){super();this.cookies=new Map;this.profile=null;this.connection='offline';}
  cookie(){return this.cookies.get('sessionid')?'sessionid='+this.cookies.get('sessionid'):'';}
  publicLesson(){return null;}
  async qr(){return {image:'fixture'};}
  async poll(){const value=this.nextAccount;this.cookies.set('sessionid',value);this.profile={id:value,name:'测试用户'};this.emit('session');return {status:'logged-in',profile:this.profile};}
  logout(){this.cookies.clear();this.profile=null;this.emit('state');}
 }
 const platform=new FakePlatform();
 let archive;const app=createServer({port:0,platform,onAIConfig:value=>{archive=structuredClone(value);}}),origin=await app.start();
 t.after(()=>new Promise(resolve=>{app.server.close(resolve);app.server.closeAllConnections();}));
 const boot=await fetch(origin+'/api/bootstrap').then(r=>r.json());
 const post=async(route,data={})=>{const r=await fetch(origin+'/api'+route,{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':boot.token},body:JSON.stringify(data)});return {status:r.status,data:await r.json()};};
 const login=async id=>{
  platform.nextAccount=id;
  assert.equal((await post('/login/qr')).status,200);
  assert.equal((await post('/login/poll')).data.status,'logged-in');
 };
 assert.equal((await post('/ai/config',{url:'https://api.example/v1',model:'private-model'})).status,400);
 assert.equal((await post('/login/cookie',{cookie:'account-A'})).status,404);
 await login('account-A');
 for(const route of ['/login/qr','/login/poll']){
  const result=await post(route);
  assert.equal(result.status,409);
  assert.equal(app.state().profile.id,'account-A');
 }
 const saved=await post('/ai/config',{name:'private-name',url:'https://api.example/v1',model:'private-model',key:'private-secret'});
 assert.equal(saved.status,200);assert(!JSON.stringify(saved).includes('private-secret'));
 await post('/logout');const out=app.state();assert.equal(out.profile,null);assert.equal(out.ai.configured,false);assert.equal(out.ai.connections.length,0);assert(!JSON.stringify(out).includes('private-'));
 await login('account-B');assert.equal(app.state().ai.connections.length,0);
 assert.equal((await post('/ai/select',{id:saved.data.activeId})).status,400);
 await post('/logout');await login('account-A');assert.equal(app.state().ai.activeId,saved.data.activeId);
 const restarted=new AccountConnections(archive);assert.equal(restarted.status().connections.length,0);restarted.activate({id:'account-B'});assert.equal(restarted.status().connections.length,0);restarted.activate({id:'account-A'});assert.equal(restarted.current().config.key,'private-secret');
});

test('legacy connections migrate only to their recorded owner and unowned archives remain intact',()=>{
 const legacy={activeId:'old',connections:[{id:'old',name:'old connection',url:'https://api.example',model:'m',key:'secret'}]};
 const bank=new AccountConnections(legacy,'A');bank.activate({id:'B'});assert.equal(bank.status().connections.length,0);bank.activate({id:'A'});assert.equal(bank.status().activeId,'old');
 const unknown=new AccountConnections(legacy);unknown.activate({id:'B'});assert.equal(unknown.status().connections.length,0);assert.deepEqual(unknown.export().legacy.config,legacy);
});
