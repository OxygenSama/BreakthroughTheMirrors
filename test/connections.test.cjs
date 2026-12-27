const test=require('node:test'),assert=require('node:assert/strict');
const {Connections}=require('../lib/connections.cjs');
test('one saved connection keeps distinct model IDs and tests each model without saving edits',async()=>{
 const calls=[];
 const c=new Connections(null,async(_url,options)=>{
  const {model}=JSON.parse(options.body);
  calls.push({model,authorization:options.headers.Authorization});
  return model==='offline'?new Response('',{status:503}):Response.json({choices:[{message:{content:'OK'}}]});
 });
 const data=c.save({name:'Course models',url:'https://provider.example/v1',models:['alpha','beta'],key:'secret'});
 const [group]=data.groups;
 const beta=data.connections.find(c=>c.model==='beta');
 c.select(beta.id);
 c.save({id:group.id,url:group.url,models:['beta','offline']});
 assert.equal(c.activeId,beta.id);
 const restored=new Connections(c.export());
 const outcome=await c.testConnection({id:group.id,url:group.url,models:['beta','offline']});
 assert.deepEqual(outcome,{connected:false,models:[{model:'beta',connected:true},{model:'offline',connected:false,error:'模型接口返回 HTTP 503'}]});
 assert.deepEqual(calls,[{model:'beta',authorization:'Bearer secret'},{model:'offline',authorization:'Bearer secret'}]);
 assert.equal(restored.activeId,beta.id);
 assert.deepEqual(restored.status().groups[0].models,['beta','offline']);
 assert(!JSON.stringify(c.status()).includes('secret'));
 assert.equal(restored.remove(group.id).connections.length,0);
});
test('multiple connections retain separate keys and migrate the legacy configuration',()=>{const c=new Connections({url:'https://first.example/v1',model:'a',key:'first-key'});const first=c.activeId;c.save({name:'second',url:'https://second.example/v1',model:'b',key:'second-key'});const second=c.activeId;c.select(first);c.save({id:first,name:'edited',url:'https://first.example/v1',model:'a2',key:''});assert.equal(c.config.key,'first-key');const restored=new Connections(c.export());restored.select(second);assert.equal(restored.config.key,'second-key');assert.equal(restored.items.size,2);assert(!JSON.stringify(restored.status()).includes('second-key'));});
test('models are independently named and templates never mutate the source',()=>{const c=new Connections;c.save({name:'快速回答',url:'https://provider.example/v1',model:'alpha',key:'private-key'});const original=c.activeId;c.save({templateId:original,name:'深入解释',url:'https://provider.example/v1',model:'beta',key:''});const second=c.activeId;assert.notEqual(second,original);assert.equal(c.items.get(second).key,'private-key');c.save({id:second,name:'数学助手',url:'https://provider.example/v1',model:'gamma',key:''});assert.equal(c.items.get(original).model,'alpha');assert.equal(c.items.get(original).name,'快速回答');assert.equal(c.status().groups.length,2);assert(!JSON.stringify(c.status()).includes('private-key'));const restored=new Connections(c.export());assert.equal(restored.items.get(second).name,'数学助手');assert.throws(()=>c.save({model:'a,b',url:'https://provider.example/v1'}),/一个模型/);});
test('old grouped configurations retain all IDs keys and active selection as independent models',()=>{const c=new Connections({activeId:'b',connections:[{id:'a',groupId:'group',name:'Provider',model:'alpha',url:'https://provider.example',key:'secret'},{id:'b',groupId:'group',name:'Provider',model:'beta',url:'https://provider.example',key:'secret'}]});c.save({id:'b',name:'Different',model:'beta-new',url:'https://provider.example'});assert.equal(c.items.size,2);assert.equal(c.items.get('a').model,'alpha');assert.equal(c.items.get('b').key,'secret');assert.equal(c.activeId,'b');});
