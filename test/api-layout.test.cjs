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
  runDesktop(profile,'check-api-layout.cjs',{args:['--force-device-scale-factor=1.5']});
  snapshot=JSON.parse(fs.readFileSync(path.join(profile,'layout.json'),'utf8'));
});

test('Windows API labels stay on one line at 150% DPI, including saved models and inline errors',windows,()=>{
  const {checks}=snapshot;
  assert.equal(checks.length,6);
  for(const {width,scale,rows,overflow} of checks){
   assert.equal(scale,1.5);
   assert.equal(rows.length,4);
   assert.equal(overflow,0);
   for(const row of rows){
    const hint=width+'px '+row.label;
    assert.equal(row.lines,1,hint);
    assert.ok(row.textWidth<=row.room+.5,hint);
    assert.ok(Math.abs(row.x-rows[0].x)<.5,hint);
    assert.ok(row.errorOffset<.5,hint);
    assert.ok(width>=352?row.sideGap>0:row.topGap>0,hint);
   }
  }
 });

test('Windows chat and detached menus use the chat weight with the same Western text and title faces',windows,()=>{
 const {ui,title,chat,picker,headings,nav}=snapshot.fonts;
 assert.deepEqual(snapshot.fonts.weights,[430,530,630,430]);
 assert.equal(nav,ui);
 for(const [normal,scoped] of [[ui,[...chat,picker]],[title,headings]]){
  assert.match(normal,/"Source Han Sans CN"/);
  const expected=normal.replace('"Source Han Sans CN"','"Source Han Sans CN Chat"');
  for(const stack of scoped)assert.equal(stack,expected);
 }
});

test('the model field and other API fields dim once together, retaining the input hint',windows,()=>{
 const {disabled,enabled}=snapshot.fields;
 assert.ok(disabled.plain>0&&disabled.plain<1);
 assert.equal(disabled.model,disabled.plain);
 assert.equal(disabled.nested,1);
 assert.equal(enabled.model,1);
 assert.equal(enabled.plain,1);
 assert.match(disabled.placeholder,/模型/);
});
