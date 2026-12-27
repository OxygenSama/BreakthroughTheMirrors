const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFile,execFileSync}=require('node:child_process'),{promisify}=require('node:util');
const {addAbortListener}=require('node:events');
const {Readable,Transform}=require('node:stream'),{pipeline}=require('node:stream/promises');
const run=promisify(execFile),ZIP_HASH='49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a';
const {modelSpec,digestOf,downloadSpeechModel}=require('./speech-model.cjs');
function audioSources(questions){const urls=new Set;function add(value){try{const u=new URL(value.replace(/&amp;/g,'&'));if(u.protocol!=='https:'||u.username||u.password)return;if(!['yuketang.cn','xuetangx.com','myqcloud.com','qcloud.com','clouddn.com','qbox.me','aliyuncs.com'].some(host=>u.hostname===host||u.hostname.endsWith('.'+host)))return;urls.add(u.href);}catch{}}
 function scan(value,key='',depth=0){if(depth>8)return;if(typeof value==='string'){for(const m of value.matchAll(/<(?:audio|source)\b[^>]*\bsrc=["']([^"']+)["']/gi))add(m[1]);if(/audio|sound|media/i.test(key)&&/^https:\/\//.test(value))add(value);for(const m of value.matchAll(/https:\/\/[^\s"'<>]+\.(?:mp3|m4a|wav|ogg)(?:\?[^\s"'<>]*)?/gi))add(m[0]);}else if(Array.isArray(value))value.forEach(v=>scan(v,key,depth+1));else if(value&&typeof value==='object')for(const [k,v]of Object.entries(value))if(!/answer|result|user|token|cookie/i.test(k))scan(v,k,depth+1);}
 questions.forEach(q=>{scan(q.raw);scan(q.groupHtml);});return [...urls];
}
function audioCacheKey(url){const u=new URL(url);for(const key of [...u.searchParams.keys()])if(/^(?:token|sign|signature|expires?|auth_key|x-oss-(?:signature|expires|credential|date|security-token))$/i.test(key))u.searchParams.delete(key);u.searchParams.sort();return crypto.createHash('sha256').update(u.href).digest('hex');}
function createSpeech({directory,fetcher=fetch,ffmpeg,cache=null}={}){const root=path.resolve(directory),executionRoot=/[^\x00-\x7f]/.test(root)?path.join(process.env.LOCALAPPDATA||os.tmpdir(),'PojingSpeech'):path.join(root,'runtime');fs.mkdirSync(root,{recursive:true});fs.mkdirSync(executionRoot,{recursive:true});let preparing,preparationProgress;
 const preparationListeners=new Set();
 const portableModel=path.join(executionRoot,'ggml-small.en.bin');
 const runtimeFiles=['whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll'];
 const backends={avx2:'ggml-cpu-haswell.dll',portable:'ggml-cpu-x64.dll'};
 function isReady(){
  try{
   return fs.statSync(portableModel).size===modelSpec.bytes&&Object.entries(backends).every(([folder,backend])=>
    [...runtimeFiles,backend].every(name=>fs.statSync(path.join(executionRoot,folder,name)).size>0));
  }catch{return false;}
 }
 async function download(url,file,digest,onProgress,{signal}={}){
  signal?.throwIfAborted();
  if(fs.existsSync(file)&&(!digest||await digestOf(file)===digest))return;
  const timeout=AbortSignal.timeout(600000);
  const transferSignal=signal?AbortSignal.any([signal,timeout]):timeout;
  const response=await fetcher(url,{signal:transferSignal});
  if(!response.ok||!response.body)throw Error('听力组件下载失败');
  const partial=file+'.part',hash=digest?crypto.createHash('sha256'):null,total=Number(response.headers.get('content-length'))||null;
  let size=0,lastNotice=0;
  const progress=new Transform({transform(chunk,_encoding,next){
   size+=chunk.length;
   if(size>700*1024*1024)return next(Error('听力文件过大'));
   hash?.update(chunk);
   const current=Date.now();
   if(onProgress&&(current-lastNotice>=350||size===total)){
    lastNotice=current;
    try{onProgress(size,total);}catch(error){return next(error);}
   }
   next(null,chunk);
  }});
  try{
   // A Node readable lets pipeline cancel the web stream even while a read is pending.
   const input=signal?Readable.fromWeb(response.body):response.body;
   await pipeline(input,progress,fs.createWriteStream(partial),signal?{signal:transferSignal}:{});
   signal?.throwIfAborted();
   if(hash&&hash.digest('hex')!==digest)throw Error('听力组件校验失败');
   await fs.promises.rename(partial,file);
  }catch(error){
   await fs.promises.unlink(partial).catch(()=>{});
   throw error;
  }
 }
 function find(dir,name,depth=0){if(depth>4||!fs.existsSync(dir))return null;for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isFile()&&entry.name===name)return file;if(entry.isDirectory()){const result=find(file,name,depth+1);if(result)return result;}}return null;}
 function converterPath(){
  if(ffmpeg)return ffmpeg;
  try{
   const exe=execFileSync('where.exe',['ffmpeg.exe'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim().split(/\r?\n/).find(file=>fs.existsSync(file)&&fs.statSync(file).size>0);
   if(exe)return exe;
  }catch{}
  const packages=path.join(process.env.LOCALAPPDATA||root,'Microsoft','WinGet','Packages');
  if(fs.existsSync(packages))for(const entry of fs.readdirSync(packages).filter(name=>/ffmpeg/i.test(name))){
   const exe=find(path.join(packages,entry),'ffmpeg.exe');
   if(exe)return exe;
  }
 }
 async function initialize(notify){
  const zip=path.join(root,'whisper-v1.9.2.zip'),engine=path.join(root,'engine'),model=path.join(root,'ggml-small.en.bin');
  const runtime=()=>({cli:path.join(executionRoot,'avx2','whisper-cli.exe'),fallback:path.join(executionRoot,'portable','whisper-cli.exe'),model:portableModel,converter:converterPath()});
  if(isReady()&&await digestOf(portableModel)===modelSpec.digest)return runtime();
  notify('正在准备听力组件');
  await download('https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip',zip,ZIP_HASH,
   (done,total)=>notify('正在下载听力组件',{done,total}));
  fs.mkdirSync(engine,{recursive:true});
  notify('正在校验听力组件');
  const {stdout}=await run('tar.exe',['-tf',zip],{encoding:'utf8',windowsHide:true,timeout:60000});
  for(const entry of stdout.split(/\r?\n/).filter(Boolean)){
   if(!path.resolve(engine,entry).startsWith(engine+path.sep))throw Error('听力压缩包路径异常');
  }
  notify('正在解压听力组件');
  await run('tar.exe',['-xf',zip,'-C',engine],{windowsHide:true,timeout:120000});
  const cli=find(engine,'whisper-cli.exe');
  if(!cli)throw Error('未找到听力转写组件');
  const binaries=path.dirname(cli);
  for(const [folder,backend] of Object.entries(backends)){
   const target=path.join(executionRoot,folder);
   fs.mkdirSync(target,{recursive:true});
   for(const name of [...runtimeFiles,backend])await fs.promises.copyFile(path.join(binaries,name),path.join(target,name));
  }
  notify('正在下载听力模型');
  await downloadSpeechModel(model,fetcher,
   (done,total)=>notify('正在下载听力模型',{done,total}));
  notify('正在安装听力模型');
  const staged=portableModel+'.part';
  try{
   await fs.promises.unlink(staged).catch(()=>{});
   try{await fs.promises.link(model,staged);}catch{await fs.promises.copyFile(model,staged);}
   await fs.promises.rename(staged,portableModel);
  }finally{await fs.promises.unlink(staged).catch(()=>{});}
  if(!isReady())throw Error('听力模型部署不完整');
  return runtime();
 }
 async function prepare(notify=()=>{},{signal}={}){
  signal?.throwIfAborted();
  if(preparing&&!preparationProgress&&!isReady())preparing=null;
  preparationListeners.add(notify);
  let abortListener;
  try{
   if(!preparing){
    preparing=initialize((...detail)=>{
     preparationProgress=detail;
     for(const listener of preparationListeners){
      try{listener(...detail);}catch{preparationListeners.delete(listener);}
     }
    }).catch(error=>{preparing=null;throw error;}).finally(()=>{preparationProgress=null;});
   }else if(preparationProgress)notify(...preparationProgress);
   if(!signal)return await preparing;
   // The caller can stop waiting for the shared deployment without cancelling it.
   const aborted=new Promise((_,reject)=>{
    abortListener=addAbortListener(signal,()=>reject(signal.reason));
   });
   return await Promise.race([preparing,aborted]);
  }finally{
   abortListener?.[Symbol.dispose]();
   preparationListeners.delete(notify);
  }
 }
 async function transcribe(url,notify,{signal}={}){
  signal?.throwIfAborted();
  const report=(...detail)=>{
   signal?.throwIfAborted();
   notify?.(...detail);
   signal?.throwIfAborted();
  };
  const key=(cache?.scope?.()||'')+':'+audioCacheKey(url),cached=cache?.get?.(key);
  if(typeof cached==='string'&&cached.length>=15){report('已读取本机听力转写');return cached;}
  const {cli,fallback,model,converter}=await prepare(report,{signal});
  signal?.throwIfAborted();
  const workRoot=path.join(executionRoot,'work'),extension=path.extname(new URL(url).pathname).toLowerCase();
  fs.mkdirSync(workRoot,{recursive:true});
  const work=fs.mkdtempSync(path.join(workRoot,'audio-'));
  const input=path.join(work,'input'+extension),wav=path.join(work,'audio.wav'),output=path.join(work,'transcript');
  try{
   report('正在下载听力音频');
   await download(url,input,null,(done,total)=>report('正在下载听力音频',{done,total}),{signal});
   report('转换听力音频');
   let source=input;
   if(converter){
    await run(converter,['-nostdin','-y','-i',input,'-ar','16000','-ac','1','-c:a','pcm_s16le',wav],
     {windowsHide:true,timeout:180000,maxBuffer:1024*1024,signal});
    source=wav;
   }else if(!['.mp3','.wav','.flac','.ogg'].includes(extension))throw Error('此听力格式需要音频转换组件 ffmpeg');
   report('转写听力音频');
   const args=['-m',model,'-f',source,'-l','en','-otxt','-of',output,'-nt','-np','-t',String(Math.max(1,Math.min(8,os.cpus().length-1)))];
   const options={windowsHide:true,timeout:20*60*1000,maxBuffer:2*1024*1024,signal};
   try{await run(cli,args,options);}
   catch(error){
    signal?.throwIfAborted();
    if(error.killed)throw Error('听力音频转写超时');
    await run(fallback,args,options);
   }
   signal?.throwIfAborted();
   const text=(await fs.promises.readFile(output+'.txt',{encoding:'utf8',signal})).trim();
   if(text.length<15)throw Error('听力转写未得到有效内容');
   signal?.throwIfAborted();
   await cache?.set?.(key,text);
   signal?.throwIfAborted();
   return text;
  }catch(error){
   signal?.throwIfAborted();
   if(error.message?.includes('听力'))throw error;
   throw Error('听力音频转写失败');
  }finally{
   const target=path.resolve(work);
   if(target.startsWith(path.resolve(workRoot)+path.sep)){
    await fs.promises.rm(target,{recursive:true,force:true,maxRetries:3,retryDelay:50})
     .catch(error=>{if(!signal?.aborted)throw error;});
   }
  }
 }
 return {prepare,transcribe,isReady};
}
module.exports={audioSources,createSpeech};
