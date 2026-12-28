const { audioSources } = require("./recordings.cjs")

function listeningLabel(text) {
  const label = String(text || "")
    .replace(/<[^>]*>|https?:\/\/\S+/gi, " ")
    .replace(
      /(?:没有|无需|无|不(?:[含考用]|包括|涉及))\s*(?:英语)?听力|\b(?:without|no)\s+(?:a\s+)?listening\b/gi,
      " ",
    )
  return /听力|听(?:录音|对话|音频)|\blistening\b|^\s*listen\b|\blisten\s+(?:and|to|carefully)\b/i.test(
    label,
  )
}
function isListening(item, questions = []) {
  return (
    item.listening === true
    || listeningLabel(item.title)
    || listeningLabel(item.description)
    || audioSources(questions).length > 0
  )
}
function isListeningCover({ title, description, notice, body }) {
  const text = [description, notice, body].filter(value => typeof value === "string").join(" ")
  return isListening({ title, description: text }, [
    { groupHtml: text },
  ])
}
function classify(item) {
  return {
    ...item,
    listening: isListening(item),
  }
}
module.exports = { isListening, isListeningCover, classify }
