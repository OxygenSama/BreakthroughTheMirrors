'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
const settings=html.match(/<section id="settings"[\s\S]*?<\/section>/)[0];

test('program, appearance and API settings share the wider column, with classroom connection and About on the right',()=>{
 const columns=settings.split('<div class="settings-column">').slice(1);
 assert.deepEqual(columns.map(column=>[...column.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m=>m[1])),[
  ['程序设置','个性化','API 设置'],['雨课堂连接','关于破镜']
 ]);
});

test('the preferences grid keeps its 65/35 split and stacks both columns when the content area is narrow',()=>{
 const css=fs.readFileSync(path.join(__dirname,'../public/conversation.css'),'utf8');
 assert.match(css,/\.settings-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.3fr\)\s+minmax\(306px,\s*0?\.7fr\)/);
 assert.match(css,/@container preferences \(width < 45rem\)\s*\{\s*\.settings-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test('public updates retain accessible names and status without requiring credentials',()=>{
 const updates=settings.slice(settings.indexOf('<div id="updates"'),settings.indexOf('<details>'));
 assert.match(updates,/id="automatic-updates-label">自动检查更新</);
 assert.match(updates,/<input\b[^>]*id="automatic-updates"[^>]*aria-labelledby="automatic-updates-label"/);
 assert.match(updates,/id="auto-install-row" hidden>[\s\S]*?id="auto-install-updates-label">自动更新</);
 assert.match(updates,/<input\b[^>]*role="switch"[^>]*id="auto-install-updates"[^>]*aria-labelledby="auto-install-updates-label"/);
 assert.doesNotMatch(updates,/updates-schedule/);
 assert.match(updates,/role="status"[\s\S]*id="update-status"[\s\S]*id="update-time"/);
 assert.match(settings,/id="about-preview" hidden>测试版</);
 assert.doesNotMatch(html,/update-(?:access|dialog|token)|github_pat_|私库授权/);
});

test('both update prompts have a labelled checkbox, a safe default and a separate explicit action',()=>{
 for(const [stage,action] of [['offer','安装更新'],['ready','立即重启']]){
  const id='update-'+stage;
  const markup=html.match(new RegExp('<dialog id="'+id+'-dialog"[\\s\\S]*?</dialog>'))[0];
  assert(markup.includes('aria-labelledby="'+id+'-title" aria-describedby="'+id+'-body"'));
  assert(markup.includes('id="'+id+'-title"') && markup.includes('id="'+id+'-body"'));
  assert(markup.includes('<input type="checkbox" id="'+id+'-check">自动检查更新</label>'));
  assert.match(markup,/autofocus>稍后<\/button>/);
  assert(markup.includes('>'+action+'</button>'));
 }
});
