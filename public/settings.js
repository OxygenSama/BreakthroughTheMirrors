;(function (root) {
  const defaults = {
    checkin: "off",
    delayedCheckin: false,
    overtime: false,
    automation: true,
    appearance: "system",
    themeColor: "blue",
    glass: false,
    homeworkSort: "latest",
    followTeacher: true,
    fullscreenGuideSeen: false,
    courseAIPolicies: {},
    homeworkCoursePolicies: {},
  }
  function mergeSettings(...sources) {
    const saved = sources
      .filter(value => value && typeof value === "object" && !Array.isArray(value))
      .reduce(
        (result, value) => ({
          ...result,
          ...value,
        }),
        {},
      )
    const result = {
      ...defaults,
      ...saved,
    }
    delete result.sessionRenewMode
    delete result.rollcall
    delete result.homeworkNotifications
    delete result.nameStyle
    delete result.glassStrength
    for (const [key, value] of Object.entries(defaults)) {
      if (typeof value === "boolean" && typeof result[key] !== "boolean")
        result[key] = value
    }
    const choices = {
      checkin: ["off", "immediate"],
      homeworkSort: ["latest", "deadline"],
      appearance: ["system", "light", "dark"],
      themeColor: ["pink", "lavender", "blue", "peach"],
    }
    for (const [key, values] of Object.entries(choices)) {
      if (!values.includes(result[key]))
        result[key] = defaults[key]
    }
    const policy
      = typeof module === "object" && module.exports
        ? require("./ai-policy.js")
        : root.pojingAIPolicy
    result.courseAIPolicies = policy.normalizePolicies(result.courseAIPolicies)
    result.homeworkCoursePolicies = policy.normalizePolicies(
      saved.homeworkCoursePolicies === undefined
        ? Object.fromEntries(
            Object.entries(result.courseAIPolicies).map(([owner, courses]) => [
              owner,
              Object.fromEntries(
                Object.entries(courses).map(([id, p]) => [
                  id,
                  {
                    ...p,
                    manualStart: "on",
                    autoStart: "off",
                    submit: "off",
                  },
                ]),
              ),
            ]),
          )
        : saved.homeworkCoursePolicies,
    )
    return result
  }
  const api = { defaults, mergeSettings }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingSettings = api
})(globalThis)
