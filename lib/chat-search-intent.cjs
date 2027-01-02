// Read the current request. Prior turns and attachment instructions are context.
function readChatRequest(messages, latestRequest) {
  const content = messages.findLast(message => message.role === "user")?.content
  const fallback
    = typeof content === "string"
      ? content
      : content?.find(part => part.type === "text")?.text
  const text = (typeof latestRequest === "string"
    ? latestRequest
    : fallback || "").trim()
  const withoutInstruction = !text || text === "请查看附件"
  const attachments = Array.isArray(content)
    ? content.filter(part => part.type !== "text")
    : []
  return {
    text: withoutInstruction ? "" : text,
    imageOnly:
      withoutInstruction && attachments.length === 1 && attachments[0].type === "image_url",
  }
}

function needsChatSearch({ text, imageOnly }) {
  if (!text)
    return imageOnly
  // A line break can start a new lookup instruction or just wrap a sentence.
  const prose = text.replace(/\s+/gu, " ")
  if (
    /(?:不要|不用|别|无需|不必|禁止|不允许)\s*(?:(?:再|去|使用)\s*)?(?:联网|上网|网络搜索|搜索|搜答案|查答案)|\b(?:do not|don['’]t|never|without|no)\s+(?:use\s+)?(?:the\s+)?(?:web|internet|brows(?:e|ing)|search(?:ing)?|look(?:ing)? up)\b/iu.test(
      prose,
    )
  ) {
    return false
  }
  const materialsOnly
    = /(?:只|仅)(?:能|可|允许)?(?:用|使用|参考|依据|根据|基于|从|结合|阅读)\s*(?:(?:这段|这份|给出的?|给定的?|提供的?|已有的?|下列|下方|以下|上面|上述|所附|随附)\s*)?(?:材料|资料|文本|题干|附件|图片|文章|原文|课件|上下文|段落|内容|表格)|\b(?:only (?:use|refer to)|(?:use|based on) only) (?:the )?(?:provided|following|attached|supplied|given|above)\b/iu
  if (materialsOnly.test(prose))
    return false
  const explicitLookup
    = /(?:^|[，。；;\n]|\b(?:and|then)\b|并且?|然后)\s*(?:请\s*|帮我\s*|please\s+)*(?:(?:联网|上网)(?:搜|查|核实|核对|确认|验证)|(?:搜索|查找|搜一下|找一下|给出|找出|告诉我|核对)[^，。；;\n]{0,24}(?:答案|原文|出处|来源)|(?:做|解答|回答)[^，。；;\n]{0,16}(?:这道题|[第前后]?\s*\d+\s*(?:页|题)|填空题|这些题)|(?:search(?: the web| online)? for|check online|browse the web|look up|find the (?:answers?|transcript))\b)/iu
  if (
    explicitLookup.test(text)
    || /(?:查找|查证|核对|搜索|追溯)(?:其|原文的?)?(?:出处|来源)/u.test(text)
  ) {
    return true
  }
  const provided
    = /(?:根据|依据|阅读|结合|基于)(?:以下|下列|下方|上面|上述|所附|这段|这份|给定|提供的?)?\s*(?:材料|资料|文本|题干|附件|图片|文章|课件|段落|表格|内容)|\b(?:based on|using|read) the (?:provided|following|attached|supplied|given|above) (?:text|passage|document|material|table)\b/iu
  const conversion
    = /(?:把|将|请对|请为|(?:只|仅)(?:根据|用|参考))[^。\n]{0,70}(?:翻译|译为|译成|改写|润色|转换?为|转换?成|整理成|提取)|\b(?:convert|reformat|transcribe|paraphrase)\b/iu
  if (provided.test(prose) || conversion.test(prose))
    return false
  const composition
    = /(?:[写编弄做来]|生成|创作|设计|构思).{0,35}(?:对话|剧本|角色扮演|故事|短文|作文|演讲稿|文案)|\b(?:write|draft|create|make|compose)\b.{1,60}\b(?:dialogue|dialog|conversation|role[- ]?play|story|script)\b/iu
  const transform
    = /^(?:[请把将\s]|帮我|请帮我|直接|只需|只要|给我)*(?:翻译|译成|译为|润色|改写|总结|概括|校对|转成)|(?:翻译|润色|改写|总结|概括|整理|分析|解读|讲解).{0,30}(?:这|上面|附件|图片|课件|菜单|内容)|(?:这|上面|附件|图片|课件|菜单).{0,24}(?:翻译|润色|改写|总结|概括|分析|解读|讲解)|\b(?:translate|rewrite|summari[sz]e|proofread)\b/iu
  return !composition.test(prose) && !transform.test(prose)
}

module.exports = { readChatRequest, needsChatSearch }
