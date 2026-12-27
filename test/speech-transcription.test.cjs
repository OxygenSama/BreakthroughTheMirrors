const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const childProcess=require('node:child_process');
const modelModule=require('../lib/speech-model.cjs');

const speechModule=require.resolve('../lib/speech.cjs');
const execFile=childProcess.execFile;
const audioUrl='https://fixture.invalid/speech.mp3';
const converter='fixture-ffmpeg.exe';
const transcript='This is a synthetic transcript.';
const unexpected=()=>assert.fail('Unexpected local fixture call');

function fixture(t,{fetcher,command=unexpected,digestOf}={}){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'pojing-speech-transcription-'));
 const unicode=/[^\x00-\x7f]/.test(directory),localAppData=process.env.LOCALAPPDATA;
 if(unicode)process.env.LOCALAPPDATA=directory;
 const runtime=path.join(directory,unicode?'PojingSpeech':'runtime');
 const source=Buffer.from('synthetic model');
 const originalSpec=modelModule.modelSpec;
 modelModule.modelSpec={...originalSpec,bytes:source.length};
 fs.mkdirSync(runtime,{recursive:true});
 fs.writeFileSync(path.join(runtime,'ggml-small.en.bin'),source);
 for(const [variant,cpu] of [['avx2','ggml-cpu-haswell.dll'],['portable','ggml-cpu-x64.dll']]){
  const subdir=path.join(runtime,variant);
  fs.mkdirSync(subdir);
  for(const name of ['whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll',cpu])fs.writeFileSync(path.join(subdir,name),'fixture');
 }
 const originalSpeech=require.cache[speechModule];
 delete require.cache[speechModule];
 t.after(()=>{
  if(originalSpeech)require.cache[speechModule]=originalSpeech;
  else delete require.cache[speechModule];
  modelModule.modelSpec=originalSpec;
  childProcess.execFile=execFile;
  if(unicode){
   if(localAppData===undefined)delete process.env.LOCALAPPDATA;
   else process.env.LOCALAPPDATA=localAppData;
  }
  fs.rmSync(directory,{recursive:true,force:true,maxRetries:3,retryDelay:50});
 });
 const commands=[],requests=[],cache=[];
 let cacheReads=0;
 t.mock.method(modelModule,'digestOf',digestOf||(()=>Promise.resolve(originalSpec.digest)));
 childProcess.execFile=(file,args,options,callback)=>{
  commands.push(file===converter?'converter':path.basename(path.dirname(file)));
  return command(file,args,options,callback);
 };
 const {createSpeech}=require(speechModule);
 const speech=createSpeech({directory,ffmpeg:converter,fetcher:(url,options)=>{
  assert.equal(url,audioUrl);
  requests.push(options);
  return fetcher?fetcher(options):new Response('synthetic audio');
 },cache:{
  scope:()=>{cacheReads++;return 'fixture-account';},
  set:(...entry)=>cache.push(entry)
 }});
 const work=()=>{
  const folder=path.join(runtime,'work');
  return fs.existsSync(folder)?fs.readdirSync(folder):[];
 };
 return {speech,commands,requests,cache,work,get cacheReads(){return cacheReads;}};
}

test('an already cancelled transcription does not read cache, prepare, or fetch',async t=>{
 const app=fixture(t,{digestOf:unexpected});
 const reason=Error('fixture account changed');
 await assert.rejects(app.speech.transcribe(audioUrl,unexpected,{signal:AbortSignal.abort(reason)}),error=>error===reason);
 assert.equal(app.cacheReads,0);
 assert.deepEqual(app.requests,[]);
 assert.deepEqual(app.work(),[]);
});

test('cancelling one transcription stops waiting without interrupting shared preparation',async t=>{
 const checked=Promise.withResolvers(),finish=Promise.withResolvers();
 const digestOf=()=>{checked.resolve();return finish.promise;};
 const app=fixture(t,{digestOf});
 const shared=app.speech.prepare();
 await checked.promise;
 const controller=new AbortController(),reason=Error('fixture account changed');
 const pending=app.speech.transcribe(audioUrl,unexpected,{signal:controller.signal});
 try{
  controller.abort(reason);
  await assert.rejects(pending,error=>error===reason);
  assert.deepEqual(app.requests,[]);
 }finally{finish.resolve(modelModule.modelSpec.digest);}
 assert.equal((await shared).converter,converter);
});

test('cancelling a streamed download closes the body and removes staged audio',{timeout:5000},async t=>{
 const streaming=Promise.withResolvers(),controller=new AbortController();
 let bodyCancelled=false;
 const app=fixture(t,{fetcher:()=>new Response(new ReadableStream({
  start(stream){stream.enqueue(Buffer.from('synthetic audio prefix'));},
  cancel(){bodyCancelled=true;}
 }))});
 const reason=Error('fixture account changed');
 const pending=app.speech.transcribe(audioUrl,(_label,progress)=>{
  if(progress?.done)streaming.resolve();
 },{signal:controller.signal});
 const rejected=assert.rejects(pending,error=>error===reason);
 await Promise.race([streaming.promise,rejected]);
 controller.abort(reason);
 await rejected;
 assert.equal(app.requests[0].signal.aborted,true);
 assert.equal(bodyCancelled,true);
 assert.deepEqual(app.commands,[]);
 assert.deepEqual(app.cache,[]);
 assert.deepEqual(app.work(),[]);
});

for(const phase of ['converter','avx2'])test(`cancellation stops the running ${phase} process without a fallback`,{timeout:5000},async t=>{
 const spawned=Promise.withResolvers(),closed=Promise.withResolvers(),controller=new AbortController();
 let child;
 const app=fixture(t,{command(file,_args,options,callback){
  assert.equal(options.signal,controller.signal);
  if(phase==='avx2'&&file===converter){callback(null,'');return;}
  assert.equal(file===converter?'converter':path.basename(path.dirname(file)),phase);
  child=execFile(process.execPath,['-e','setInterval(() => {}, 1000)'],options,callback);
  child.once('spawn',spawned.resolve);
  child.once('close',closed.resolve);
  return child;
 }});
 t.after(()=>child?.kill());
 const reason=Error('fixture account changed');
 const pending=app.speech.transcribe(audioUrl,undefined,{signal:controller.signal});
 const rejected=assert.rejects(pending,error=>error===reason);
 await Promise.race([spawned.promise,rejected]);
 controller.abort(reason);
 await rejected;
 await closed.promise;
 assert.deepEqual(app.commands,phase==='converter'?['converter']:['converter','avx2']);
 assert.deepEqual(app.cache,[]);
 assert.deepEqual(app.work(),[]);
});

test('a completed child cannot write transcript cache after cancellation',async t=>{
 const controller=new AbortController(),reason=Error('fixture account changed');
 const app=fixture(t,{command(file,args,_options,callback){
  if(file!==converter){
   fs.writeFileSync(args[args.indexOf('-of')+1]+'.txt',transcript);
   controller.abort(reason);
  }
  callback(null,'');
 }});
 await assert.rejects(app.speech.transcribe(audioUrl,undefined,{signal:controller.signal}),error=>error===reason);
 assert.deepEqual(app.commands,['converter','avx2']);
 assert.deepEqual(app.cache,[]);
 assert.deepEqual(app.work(),[]);
});

test('an ordinary child failure still falls back and successful transcription is cached',async t=>{
 const app=fixture(t,{command(file,args,options,callback){
  assert.equal(options.signal,undefined);
  if(path.basename(path.dirname(file))==='avx2'){callback(Error('fixture primary failed'));return;}
  if(file!==converter)fs.writeFileSync(args[args.indexOf('-of')+1]+'.txt',transcript);
  callback(null,'');
 }});
 assert.equal(await app.speech.transcribe(audioUrl),transcript);
 assert.deepEqual(app.commands,['converter','avx2','portable']);
 assert.deepEqual(app.cache.map(([,text])=>text),[transcript]);
 assert.deepEqual(app.work(),[]);
});
