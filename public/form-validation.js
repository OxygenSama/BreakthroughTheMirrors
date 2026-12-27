(function(root){
 function validateConnection(values={}){const errors={};if(!String(values.url||'').trim())errors.url='填写接口地址';else{try{const url=new URL(String(values.url).trim());if(!['https:','http:'].includes(url.protocol)||url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)errors.url='请输入 HTTPS 地址';}catch{errors.url='请输入有效地址，例如 https://example.com/v1';}}
  const models=Array.isArray(values.models)?values.models:[String(values.model||'').trim()];
  if(!models.length||models.some(model=>!model))errors.model='请输入模型 ID';
  else if(models.length>24||models.some(model=>model.length>150||/\s|[,，;；]/.test(model)))errors.model='每个标签填写一个模型 ID，最多 24 个';
  if(/[\r\n]/.test(String(values.key||'')))errors.key='API Key 不能包含换行';return errors;
 }
 const api={validateConnection};if(typeof module==='object'&&module.exports)module.exports=api;else root.pojingForms=api;
})(globalThis);
