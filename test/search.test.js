const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { TtlCache } = require("../src/cache");
const { createRateLimiter } = require("../src/rateLimit");
const {
  AppError,
  buildDuckDuckGoUrl,
  executeSearch,
  extractDuckDuckGoResults,
  formatSearchOutput,
  formatSearchResults,
  loadEnv,
  parseNextStart,
  scrapeDuckDuckGo,
  searchSerpApi,
  searchSerpApiDetailed,
  validateQuery,
  validateSearchOptions,
} = require("../src/search");
const { createApp } = require("../duckduckgo");
const { parseCliArgs } = require("../serpapi");
const { runInteractivePrompt } = require("../user_input");

function createMockElement({ textContent = "", href = "", children = {} } = {}) {
  return {
    textContent,
    href,
    querySelector(selector) {
      return children[selector] ?? null;
    },
  };
}

function createMockDoc(selectors) {
  return {
    querySelector(selector) {
      const value = selectors[selector];
      return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
    },
    querySelectorAll(selector) {
      const value = selectors[selector];
      if (!value) return [];
      return Array.isArray(value) ? value : [value];
    },
  };
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

describe("TtlCache", () => {
  it("builds order-independent keys and tracks hits, misses, and LRU evictions", () => {
    assert.equal(
      TtlCache.buildKey({ b: 2, a: 1 }),
      TtlCache.buildKey({ a: 1, b: 2 })
    );

    const cache = new TtlCache({ ttlMs: 10_000, maxEntries: 2 });
    assert.equal(cache.get("missing"), undefined);

    cache.set("k1", { v: 1 });
    cache.set("k2", { v: 2 });
    assert.deepEqual(cache.get("k1"), { v: 1 }); // refresh k1 as most recent
    cache.set("k3", { v: 3 }); // evicts k2

    assert.equal(cache.get("k2"), undefined);
    assert.deepEqual(cache.get("k1"), { v: 1 });
    assert.deepEqual(cache.get("k3"), { v: 3 });

    const stats = cache.stats();
    assert.equal(stats.size, 2);
    assert.equal(stats.hits, 3);
    assert.equal(stats.misses, 2);
    assert.equal(stats.evictions, 1);

    assert.equal(cache.clear(), 2);
    assert.equal(cache.stats().size, 0);
  });

  it("expires entries after ttlMs", async () => {
    const cache = new TtlCache({ ttlMs: 15, maxEntries: 10 });
    cache.set("temp", "value");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(cache.get("temp"), undefined);
  });
});

describe("validateQuery and validateSearchOptions", () => {
  it("trims valid query strings and rejects invalid ones", () => {
    assert.equal(validateQuery("  pc games  "), "pc games");
    for (const invalid of [undefined, null, "", "   ", ["a", "b"], 123]) {
      assert.throws(
        () => validateQuery(invalid),
        (err) => err instanceof AppError && err.statusCode === 400
      );
    }
  });

  it("validates filters, custom date ranges, pagination, and source", () => {
    const opts = validateSearchOptions({
      source: "auto",
      region: "US-EN",
      time: "2025-01-01..2025-12-31",
      safe: "1",
      start: "11",
      limit: "20",
      nocache: "1",
    });
    assert.deepEqual(opts, {
      source: "auto",
      region: "us-en",
      timeRange: "2025-01-01..2025-12-31",
      safeSearch: "1",
      start: 11,
      limit: 20,
      nocache: true,
    });

    for (const bad of [
      { source: "bing" },
      { region: "invalid_region" },
      { time: "decade" },
      { safe: "99" },
      { start: "-1" },
      { limit: "100" },
    ]) {
      assert.throws(
        () => validateSearchOptions(bad),
        (err) => err instanceof AppError && err.statusCode === 400
      );
    }
  });
});

describe("buildDuckDuckGoUrl & parseNextStart", () => {
  it("encodes query and filters into DuckDuckGo URL", () => {
    const url = new URL(
      buildDuckDuckGoUrl("pc & indie? games", {
        region: "us-en",
        timeRange: "w",
        safeSearch: "1",
      })
    );
    assert.equal(url.origin, "https://duckduckgo.com");
    assert.equal(url.searchParams.get("q"), "pc & indie? games");
    assert.equal(url.searchParams.get("kl"), "us-en");
    assert.equal(url.searchParams.get("df"), "w");
    assert.equal(url.searchParams.get("kp"), "1");
  });

  it("extracts next start offset from serpapi_pagination", () => {
    assert.equal(
      parseNextStart({
        next: "https://serpapi.com/search.json?engine=duckduckgo&q=pc&start=11",
      }),
      11
    );
    assert.equal(parseNextStart({}), null);
    assert.equal(parseNextStart({ next: "not-a-url" }), null);
  });
});

describe("searchSerpApi & searchSerpApiDetailed", () => {
  it("throws 500 when API key is missing", async () => {
    const prev = process.env.SERPAPI_API_KEY;
    delete process.env.SERPAPI_API_KEY;
    try {
      await assert.rejects(
        () => searchSerpApi("pc games", { apiKey: "" }),
        (err) => err instanceof AppError && err.statusCode === 500
      );
    } finally {
      if (prev !== undefined) process.env.SERPAPI_API_KEY = prev;
    }
  });

  it("forwards filter and pagination params and extracts rich fields", async () => {
    let capturedCall = null;
    const mockHttp = {
      async get(url, config) {
        capturedCall = { url, config };
        return {
          data: {
            search_metadata: { total_time_taken: 0.42 },
            organic_results: [
              {
                position: 12,
                title: "  PC Gamer  ",
                link: "https://www.pcgamer.com/",
                snippet: "  PC gaming news  ",
                favicon: "https://external-content.duckduckgo.com/ip3/pcgamer.ico",
                sitelinks: [
                  {
                    title: "Reviews",
                    link: "https://www.pcgamer.com/reviews/",
                    snippet: "Latest hardware & game reviews",
                  },
                ],
              },
              {
                title: "Second",
                link: "https://example.com/",
              },
            ],
            related_searches: [
              { query: "best pc games", link: "https://duckduckgo.com/?q=best" },
            ],
            serpapi_pagination: {
              next: "https://serpapi.com/search.json?engine=duckduckgo&q=pc+games&start=22",
            },
          },
        };
      },
    };

    const payload = await searchSerpApiDetailed("  pc games ", {
      apiKey: "test-key",
      region: "us-en",
      timeRange: "w",
      safeSearch: "1",
      start: 11,
      limit: 1,
      httpClient: mockHttp,
    });

    assert.equal(capturedCall.url, "https://serpapi.com/search.json");
    assert.deepEqual(capturedCall.config.params, {
      engine: "duckduckgo",
      q: "pc games",
      api_key: "test-key",
      safe: "1",
      kl: "us-en",
      df: "w",
      start: 11,
    });
    assert.equal(payload.count, 1);
    assert.equal(payload.results[0].sitelinks.length, 1);
    assert.equal(payload.relatedSearches[0].query, "best pc games");
    assert.deepEqual(payload.pagination, {
      start: 11,
      nextStart: 22,
      prevStart: 0,
      hasNext: true,
      hasPrev: true,
    });
  });

  it("throws 502 on SerpApi error payload and maps HTTP errors", async () => {
    const errorPayloadHttp = {
      async get() {
        return { data: { error: "Invalid API key." } };
      },
    };
    await assert.rejects(
      () =>
        searchSerpApi("pc games", {
          apiKey: "bad",
          httpClient: errorPayloadHttp,
        }),
      (err) =>
        err instanceof AppError &&
        err.statusCode === 502 &&
        err.message.includes("Invalid API key.")
    );

    const status401Http = {
      async get() {
        const err = new Error("Unauthorized");
        err.response = { status: 401, data: { error: "Invalid key" } };
        throw err;
      },
    };
    await assert.rejects(
      () =>
        searchSerpApi("pc games", { apiKey: "bad", httpClient: status401Http }),
      (err) => err instanceof AppError && err.statusCode === 401
    );
  });
});

describe("executeSearch caching & auto fallback", () => {
  it("caches search payloads and honors nocache", async () => {
    const cache = new TtlCache({ ttlMs: 60_000, maxEntries: 10 });
    let calls = 0;
    const serpApiFn = async (q) => {
      calls += 1;
      return {
        query: q,
        source: "serpapi",
        filters: { region: "", timeRange: "", safeSearch: "-1", start: 0 },
        count: 1,
        results: [{ position: 1, title: "Hit", url: "https://a.test", snippet: "" }],
        relatedSearches: [],
        pagination: { start: 0, nextStart: null, prevStart: null, hasNext: false, hasPrev: false },
        totalTimeTaken: 0.1,
      };
    };

    const first = await executeSearch("node", { cache, serpApiFn });
    const second = await executeSearch("node", { cache, serpApiFn });
    const third = await executeSearch("node", { cache, serpApiFn, nocache: true });

    assert.equal(calls, 2);
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(third.cached, false);
  });

  it("falls back from DuckDuckGo 503 challenge to SerpApi in auto mode", async () => {
    const payload = await executeSearch("games", {
      source: "auto",
      async scrapeFn() {
        throw new AppError("Challenge encountered", 503);
      },
      async serpApiFn(q) {
        return {
          query: q,
          source: "serpapi",
          filters: { region: "", timeRange: "", safeSearch: "-1", start: 0 },
          count: 1,
          results: [{ position: 1, title: "Fallback", url: "https://b.test", snippet: "" }],
          relatedSearches: [],
          pagination: { start: 0, nextStart: null, prevStart: null, hasNext: false, hasPrev: false },
          totalTimeTaken: 0.2,
        };
      },
    });

    assert.equal(payload.source, "serpapi");
    assert.equal(payload.fallbackFrom, "duckduckgo");
    assert.match(payload.fallbackReason, /Challenge/);
  });
});

describe("extractDuckDuckGoResults & scrapeDuckDuckGo", () => {
  it("flags anomaly modal and extracts modern and legacy DOM structures", () => {
    const blockedDoc = createMockDoc({
      '[data-testid="anomaly-modal"]': createMockElement(),
    });
    assert.deepEqual(extractDuckDuckGoResults(blockedDoc), {
      blocked: true,
      results: [],
    });

    const modernDoc = createMockDoc({
      'article[data-testid="result"]': [
        createMockElement({
          children: {
            'a[data-testid="result-title-a"]': createMockElement({
              textContent: "  Steam Store  ",
              href: "https://store.steampowered.com/",
            }),
            '[data-result="snippet"]': createMockElement({
              textContent: "  Play PC games  ",
            }),
          },
        }),
        createMockElement({ children: {} }),
      ],
    });
    assert.deepEqual(extractDuckDuckGoResults(modernDoc), {
      blocked: false,
      results: [
        {
          title: "Steam Store",
          url: "https://store.steampowered.com/",
          snippet: "Play PC games",
        },
      ],
    });

    const legacyDoc = createMockDoc({
      'a[data-testid="result-title-a"], a.result__url': [
        createMockElement({
          textContent: "Example Title",
          href: "https://example.org/",
        }),
      ],
    });
    assert.deepEqual(extractDuckDuckGoResults(legacyDoc).results.length, 1);
  });

  it("always closes browser on error and throws 503 on challenge", async () => {
    let closed = false;
    const mockPuppeteer = {
      async launch() {
        return {
          async newPage() {
            return {
              async goto() {},
              async waitForSelector() {},
              async evaluate() {
                return { blocked: true, results: [] };
              },
            };
          },
          async close() {
            closed = true;
          },
        };
      },
    };

    await assert.rejects(
      () => scrapeDuckDuckGo("pc games", { puppeteerClient: mockPuppeteer }),
      (err) => err instanceof AppError && err.statusCode === 503
    );
    assert.equal(closed, true);
  });
});

describe("formatters, CLI parser, interactive REPL, and loadEnv", () => {
  it("formats text, json, csv, and markdown outputs", () => {
    const samplePayload = {
      query: "demo",
      results: [
        {
          position: 1,
          title: 'Game, "One"',
          url: "https://example.com",
          snippet: "Line 1",
        },
      ],
    };
    assert.match(formatSearchResults(samplePayload.results), /Game, "One"/);
    assert.equal(
      formatSearchOutput(samplePayload, "csv"),
      'position,title,url,snippet\n1,"Game, ""One""",https://example.com,Line 1'
    );
    assert.match(
      formatSearchOutput(samplePayload, "markdown"),
      /1\. \*\*\[Game, "One"\]\(https:\/\/example\.com\)\*\*/
    );
    assert.equal(
      JSON.parse(formatSearchOutput(samplePayload, "json")).query,
      "demo"
    );
  });

  it("parses CLI flags cleanly", () => {
    const parsed = parseCliArgs([
      "rust",
      "lang",
      "--region",
      "uk-en",
      "--time",
      "w",
      "--safe",
      "1",
      "--start",
      "11",
      "--limit",
      "5",
      "--format",
      "json",
    ]);
    assert.equal(parsed.query, "rust lang");
    assert.equal(parsed.format, "json");
    assert.deepEqual(parsed.options, {
      source: "serpapi",
      region: "uk-en",
      timeRange: "w",
      safeSearch: "1",
      start: "11",
      limit: "5",
    });
  });

  it("handles interactive REPL filter commands and pagination", async () => {
    const inputs = ["/region us-en", "/time w", "node.js", "/next", "/exit"];
    const mockRl = {
      async question() {
        return inputs.shift() ?? "/exit";
      },
      close() {},
    };
    const calls = [];
    await runInteractivePrompt({
      rl: mockRl,
      async searchFn(q, opts) {
        calls.push({ q, opts });
        return {
          query: q,
          results: [{ title: "Node", url: "https://nodejs.org", snippet: "JS" }],
          pagination: {
            start: opts.start,
            nextStart: opts.start === 0 ? 11 : null,
            prevStart: opts.start > 0 ? 0 : null,
            hasNext: opts.start === 0,
            hasPrev: opts.start > 0,
          },
        };
      },
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].opts.region, "us-en");
    assert.equal(calls[0].opts.timeRange, "w");
    assert.equal(calls[0].opts.start, 0);
    assert.equal(calls[1].opts.start, 11);
  });

  it("loads missing vars from .env without overriding existing env", () => {
    const tmpFile = path.join(os.tmpdir(), `ddg-test-${Date.now()}.env`);
    fs.writeFileSync(tmpFile, "DDG_TEST_KEEP=file\nDDG_TEST_NEW=from_file\n");
    process.env.DDG_TEST_KEEP = "already_set";
    delete process.env.DDG_TEST_NEW;

    try {
      loadEnv(tmpFile);
      assert.equal(process.env.DDG_TEST_KEEP, "already_set");
      assert.equal(process.env.DDG_TEST_NEW, "from_file");
    } finally {
      delete process.env.DDG_TEST_KEEP;
      delete process.env.DDG_TEST_NEW;
      fs.unlinkSync(tmpFile);
    }
  });
});

describe("Express 5 server & rate limiting (duckduckgo.js)", () => {
  it("serves Web UI, /api/meta, /api/search with cache, /api/cache, and legacy routes", async () => {
    const cache = new TtlCache({ ttlMs: 60_000, maxEntries: 10 });
    let serpCalls = 0;

    const app = createApp({
      cache,
      rateLimiter: createRateLimiter({ windowMs: 60_000, max: 30 }),
      async scrape(query) {
        if (query === "blocked") {
          throw new AppError("Challenge encountered", 503);
        }
        return [
          {
            title: "Scraped Result",
            url: "https://example.com/ddg",
            snippet: "DuckDuckGo result",
          },
        ];
      },
      async serpApiSearch(query, opts) {
        serpCalls += 1;
        return {
          query,
          source: "serpapi",
          filters: {
            region: opts.region,
            timeRange: opts.timeRange,
            safeSearch: opts.safeSearch,
            start: opts.start,
          },
          count: 1,
          results: [
            {
              position: 1,
              title: `SerpApi: ${query}`,
              url: "https://example.com/serp",
              snippet: "API result",
              favicon: "",
              sitelinks: [],
            },
          ],
          relatedSearches: [],
          pagination: {
            start: opts.start,
            nextStart: 11,
            prevStart: null,
            hasNext: true,
            hasPrev: false,
          },
          totalTimeTaken: 0.25,
        };
      },
    });

    await withServer(app, async (baseUrl) => {
      const uiRes = await fetch(`${baseUrl}/`, {
        headers: { Accept: "text/html" },
      });
      assert.equal(uiRes.status, 200);
      assert.match(await uiRes.text(), /DuckDuckGo Search Studio/);

      const missingRes = await fetch(`${baseUrl}/`);
      assert.equal(missingRes.status, 400);

      const metaRes = await fetch(`${baseUrl}/api/meta`);
      assert.equal(metaRes.status, 200);
      const meta = await metaRes.json();
      assert.ok(Array.isArray(meta.regions));
      assert.ok(Array.isArray(meta.timeRanges));

      const search1 = await fetch(
        `${baseUrl}/api/search?q=node&source=serpapi&region=us-en&time=w&safe=1`
      );
      assert.equal(search1.status, 200);
      const body1 = await search1.json();
      assert.equal(body1.cached, false);
      assert.equal(body1.filters.region, "us-en");

      const search2 = await fetch(
        `${baseUrl}/api/search?q=node&source=serpapi&region=us-en&time=w&safe=1`
      );
      const body2 = await search2.json();
      assert.equal(body2.cached, true);
      assert.equal(serpCalls, 1);

      const cacheStatsRes = await fetch(`${baseUrl}/api/cache`);
      assert.equal((await cacheStatsRes.json()).size, 1);

      const clearRes = await fetch(`${baseUrl}/api/cache`, { method: "DELETE" });
      assert.deepEqual(await clearRes.json(), { cleared: 1 });

      const ddgRes = await fetch(`${baseUrl}/?q=pc%20games`);
      assert.equal(ddgRes.status, 200);
      assert.equal((await ddgRes.json()).source, "duckduckgo");

      const blockedRes = await fetch(`${baseUrl}/?q=blocked`);
      assert.equal(blockedRes.status, 503);
    });
  });

  it("enforces rate limit and returns 429 when exceeded", async () => {
    const app = createApp({
      rateLimiter: createRateLimiter({ windowMs: 60_000, max: 2 }),
      async searchFn(q) {
        return { query: q, count: 0, results: [] };
      },
    });

    await withServer(app, async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}/api/search?q=a`)).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/search?q=b`)).status, 200);
      const limited = await fetch(`${baseUrl}/api/search?q=c`);
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get("x-ratelimit-limit"), "2");
      assert.equal(limited.headers.get("x-ratelimit-remaining"), "0");
    });
  });
});
