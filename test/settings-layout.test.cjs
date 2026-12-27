'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
const settings=html.match(/<section id="settings"[\s\S]*?<\/section>/)[0];

test('personalization follows program settings in the first column and About comes last on narrow screens',()=>{
 const columns=settings.split('<div class="settings-column">').slice(1);
 assert.deepEqual(columns.map(column=>[...column.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m=>m[1])),[
  ['程序设置','个性化','雨课堂连接'],['API 设置','关于破镜']
 ]);
});

test('update controls retain accessible names, status and token guidance without the extra captions',()=>{
 const updates=settings.slice(settings.indexOf('<div id="updates"'),settings.indexOf('<details>'));
 const dialog=html.match(/<dialog id="update-dialog"[\s\S]*?<\/dialog>/)[0];
 assert.match(updates,/id="automatic-updates-label">自动检查更新</);
 assert.match(updates,/<input\b[^>]*id="automatic-updates"[^>]*aria-labelledby="automatic-updates-label"/);
 assert.doesNotMatch(updates,/updates-schedule/);
 assert.match(updates,/role="status"[\s\S]*id="update-status"[\s\S]*id="update-time"/);
 assert.match(dialog,/aria-describedby="update-help"/);
 assert.match(dialog,/id="update-help"[^<]*<a href="https:\/\/github\.com\/settings\/personal-access-tokens\/new\?[^"]*contents=read"[^>]*>[^<]+<\/a>[^<]*Contents 只读/);
 assert.doesNotMatch(dialog,/class="muted small"/);
 assert.match(dialog,/aria-describedby="update-access-error"[\s\S]*role="status"[^>]*id="update-access-error"/);
});
