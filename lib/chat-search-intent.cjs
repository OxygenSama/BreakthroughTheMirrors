// Read the current request. Prior turns and attachment instructions are context.
function readChatRequest(messages,latestRequest){
 const content=messages.findLast(message=>message.role==='user')?.content;
 const fallback=typeof content==='string'?content:content?.find(part=>part.type==='text')?.text;
 const text=(typeof latestRequest==='string'?latestRequest:fallback||'').trim();
 const withoutInstruction=!text||text==='请查看附件';
 const attachments=Array.isArray(content)?content.filter(part=>part.type!=='text'):[];
 return {text:withoutInstruction?'':text,imageOnly:withoutInstruction&&attachments.length===1&&attachments[0].type==='image_url'};
}

function needsChatSearch({text,imageOnly}){
 if(!text)return imageOnly;
 if(/(?:不要|不用|别|无需|不必|禁止|不允许)\s*(?:再|去|使用)?\s*(?:联网|上网|网络搜索|搜索|搜答案|查答案)|\b(?:do not|don['’]t|never|without|no)\s+(?:use\s+)?(?:the\s+)?(?:web|internet|brows(?:e|ing)|search(?:ing)?|look(?:ing)? up)\b/iu.test(text))return false;
 const explicitLookup=/(?:^|[，。；;\n]|\b(?:and|then)\b|并且?|然后)\s*(?:请\s*|帮我\s*|please\s+)*(?:(?:联网|上网)(?:搜|查|核实|核对|确认|验证)|(?:搜索|查找|搜一下|找一下|给出|找出|告诉我|核对)[^，。；;\n]{0,24}(?:答案|原文|出处|来源)|(?:做|解答|回答)[^，。；;\n]{0,16}(?:这道题|[第前后]?\s*\d+\s*(?:页|题)|填空题|这些题)|(?:search(?: the web| online)? for|check online|browse the web|look up|find the (?:answers?|transcript))\b)/iu;
 if(explicitLookup.test(text))return true;
 const composition=/(?:写|编|生成|创作|弄|做|来|设计|构思)(?:.{0,35})(?:对话|剧本|角色扮演|故事|短文|作文|演讲稿|文案)|\b(?:write|draft|create|make|compose)\b.{0,60}\b(?:dialogue|dialog|conversation|role[- ]?play|story|script)\b/iu;
 const transform=/^(?:请|帮我|请帮我|直接|只需|只要|把|将|给我|\s)*(?:翻译|译成|译为|润色|改写|总结|概括|校对|转成)|(?:翻译|润色|改写|总结|概括|整理|分析|解读|讲解)(?:.{0,30})(?:这|上面|附件|图片|课件|菜单|内容)|(?:这|上面|附件|图片|课件|菜单)(?:.{0,24})(?:翻译|润色|改写|总结|概括|分析|解读|讲解)|\b(?:translate|rewrite|summari[sz]e|proofread)\b/iu;
 return !composition.test(text)&&!transform.test(text);
}

module.exports={readChatRequest,needsChatSearch};
