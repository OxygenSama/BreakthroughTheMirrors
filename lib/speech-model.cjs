const fs=require('node:fs'),crypto=require('node:crypto');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {setTimeout:delay}=require('node:timers/promises');

// Public LFS pointer: https://huggingface.co/ggerganov/whisper.cpp/raw/main/ggml-small.en.bin
const modelSpec={
 url:'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin',
 digest:'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d',
 bytes:487614201
};
async function digestOf(file){
 const hash=crypto.createHash('sha256');
 for await(const chunk of fs.createReadStream(file))hash.update(chunk);
 return hash.digest('hex');
}
async function downloadSpeechModel(file,fetcher,notify,{spec=modelSpec,chunkBytes=8*1024*1024,retryMs=1000}={}){
 const partial=file+'.part';
 const valid=async path=>(await fs.promises.stat(path).catch(()=>null))?.size===spec.bytes&&await digestOf(path)===spec.digest;
 if(await valid(file))return;
 const size=async()=>(await fs.promises.stat(partial).catch(()=>null))?.size||0;
 if(await size()>spec.bytes)await fs.promises.unlink(partial);
 let lastNotice=0,failures=0;
 while(true){
  const from=await size();
  if(from>=spec.bytes)break;
  const to=Math.min(spec.bytes-1,from+chunkBytes-1);
  const controller=new AbortController();
  const idle=setTimeout(()=>controller.abort(),90000);idle.unref?.();
  try{
   const response=await fetcher(spec.url,{headers:{Range:'bytes='+from+'-'+to},signal:controller.signal});
   if(!response.ok||!response.body){
    await response.body?.cancel();
    throw Object.assign(Error('听力模型下载失败，请重试'),{retry:response.status>=500});
   }
   const ranged=response.status===206;
   if(ranged&&response.headers.get('content-range')!=='bytes '+from+'-'+to+'/'+spec.bytes){
    await response.body.cancel();
    throw Error('听力模型续传位置异常，请重试');
   }
   // If the host ignores Range it sends the entire file. Never append that body.
   let done=ranged?from:0;
   const end=ranged?to+1:spec.bytes;
   const meter=new Transform({transform(chunk,_encoding,next){
    idle.refresh();done+=chunk.length;
    if(done>end)return next(Error('听力模型下载大小异常'));
    const now=Date.now();
    if(now-lastNotice>=350||done===end){
     lastNotice=now;
     try{notify(done,spec.bytes);}catch(error){return next(error);}
    }
    next(null,chunk);
   }});
   await pipeline(response.body,meter,fs.createWriteStream(partial,{flags:ranged&&from?'a':'w'}),{signal:controller.signal});
   if(done!==end)throw Object.assign(Error('听力模型下载中断，请重试'),{retry:true});
   failures=0;
  }catch(error){
   const transient=controller.signal.aborted||error.retry||error.name==='AbortError'||error instanceof TypeError||['ECONNRESET','ETIMEDOUT','EPIPE'].includes(error.code);
   if(!transient)throw error;
   // A slow connection can time out repeatedly while still making progress.
   // Bound consecutive stalls, keeping every completed byte between attempts.
   if(await size()>from)failures=0;
   if(++failures>3)throw error;
   await delay(retryMs*failures);
  }finally{clearTimeout(idle);}
 }
 if(!await valid(partial)){
  await fs.promises.unlink(partial).catch(()=>{});
  throw Error('听力模型校验失败，请重新部署');
 }
 await fs.promises.rename(partial,file);
}
module.exports={modelSpec,digestOf,downloadSpeechModel};
