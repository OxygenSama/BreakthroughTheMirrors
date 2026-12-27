'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');

const windows={skip:process.platform!=='win32'};
let snapshot;
test.before(t=>{
  if(windows.skip)return;
  const root=fs.realpathSync(os.tmpdir());
  const profile=fs.mkdtempSync(path.join(root,'pojing-form-'));
  t.after(()=>{
   if(path.dirname(fs.realpathSync(profile))===root&&path.basename(profile).startsWith('pojing-form-')){
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:4,retryDelay:150});
   }
  });
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const run=spawnSync(require('electron'),[
   path.join(__dirname,'fixtures','check-api-layout.cjs'),
   '--force-device-scale-factor=1.5','--user-data-dir='+profile
  ],{env,encoding:'utf8',windowsHide:true,timeout:30000});
  if(run.error)throw run.error;
  assert.equal(run.status,0,run.stderr||run.stdout);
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
 assert.equal(nav,ui);
 for(const [normal,scoped] of [[ui,[...chat,picker]],[title,headings]]){
  assert.match(normal,/"Source Han Sans CN"/);
  const expected=normal.replace('"Source Han Sans CN"','"Source Han Sans CN Chat"');
  for(const stack of scoped)assert.equal(stack,expected);
 }
});
