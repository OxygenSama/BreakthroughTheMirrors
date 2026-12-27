const {audioSources}=require('./speech.cjs');
function isListening(item,questions=[]){
 return item.listening===true||/听力|\blistening\b|\blisten\b/i.test([item.title,item.description].filter(Boolean).join(' '))||audioSources(questions).length>0;
}
function isListeningCover({title,description,notice,body}){
 const text=[description,notice,body].filter(value=>typeof value==='string').join(' ');
 return isListening({title,description:text},[{groupHtml:text}]);
}
function classify(item){return {...item,listening:isListening(item)};}
module.exports={isListening,isListeningCover,classify};
