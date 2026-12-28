const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
test('declining the first notice never grants consent on the next launch',async()=>{
 let opened=0,started=0;
 const context={window:{pojingDesktop:{}},licenseLoaded:Promise.resolve(),licenseReady:true,showAnimated:()=>opened++,start:async()=>started++,localStorage:{getItem:()=>null}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('async function onboard('),source.indexOf("$('#notice-dialog').addEventListener")),context);
 await context.onboard({noticeAccepted:false});await context.onboard({noticeAccepted:false});await context.onboard({noticeAccepted:'false'});
 assert.equal(opened,3);assert.equal(started,0);
 await context.onboard({noticeAccepted:true});assert.equal(started,1);
});

test('QR is the only sign-in panel and manual credential routes are absent',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),server=fs.readFileSync(path.join(__dirname,'../server.cjs'),'utf8');
 assert.match(html,/id="qr-image"/);
 assert.match(html,/id="qr-refresh"/);
 assert(!/data-login-(?:mode|panel)|id="cookie-form"/.test(html));
 assert(!/case '\/api\/login\/(?:cookie|sms|password)/.test(server));
});
