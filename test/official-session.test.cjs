const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),{EventEmitter}=require('node:events');
const BASE='https://changjiang.yuketang.cn';
test('official view allows exam navigation, retains exam cookies on rotation, and clears on logout',async()=>{
 const cookies=new Map,clears=[];let contents,cookie='sessionid=first; csrftoken=old',origin=BASE;
 const storage={async clearStorageData(options){clears.push(options);cookies.clear();},cookies:{async set(c){cookies.set(c.url+':'+c.name,c.value);},async remove(url,name){cookies.delete(url+':'+name);}}};
 class View{constructor(){contents=this.webContents=new EventEmitter;contents.setWindowOpenHandler=fn=>contents.open=fn;contents.loadURL=async url=>{contents.url=url;};contents.insertCSS=async()=>{};contents.close=()=>{};}setBorderRadius(){}setBounds(){}}
 const module={exports:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../electron/official.cjs'),'utf8'),{module,require:name=>name==='./text-menu.cjs'?{attachTextMenu(){}}:name==='electron'?{WebContentsView:View,session:{fromPartition:()=>storage}}:name.endsWith('ui-motion.js')?{courseOffset:()=>0}:name.endsWith('rain-node.cjs')?require('../lib/rain-node.cjs'):require('node:module').createRequire(require.resolve('../electron/official.cjs'))(name),setTimeout,clearTimeout,URL,Date});
 const api=module.exports.officialCourses({getContentSize:()=>[1200,800],contentView:{addChildView(){},removeChildView(){}}},()=>cookie,undefined,undefined,()=>origin);
 await api.open({id:'42',bounds:{x:80,y:100,width:900,height:600}});
 let prevented=false;contents.emit('will-navigate',{preventDefault(){prevented=true;}},'https://examination.xuetangx.com/login?crypt=synthetic');assert(!prevented);
 contents.emit('will-navigate',{preventDefault(){prevented=true;}},'https://outside.invalid/');assert(prevented);
 assert.equal(contents.open({url:'https://examination.xuetangx.com/start/123'}).action,'deny');assert.equal(contents.url,'https://examination.xuetangx.com/start/123');
 cookies.set('https://examination.xuetangx.com:exam_session','synthetic');cookie='sessionid=rotated';await api.open({id:'42'});
 assert.equal(clears.length,1);assert.equal(cookies.get('https://examination.xuetangx.com:exam_session'),'synthetic');assert.equal(cookies.get(BASE+':sessionid'),'rotated');assert(!cookies.has(BASE+':csrftoken'));
 prevented=false;contents.emit('will-redirect',{preventDefault(){prevented=true;}},'https://outside.invalid/',false,true);assert(prevented);
 origin='https://pro.yuketang.cn';cookie='sessionid=second-node';await api.open({id:'42'});
 assert.equal(contents.url,origin+'/v2/web/studentLog/42');
 assert.equal(cookies.get(origin+':sessionid'),'second-node');
 assert(!cookies.has(BASE+':sessionid'));
 assert(!cookies.has('https://examination.xuetangx.com:exam_session'));
 await api.clear();assert.equal(cookies.size,0);
});
