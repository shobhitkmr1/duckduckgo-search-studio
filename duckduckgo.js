const path = require("node:path");
const express = require("express");
const { TtlCache } = require("./src/cache");
const { createRateLimiter } = require("./src/rateLimit");
const {
  AppError,
  REGION_OPTIONS,
  SAFE_SEARCH_OPTIONS,
  SOURCE_OPTIONS,
  TIME_RANGE_OPTIONS,
  executeSearch,
  loadEnv,
  validateQuery,
  validateSearchOptions,
} = require("./src/search");

loadEnv();

const PUBLIC_DIR = path.join(__dirname, "public");
const INDEX_HTML = path.join(PUBLIC_DIR, "index.html");

/**
 * Normalizes an injected legacy search callback so both array-returning stubs
 * and full payload handlers work with executeSearch.
 *
 * @param {Function} fn
 * @param {string} sourceName
 * @returns {Function}
 */
function wrapLegacySearchFn(fn, sourceName) {
  return async (query, opts) => {
    const output = await fn(query, opts);
    if (!Array.isArray(output)) {
      return output;
    }
    return {
      query,
      source: sourceName,
      filters: {
        region: opts.region || "",
        timeRange: opts.timeRange || "",
        safeSearch: opts.safeSearch || "-1",
        start: opts.start || 0,
      },
      count: output.length,
      results: output,
      relatedSearches: [],
      pagination: {
        start: opts.start || 0,
        nextStart: null,
        prevStart: null,
        hasNext: false,
        hasPrev: false,
      },
      totalTimeTaken: null,
    };
  };
}

/**
 * Creates the Express 5 application with caching, rate limiting, UI serving,
 * and injectable search dependencies for testing.
 *
 * @param {object} [deps]
 * @returns {import("express").Express}
 */
function createApp(deps = {}) {
  const cache = deps.cache ?? new TtlCache();
  const rateLimiter =
    deps.rateLimiter === false
      ? (_req, _res, next) => next()
      : (deps.rateLimiter ?? createRateLimiter({ windowMs: 60_000, max: 60 }));

  const runSearch = async (query, rawOptions = {}) => {
    if (deps.searchFn) {
      return deps.searchFn(query, rawOptions);
    }
    return executeSearch(query, {
      ...rawOptions,
      cache,
      scrapeFn: deps.scrape,
      serpApiFn: deps.serpApiSearch
        ? wrapLegacySearchFn(deps.serpApiSearch, "serpapi")
        : undefined,
    });
  };

  const app = express();
  app.use(express.static(PUBLIC_DIR, { index: false }));

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      serpapiConfigured: Boolean(process.env.SERPAPI_API_KEY?.trim()),
      cache: cache.stats(),
    });
  });

  app.get("/api/meta", (_req, res) => {
    res.json({
      sources: SOURCE_OPTIONS,
      regions: REGION_OPTIONS,
      timeRanges: TIME_RANGE_OPTIONS,
      safeSearch: SAFE_SEARCH_OPTIONS,
      serpapiConfigured: Boolean(process.env.SERPAPI_API_KEY?.trim()),
    });
  });

  app.get("/api/cache", (_req, res) => {
    res.json(cache.stats());
  });

  app.delete("/api/cache", (_req, res) => {
    const cleared = cache.clear();
    res.json({ cleared });
  });

  app.get("/api/search", rateLimiter, async (req, res) => {
    const query = validateQuery(req.query.q);
    const options = validateSearchOptions(req.query);
    const payload = await runSearch(query, options);
    res.json(payload);
  });

  app.get("/serpapi", rateLimiter, async (req, res) => {
    const query = validateQuery(req.query.q);
    const options = validateSearchOptions({ ...req.query, source: "serpapi" });
    const payload = await runSearch(query, options);
    res.json(payload);
  });

  app.get("/", rateLimiter, async (req, res) => {
    const wantsHtml =
      Boolean(req.headers.accept?.includes("text/html")) &&
      req.query.format !== "json";
    if (wantsHtml) {
      res.sendFile(INDEX_HTML);
      return;
    }

    const query = validateQuery(req.query.q);
    const defaultSource =
      typeof req.query.source === "string" && req.query.source.trim()
        ? req.query.source
        : "duckduckgo";
    const options = validateSearchOptions({
      ...req.query,
      source: defaultSource,
    });
    const payload = await runSearch(query, options);
    res.json(payload);
  });

  app.use((err, _req, res, _next) => {
    const statusCode =
      err instanceof AppError || Number.isInteger(err.statusCode)
        ? err.statusCode
        : 500;
    res.status(statusCode).json({
      error: err.message || "Internal server error",
    });
  });

  return app;
}

/**
 * Starts the HTTP server and wires SIGINT/SIGTERM graceful shutdown.
 *
 * @param {number} [port]
 * @returns {import("node:http").Server}
 */
function startServer(port = Number(process.env.PORT) || 3000) {
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`Server listening on http://localhost:${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp, startServer };
