;(function (root) {
  const modes = new Set(["inherit", "on", "off"])
  const id = value => /^\d{1,30}$/.test(String(value || ""))
  const submitDelays = new Map([
    ["1min", 60000],
    ["2min", 120000],
    ["5min", 300000],
  ])
  const delays = new Set(["2", "10", "20"])
  const modelId = value =>
    typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  const accountId = value => /^(?:[a-z0-9-]+\.yuketang\.cn:)?\d{1,30}$/.test(String(value || ""))
  function normalizePolicies(value) {
    const result = {}
    if (!value || typeof value !== "object" || Array.isArray(value))
      return result
    for (const [owner, courses] of Object.entries(value)) {
      if (!accountId(owner) || !courses || typeof courses !== "object" || Array.isArray(courses))
        continue
      const own = {}
      for (const [course, policy] of Object.entries(courses)) {
        if (!id(course) || !policy || typeof policy !== "object" || Array.isArray(policy))
          continue
        const generate
          = modes.has(policy.generate) || modelId(policy.generate)
            ? policy.generate
            : "inherit"
        const submit
          = modes.has(policy.submit)
            || policy.submit === "immediate"
            || submitDelays.has(policy.submit)
            ? policy.submit
            : "inherit"
        const rate
          = Number.isInteger(policy.targetRate)
            && policy.targetRate >= 0
            && policy.targetRate <= 100
            && policy.targetRate % 5 === 0
            ? policy.targetRate
            : null
        const target
          = Number.isInteger(policy.targetCorrect) && policy.targetCorrect >= 0
            ? policy.targetCorrect
            : null
        if (
          rate !== null
          || target !== null
          || generate !== "inherit"
          || submit !== "inherit"
          || ((modes.has(policy.autoStart) || delays.has(policy.autoStart))
            && policy.autoStart !== "inherit")
          || (modes.has(policy.manualStart) && policy.manualStart !== "inherit")
        ) {
          own[course] = {
            generate,
            submit,
            ...(rate !== null
              ? { targetRate: rate }
              : {}),
            ...(target !== null
              ? { targetCorrect: target }
              : {}),
            ...((modes.has(policy.autoStart) || delays.has(policy.autoStart))
              && policy.autoStart !== "inherit"
              ? { autoStart: policy.autoStart }
              : {}),
            ...(modes.has(policy.manualStart) && policy.manualStart !== "inherit"
              ? { manualStart: policy.manualStart }
              : {}),
          }
        }
      }
      if (Object.keys(own).length)
        result[owner] = own
    }
    return result
  }
  function resolvePolicy(settings = {}, owner, course) {
    const policies = normalizePolicies(settings.courseAIPolicies)
    const own = policies[String(owner)] || {}
    const policy = own[String(course)] || {}
    const identified = id(course)
    const unknown = !identified && Object.keys(own).length > 0
    const generateMode = policy.generate || "inherit"
    const submitMode = policy.submit || "inherit"
    return {
      generateMode,
      submitMode,
      identified,
      unknown,
      autoStart: policy.autoStart === "on" || delays.has(policy.autoStart),
      startMode: policy.autoStart || "off",
      startDelayMs: delays.has(policy.autoStart)
        ? Number(policy.autoStart) * 60000
        : 0,
      modelId: modelId(generateMode)
        ? generateMode
        : null,
      targetRate: policy.targetRate ?? 100,
      targetCorrect: Number.isInteger(policy.targetCorrect)
        ? policy.targetCorrect
        : null,
      manualStart: policy.manualStart !== "off",
      generate: identified && (generateMode === "on" || modelId(generateMode)),
      submit:
        identified && (["on", "immediate"].includes(submitMode) || submitDelays.has(submitMode)),
      submitDelayMs: submitDelays.get(submitMode) || 0,
    }
  }
  function updatePolicy(value, owner, course, field, mode) {
    if (
      !accountId(owner)
      || !id(course)
      || ![
        "generate",
        "submit",
        "manualStart",
        "autoStart",
        "targetCorrect",
        "targetRate",
      ].includes(
        field,
      )
    ) {
      throw new Error("课程策略格式无效")
    }
    if (
      !["targetCorrect", "targetRate"].includes(field)
      && !modes.has(mode)
      && !(field === "submit" && (mode === "immediate" || submitDelays.has(mode)))
      && !(field === "autoStart" && delays.has(mode))
      && !(field === "generate" && modelId(mode))
    ) {
      throw new Error("课程策略格式无效")
    }
    const result = normalizePolicies(value)
    const own = result[String(owner)] || {}
    const next = {
      generate: "inherit",
      submit: "inherit",
      ...own[String(course)],
    }
    if (field === "targetRate" && mode === "inherit") {
      delete next.targetRate
    }
    else if (field === "targetRate") {
      const n = mode === "" || mode === null
        ? 100
        : Number(mode)
      if (!Number.isInteger(n) || n < 0 || n > 100 || n % 5 !== 0)
        throw new Error("预计正确率须在 0 至 100 之间，步进为 5%")
      next.targetRate = n
      delete next.targetCorrect
    }
    else if (field === "targetCorrect") {
      if (mode === "" || mode === null || mode === "inherit" || mode === "off") {
        delete next.targetCorrect
      }
      else {
        const n = Number(mode)
        if (!Number.isInteger(n) || n < 0 || n > 10000)
          throw new Error("预计题数须为非负整数")
        next.targetCorrect = n
      }
    }
    else {
      next[field] = mode
    }
    own[String(course)] = next
    result[String(owner)] = own
    return normalizePolicies(result)
  }
  function resolveHomeworkPolicy(settings, owner, course) {
    const policy = resolvePolicy(settings, owner, course)
    if (policy.submit && !["on", "immediate", "2min"].includes(policy.submitMode)) {
      policy.submit = false
      policy.submitDelayMs = 0
      policy.submitMode = "off"
      policy.invalidSubmitMode = true
    }
    if (!policy.autoStart) {
      return {
        ...policy,
        generate: false,
        submit: false,
        modelId: null,
        targetRate: 100,
        targetCorrect: null,
      }
    }
    // Legacy start-only rows cannot be converted into authorization to use an AI.
    if (policy.generateMode === "off") {
      return {
        ...policy,
        autoStart: false,
        startMode: "off",
        submit: false,
        targetRate: 100,
      }
    }
    return policy
  }
  const api = {
    normalizePolicies,
    resolvePolicy,
    resolveHomeworkPolicy,
    updatePolicy,
  }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingAIPolicy = api
})(globalThis)
