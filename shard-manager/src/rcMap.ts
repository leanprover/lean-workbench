/** A lease on a resource in the {@link RcMap}.
 * When the last lease for a given resource is disposed,
 * the resource is removed from the map and disposed. */
export interface RcMapLease<T> extends AsyncDisposable {
  readonly value: T
}

/** A keyed pool of reference-counted {@link AsyncDisposable} resources. */
export class RcMap<K, V extends AsyncDisposable> implements AsyncDisposable {
  /** Entries whose reference count is not `0`. */
  private activeEntries = new Map<K, { value: Promise<V>; count: number }>()
  /** An entry's removal from `activeEntries` triggers a call to `value[Symbol.asyncDispose]()`.
   * The resulting promise is placed in `disposingEntries`.
   * A new value for the same key cannot be added until disposal is complete.
   * Invariant: must be disjoint from `activeEntries`.
   * Invariant: promises in this map do not throw. */
  private disposingEntries = new Map<K, Promise<void>>()
  private closing: null | { resolve: () => void; promise: Promise<void> } = null

  /** Acquire a lease on the resource at {@link key},
   * creating it with {@link make} if none exists. */
  async acquire(key: K, make: () => Promise<V>): Promise<RcMapLease<V>> {
    // Ensure the key is not in disposingEntries before proceeding
    for (;;) {
      if (this.closing) throw new ReferenceError('RcMap.acquire() called on a map that is being disposed')
      const disposal = this.disposingEntries.get(key)
      if (!disposal) break
      await disposal
    }
    // At this point, neither the map nor the key is in a disposing state

    let resource = this.activeEntries.get(key)
    if (!resource) {
      resource = { value: make(), count: 0 }
      this.activeEntries.set(key, resource)
    }
    resource.count++
    const value = await resource.value.catch((err: unknown) => {
      if (--resource.count === 0 && this.activeEntries.get(key) === resource) {
        this.activeEntries.delete(key)
        this.checkForClosing()
      }
      throw err
    })

    let released = false
    return {
      value,
      [Symbol.asyncDispose]: async () => {
        if (released) return
        released = true
        if (--resource.count === 0 && this.activeEntries.get(key) === resource) {
          return this.dispose(key, resource.value)
        }
      },
    }
  }

  /** Moves a key from `activeEntries` to `disposingEntries`. */
  private dispose(key: K, value: Promise<V>) {
    this.activeEntries.delete(key)
    const disposal = value
      .catch(() => null /* ignore if the value itself errors */)
      .then(v => v?.[Symbol.asyncDispose]())
      .catch((err: unknown) => console.error('RcMap: error disposing value for key', key, err))
      .finally(() => this.disposingEntries.delete(key))
    this.disposingEntries.set(key, disposal)
    this.checkForClosing()
    return disposal
  }

  /** Whenever activeEntries might become empty, check to see if we're in the closing condition.
   * If only disposal remains, then wait for disposals to finish and trigger `this.closing.promise`. */
  private checkForClosing() {
    if (this.closing && this.activeEntries.size === 0) {
      const closingTrigger = this.closing.resolve
      void Promise.all([...this.disposingEntries.values()]).finally(closingTrigger)
    }
  }

  /** Marks the map for disposal:
   * subsequent calls to `acquire` will throw a `ReferenceError`.
   * Resolves once all leases have been released.
   * Never throws.
   *
   * Passing `force = true` immediately disposes all entries,
   * without waiting for leaseholders to drop their leases. */
  close(force?: boolean) {
    if (force) {
      for (const [key, { value }] of this.activeEntries) {
        void this.dispose(key, value)
      }
    }
    if (this.closing) return this.closing.promise

    this.closing = Promise.withResolvers()
    this.checkForClosing()
    return this.closing.promise
  }

  /** Marks the map for disposal:
   * subsequent calls to `acquire` will throw a `ReferenceError`.
   * Resolves once all leases have been released.
   * Never throws. */
  [Symbol.asyncDispose]() {
    return this.close()
  }
}
