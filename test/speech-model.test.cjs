const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs'),crypto=require('node:crypto');
const {downloadSpeechModel}=require('../lib/speech-model.cjs');
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-speech-parts-')),file=path.join(dir,'mock.bin');
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const content=Buffer.from('only synthetic bytes, not a model');
 const spec={bytes:content.length,url:'https://mock.invalid/local',digest:crypto.createHash('sha256').update(content).digest('hex')};
 const requests=[],reports=[];
 const read=async(_url,{headers})=>{
  const [,from,to]=/bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
  requests.push([from,to]);
  return new Response(content.subarray(from,to+1),{status:206,headers:{'content-range':'bytes '+from+'-'+to+'/'+spec.bytes}});
 };
 const load=(fetch=read)=>downloadSpeechModel(file,fetch,(value,total)=>reports.push([value,total]),{spec,chunkBytes:9,retryMs:0});
 return {content,spec,requests,reports,file,read,load};
}
test('a resumed speech model verifies its entire prefix and downloads only missing ranges',async t=>{
 const f=setup(t);fs.writeFileSync(f.file+'.part',f.content.subarray(0,6));
 await f.load();assert.deepEqual(f.requests,[[6,14],[15,23],[24,32]]);
 assert.deepEqual(fs.readFileSync(f.file),f.content);assert.equal(fs.existsSync(f.file+'.part'),false);
 assert.deepEqual(f.reports.at(-1),[f.content.length,f.content.length]);
 await f.load(()=>assert.fail('downloaded a verified file twice'));
});
test('a server that ignores Range cannot append a second copy to existing bytes',async t=>{
 const f=setup(t);fs.writeFileSync(f.file+'.part',f.content.subarray(0,8));
 await f.load(async()=>new Response(f.content));assert.deepEqual(fs.readFileSync(f.file),f.content);
});
test('a transient failure retries from the last completed range',async t=>{
 const f=setup(t);let fails=0;
 await f.load(async(url,options)=>{
  if(options.headers.Range==='bytes=9-17'&&fails++===0)throw new TypeError('offline');
  return f.read(url,options);
 });
 assert.equal(fails,2);assert.deepEqual(fs.readFileSync(f.file),f.content);
});
test('a bad byte range or invalid digest is rejected before installing anything',async t=>{
 const f=setup(t);
 await assert.rejects(f.load(async()=>new Response('invalid',{status:206,headers:{'content-range':'bytes 4-9/99'}})),/续传位置/);
 assert(!fs.existsSync(f.file));
 fs.writeFileSync(f.file+'.part','oops');
 await assert.rejects(f.load(),/校验失败/);
 assert(!fs.existsSync(f.file));assert(!fs.existsSync(f.file+'.part'));
 await f.load();assert.deepEqual(fs.readFileSync(f.file),f.content);
});
test('repeated partial progress is resumable, while a stalled connection stops after bounded retries',async t=>{
 const f=setup(t);
 let attempts=0;
 await assert.rejects(f.load(async()=>{attempts++;throw new TypeError('no connection');}),/no connection/);
 assert.equal(attempts,4);
 let partials=0;
 await f.load(async(url,options)=>{
  const response=await f.read(url,options);
  if(partials++>=5)return response;
  return new Response((await response.arrayBuffer()).slice(0,3),{status:206,headers:response.headers});
 });
 assert.deepEqual(f.requests.slice(0,6).map(([from])=>from),[0,3,6,9,12,15]);
 assert.deepEqual(fs.readFileSync(f.file),f.content);
});
