/** `navigator.locks` as far as `ifAvailable` goes: the callback gets null when another holds the name. */
export function webLocks() {
  const held = new Set()
  return {
    held,
    async request(name, { ifAvailable }, callback) {
      if (!ifAvailable) throw new Error('this stand-in does not wait')
      if (held.has(name)) return callback(null)
      held.add(name)
      try {
        return await callback({ name })
      } finally {
        held.delete(name)
      }
    },
  }
}
