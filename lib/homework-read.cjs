async function readHomeworkStep(operation,timeoutMs,timeoutMessage){
 let timer;
 try{
  const deadline=new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error(timeoutMessage)),timeoutMs);
   timer.unref();
  });
  return await Promise.race([operation,deadline]);
 }finally{clearTimeout(timer);}
}

module.exports={readHomeworkStep};
