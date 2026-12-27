function createChatClipboard({clipboard,ClipboardItem,nativeImage}){
 return {
  async copyText(text){if(typeof text!=='string'||text.length>500000)throw Error('文字内容过长');try{await clipboard.writeText(text);}catch{throw Error('文字复制失败，请稍后重试');}return {copied:true};},
  async copyImage(data){const {bytes}=require('../lib/chat-attachments.cjs').imageData(data),image=nativeImage.createFromBuffer(bytes);if(image.isEmpty())throw Error('图片无法解码');try{if(typeof ClipboardItem==='function'&&typeof clipboard.write==='function'){const png=image.toPNG();await clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(png)],{type:'image/png'})})]);}else if(typeof clipboard.writeImage==='function')await clipboard.writeImage(image);else throw Error('当前运行环境不支持图片复制');}catch{throw Error('图片复制失败，请稍后重试');}return {copied:true};}
 };
}
module.exports={createChatClipboard};
