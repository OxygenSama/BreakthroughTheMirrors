'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {temporaryProfile,runDesktop}=require('./fixtures/desktop.cjs');

const windows={skip:process.platform!=='win32'};
let snapshot;
test.before(t=>{
 if(windows.skip)return;
 const profile=temporaryProfile(t);
 runDesktop(profile,'check-chat-render.cjs');
 snapshot=JSON.parse(fs.readFileSync(path.join(profile,'chat-render.json'),'utf8'));
});

test('streaming preserves selection, code scroll and expanded sources in older messages',windows,()=>{
 const {history}=snapshot;
 assert.equal(history.original,'上次的问题');
 assert.equal(history.selection,history.original);
 assert.ok(history.left>0);
 assert.equal(history.scroll,history.left);
 assert.ok(history.stable&&history.expanded);
});

test('the current answer stays live until post-processing finishes and survives a title change',windows,()=>{
 assert.deepEqual(snapshot.final,{live:true,count:4,reused:true,warning:true,time:true});
});

test('replacing the transcript or loading the same thread id for a different account discards stale rows',windows,()=>{
 assert.ok(snapshot.replaced&&snapshot.isolated&&snapshot.empty);
});
