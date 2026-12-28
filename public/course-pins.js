;(function (root) {
  function createCoursePins({
    getOwner,
    getCourses,
    setCourses,
    save,
    onChange = () => {},
    onResult = () => {},
    onError = () => {},
  }) {
    const pending = new Map()
    const settled = new Map()
    let queue = Promise.resolve()
    let version = 0
    function merge(courses, { revision } = {}) {
      if (revision !== undefined && revision !== version)
        return getCourses()
      const owner = getOwner()
      const order = new Map(getCourses().map((c, i) => [c.id, i]))
      return courses
        .map((course) => {
          const hold = settled.get(course.id)
          if (
            hold
            && (hold.owner !== owner || hold.until < Date.now() || course.pinned === hold.desired)
          ) {
            settled.delete(course.id)
          }
          const operation = pending.get(course.id) || settled.get(course.id)
          return operation?.owner === owner
            ? { ...course, pinned: operation.desired }
            : course
        })
        .sort(
          pending.size
            ? (a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity)
            : (a, b) => Number(b.pinned) - Number(a.pinned),
        )
    }
    const current = operation =>
      getOwner() === operation.owner && pending.get(operation.id) === operation
    function paint() {
      setCourses(merge(getCourses()))
      onChange()
    }
    async function process(operation) {
      if (!current(operation))
        return
      let result = {
        verified: true,
        pinned: operation.confirmed,
        courses: getCourses(),
      }
      try {
        while (current(operation) && operation.confirmed !== operation.desired) {
          const target = operation.desired
          result = await save(operation.id, target)
          if (!current(operation))
            return
          if (!result.verified && !result.accepted)
            throw new Error("官方尚未确认置顶状态，请重试")
          if (!result.verified && result.accepted) {
            settled.set(operation.id, {
              owner: operation.owner,
              desired: target,
              until: Date.now() + 30000,
            })
          }
          else {
            settled.delete(operation.id)
          }
          operation.confirmed = target
          setCourses(merge(result.courses))
          onChange()
        }
        if (!current(operation))
          return
        pending.delete(operation.id)
        version++
        setCourses(merge(result.courses))
        onChange()
        onResult({ ...result, pinned: operation.confirmed })
      }
      catch (error) {
        if (!current(operation))
          return
        pending.delete(operation.id)
        settled.delete(operation.id)
        version++
        setCourses(
          merge(
            getCourses().map(c =>
              c.id === operation.id
                ? { ...c, pinned: operation.confirmed }
                : c,
            ),
          ),
        )
        onChange()
        onError(error)
      }
    }
    function toggle(id) {
      const owner = getOwner()
      const course = getCourses().find(c => c.id === id)
      if (!owner || !course)
        return queue
      let operation = pending.get(id)
      version++
      if (operation?.owner === owner) {
        operation.desired = !operation.desired
        paint()
        return queue
      }
      settled.delete(id)
      operation = {
        id,
        owner,
        confirmed: !!course.pinned,
        desired: !course.pinned,
      }
      pending.set(id, operation)
      paint()
      queue = queue.then(
        () => process(operation),
        () => process(operation),
      )
      return queue
    }
    return {
      toggle,
      merge,
      revision: () => version,
      isPending: id => pending.get(id)?.owner === getOwner(),
      reset() {
        pending.clear()
        settled.clear()
        version++
      },
    }
  }
  const api = { createCoursePins }
  if (typeof module === "object" && module.exports)
    module.exports = api
  else root.pojingCoursePins = api
})(globalThis)
