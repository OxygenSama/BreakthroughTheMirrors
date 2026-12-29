"use strict"

const navigation = new Set([
  "hello",
  "slidenav",
  "slide",
  "slideshow",
  "presentationupdated",
  "slideupdated",
  "showpresentation",
  "presentationstart",
])
const problemEvents = new Set([
  "unlockproblem",
  "problemon",
  "problem",
  "problemfinished",
  "closeproblem",
  "problemoff",
  "extendtime",
])

function presentationId(event, payload = event) {
  const value
    = payload.pres
      ?? payload.presentationId
      ?? payload.presentationid
      ?? event.presentationId
      ?? event.presentationid
      ?? event.pres
      ?? event.presentation
  const id = typeof value === "object"
    ? (value?.id ?? value?.pres)
    : value
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : ""
}

function position(event, previous = {}) {
  const slide = event.slide ?? event
  const deck = presentationId(event, slide) || previous.deck
  const page = Number(
    slide.si ?? slide.page ?? slide.slideindex ?? slide.slideIndex ?? slide.index ?? event.si,
  )
  if (Number.isSafeInteger(page) && page > 0)
    return { deck, index: page - 1 }
  const id = slide.sid ?? slide.slideId
  if (id != null && id !== "") {
    return {
      deck,
      slideId: String(id),
    }
  }
  // A deck-only event may inherit a page only from that same deck.
  return deck === previous.deck
    ? previous
    : { deck }
}

// The current slide in a live frame takes precedence over its timeline. Keep
// the deck of each old question without replaying page changes or broadcasts.
function classroomFrame(event) {
  if (event.isFetch || !navigation.has(event.op))
    return
  const questions = []
  let previous = {}
  if ((event.op === "hello" || event.op === "showpresentation") && Array.isArray(event.timeline)) {
    // Compact timelines omit the deck until the first explicit deck change.
    const current = presentationId(event, event.slide ?? event)
    if (current)
      previous.deck = current
    for (const item of event.timeline) {
      const op = item?.op ?? item?.type
      if (navigation.has(op)) {
        previous = position(item, previous)
      }
      else if (problemEvents.has(op)) {
        const deck = presentationId(item, item.problem ?? item) || previous.deck
        questions.push({
          ...item,
          op,
          isFetch: true,
          presentationId: deck || undefined,
        })
      }
    }
  }
  return {
    ...position(event, previous),
    questions,
  }
}

module.exports = { classroomFrame, presentationId }
