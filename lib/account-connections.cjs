const {Connections}=require('./connections.cjs');

// Only the verified Rain Classroom account can activate its encrypted connection set.
class AccountConnections {
 constructor(saved=null,legacyOwnerId=null){
  this.accounts=new Map;this.owner=null;this.ai=new Connections();
  if(saved?.version===1&&Array.isArray(saved.accounts)){
   for(const item of saved.accounts)if(item.accountId)this.accounts.set(String(item.accountId),item.config);
   this.legacy=saved.legacy||null;
  }else this.legacy=saved?{ownerId:legacyOwnerId?String(legacyOwnerId):null,config:saved}:null;
 }
 activate(profile){
  const owner=profile?.id?String(profile.id):null;if(owner===this.owner)return false;
  this.owner=owner;
  if(owner&&this.legacy?.ownerId===owner){if(!this.accounts.has(owner))this.accounts.set(owner,this.legacy.config);this.legacy=null;}
  this.ai=new Connections(owner?this.accounts.get(owner):null);return true;
 }
 current(){if(!this.owner)throw Error('请先登录雨课堂账号');return this.ai;}
 save(){this.accounts.set(this.owner,this.current().export());return this.export();}
 status(){return this.ai.status();}
 export(){return {version:1,accounts:[...this.accounts].map(([accountId,config])=>({accountId,config})),...(this.legacy?{legacy:this.legacy}:{})};}
}
module.exports={AccountConnections};
