const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
test('classroom list keeps refreshing with auto check-in off, and stops when signed out',()=>{
 let scan,reads=0;
 const c={settings:{checkin:'off'},state:{profile:{id:'7'}},scheduleAutoRefresh:(_interval,fn)=>scan=fn,refresh:()=>{reads++;return Promise.resolve();},toast(){}};
 const line=source.split('\n').find(s=>s.startsWith('scheduleAutoRefresh(30000,()=>state.profile&&refresh()'));
 assert(line);
 vm.runInNewContext(line,c);
 scan();assert.equal(reads,1);
 c.state.profile=null;scan();assert.equal(reads,1);
});
test('classroom automation uses independent saved course policies instead of forced-off values',()=>{const api=require('../public/ai-policy.js'),settings={courseAIPolicies:{7:{42:{generate:'on',submit:'on'}}},homeworkCoursePolicies:{7:{42:{generate:'off',submit:'off'}}}},c={settings,state:{profile:{id:'7'},lesson:{classroomId:'42'}},window:{pojingAIPolicy:api}};vm.createContext(c);vm.runInContext(source.match(/^function activeAIPolicy\(\).*$/m)[0],c);assert.equal(c.activeAIPolicy().generate,true);assert.equal(c.activeAIPolicy().submit,true);c.state.lesson.classroomId='43';assert.equal(c.activeAIPolicy().generate,false);});
test('the UI does not promise recovery of expired credentials',()=>{const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');assert(!html.includes('静默检查与续期'));assert(!html.includes('自动检查并更新凭据'));assert(!html.includes('session-renew-mode'));});
