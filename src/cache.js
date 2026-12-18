/**
 * Bounded in-memory LRU/TTL cache for search responses.
 */
class TtlCache {
  /**
   * @param {object} [options]
   * @param {number} [options.ttlMs=300000]
   * @param {number} [options.maxEntries=200]
   */
  constructor({ ttlMs = 5 * 60 * 1000, maxEntries = 200 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.store = new Map();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  /**
   * Builds a deterministic cache key from normalized search options.
   *
   * @param {Record<string, unknown>} params
   * @returns {string}
   */
  static buildKey(params) {
    const ordered = Object.keys(params)
      .sort()
      .reduce((acc, key) => {
        acc[key] = params[key] ?? "";
        return acc;
      }, {});
    return JSON.stringify(ordered);
  }

  /**
   * Retrieves a non-expired entry or returns undefined.
   *
   * @param {string} key
   * @returns {unknown}
   */
  get(key) {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    // Refresh insertion order for LRU eviction.
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  /**
   * Stores a value with TTL expiration, evicting oldest entry if full.
   *
   * @param {string} key
   * @param {unknown} value
   */
  set(key, value) {
    if (this.maxEntries <= 0 || this.ttlMs <= 0) {
      return;
    }
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      this.store.delete(oldestKey);
      this.evictions += 1;
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  /**
   * Clears all cached entries and returns the count cleared.
   *
   * @returns {number}
   */
  clear() {
    const count = this.store.size;
    this.store.clear();
    return count;
  }

  /**
   * Purges expired entries and returns current cache metrics.
   *
   * @returns {{size: number, maxEntries: number, ttlMs: number, hits: number, misses: number, evictions: number}}
   */
  stats() {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expiresAt) {
        this.store.delete(key);
      }
    }
    return {
      size: this.store.size,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}

module.exports = { TtlCache };
