const {Platform}=require('./platform.cjs');
// Validate a browser-held replacement in isolation before changing the account
// used by the application. It must belong to the last verified account.
async function recoverFromOfficial({platform,owner,epoch,getCookie,isCurrent=()=>true}){
 if(!owner||!getCookie)return false;
 try{
  const cookie=await getCookie(platform.origin);
  if(typeof cookie!=='string'||!cookie||cookie===platform.cookie())return false;
  const candidate=new Platform({origin:platform.origin,fetcher:platform.fetcher,requestGate:platform.requestGate});
  const profile=await candidate.importCookie(cookie);
  if(profile.id!==owner||platform.epoch!==epoch||!isCurrent())return false;
  platform.epoch++;platform.cookies=new Map(candidate.cookies);platform.profile={...profile};
  platform.sessionRevision=(platform.sessionRevision||0)+1;
  platform.sessionExpiresAt=candidate.sessionExpiresAt??null;
  platform.emit('session');platform.emit('state');return true;
 }catch{return false;}
}
module.exports={recoverFromOfficial};
