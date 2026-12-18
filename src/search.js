const fs = require("node:fs");
const path = require("node:path");
const axios = require("axios");
const puppeteer = require("puppeteer");

const DEFAULT_ENV_PATH = path.resolve(__dirname, "..", ".env");
const SERPAPI_ENDPOINT = "https://serpapi.com/search.json";
const DUCKDUCKGO_RESULT_SELECTOR =
  'article[data-testid="result"], a[data-testid="result-title-a"], a.result__url, [data-testid="anomaly-modal"]';

const REGION_OPTIONS = [
  { value: "", label: "All Regions" },
  { value: "us-en", label: "United States (en)" },
  { value: "uk-en", label: "United Kingdom (en)" },
  { value: "in-en", label: "India (en)" },
  { value: "ca-en", label: "Canada (en)" },
  { value: "au-en", label: "Australia (en)" },
  { value: "de-de", label: "Germany (de)" },
  { value: "fr-fr", label: "France (fr)" },
  { value: "es-es", label: "Spain (es)" },
  { value: "jp-jp", label: "Japan (jp)" },
  { value: "br-pt", label: "Brazil (pt)" },
];

const TIME_RANGE_OPTIONS = [
  { value: "", label: "Any time" },
  { value: "d", label: "Past 24 hours" },
  { value: "w", label: "Past week" },
  { value: "m", label: "Past month" },
  { value: "y", label: "Past year" },
];

const SAFE_SEARCH_OPTIONS = [
  { value: "-1", label: "Moderate" },
  { value: "1", label: "Strict" },
  { value: "-2", label: "Off" },
];

const SOURCE_OPTIONS = [
  { value: "serpapi", label: "SerpApi" },
  { value: "auto", label: "Auto Fallback" },
  { value: "duckduckgo", label: "DuckDuckGo (Browser)" },
];

const ALLOWED_SAFE_VALUES = new Set(["1", "-1", "-2"]);
const ALLOWED_TIME_PRESETS = new Set(["", "d", "w", "m", "y"]);
const DATE_RANGE_REGEX = /^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/;
const REGION_REGEX = /^[a-z]{2}-[a-z]{2}$/;
const ALLOWED_SOURCES = new Set(["serpapi", "duckduckgo", "auto"]);

/**
 * Operational error carrying an HTTP status code for API responses.
 */
class AppError extends Error {
  /**
   * @param {string} message
   * @param {number} [statusCode=500]
   */
  constructor(message, statusCode = 500) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
  }
}

/**
 * Loads environment variables from a .env file if it exists without overriding
 * values already set in process.env.
 *
 * @param {string} [envPath]
 */
function loadEnv(envPath = DEFAULT_ENV_PATH) {
  if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

/**
 * Validates and normalizes a search query string.
 *
 * @param {unknown} query
 * @returns {string}
 */
function validateQuery(query) {
  if (typeof query !== "string") {
    throw new AppError('Missing or invalid search query parameter "q".', 400);
  }
  const trimmed = query.trim();
  if (!trimmed) {
    throw new AppError('Search query "q" cannot be empty.', 400);
  }
  return trimmed;
}

/**
 * Validates optional search filters, source selection, and pagination parameters.
 *
 * @param {object} [raw]
 * @returns {{source: string, region: string, timeRange: string, safeSearch: string, start: number, limit: number | null, nocache: boolean}}
 */
function validateSearchOptions(raw = {}) {
  const source =
    typeof raw.source === "string" && raw.source.trim()
      ? raw.source.trim().toLowerCase()
      : "serpapi";
  if (!ALLOWED_SOURCES.has(source)) {
    throw new AppError(
      `Invalid "source" parameter "${raw.source}". Expected one of: serpapi, duckduckgo, auto.`,
      400
    );
  }

  const region =
    typeof raw.region === "string"
      ? raw.region.trim().toLowerCase()
      : typeof raw.kl === "string"
        ? raw.kl.trim().toLowerCase()
        : "";
  if (region && !REGION_REGEX.test(region)) {
    throw new AppError(
      `Invalid "region" parameter "${region}". Expected format like "us-en".`,
      400
    );
  }

  const timeRange =
    typeof raw.timeRange === "string"
      ? raw.timeRange.trim()
      : typeof raw.time === "string"
        ? raw.time.trim()
        : typeof raw.df === "string"
          ? raw.df.trim()
          : "";
  if (
    timeRange &&
    !ALLOWED_TIME_PRESETS.has(timeRange) &&
    !DATE_RANGE_REGEX.test(timeRange)
  ) {
    throw new AppError(
      `Invalid "time" parameter "${timeRange}". Expected d, w, m, y, or YYYY-MM-DD..YYYY-MM-DD.`,
      400
    );
  }

  const safeRaw =
    raw.safeSearch ?? raw.safe ?? raw.kp ?? "-1";
  const safeSearch = String(safeRaw).trim() || "-1";
  if (!ALLOWED_SAFE_VALUES.has(safeSearch)) {
    throw new AppError(
      `Invalid "safe" parameter "${safeSearch}". Expected 1 (strict), -1 (moderate), or -2 (off).`,
      400
    );
  }

  const startRaw = raw.start ?? 0;
  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) {
    throw new AppError(
      'Invalid "start" parameter. Expected a non-negative integer.',
      400
    );
  }

  let limit = null;
  if (raw.limit !== undefined && raw.limit !== "" && raw.limit !== null) {
    const parsedLimit = Number(raw.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      throw new AppError(
        'Invalid "limit" parameter. Expected an integer between 1 and 50.',
        400
      );
    }
    limit = parsedLimit;
  }

  const nocache =
    raw.nocache === true || raw.nocache === "true" || raw.nocache === "1";

  return {
    source,
    region,
    timeRange,
    safeSearch,
    start,
    limit,
    nocache,
  };
}

/**
 * Builds a properly encoded DuckDuckGo search URL with optional filters.
 *
 * @param {string} query
 * @param {object} [filters]
 * @returns {string}
 */
function buildDuckDuckGoUrl(query, filters = {}) {
  const cleanQuery = validateQuery(query);
  const url = new URL("https://duckduckgo.com/");
  url.searchParams.set("q", cleanQuery);
  url.searchParams.set("t", "h_");
  url.searchParams.set("ia", "web");
  if (filters.region) {
    url.searchParams.set("kl", filters.region);
  }
  if (filters.timeRange) {
    url.searchParams.set("df", filters.timeRange);
  }
  if (filters.safeSearch) {
    url.searchParams.set("kp", filters.safeSearch);
  }
  return url.toString();
}

/**
 * Parses the next `start` offset from SerpApi's pagination object.
 *
 * @param {object} [pagination]
 * @returns {number | null}
 */
function parseNextStart(pagination) {
  const nextUrl = pagination?.next;
  if (typeof nextUrl !== "string" || !nextUrl) {
    return null;
  }
  try {
    const parsed = new URL(nextUrl);
    const startParam = parsed.searchParams.get("start");
    if (startParam === null) return null;
    const num = Number(startParam);
    return Number.isInteger(num) && num >= 0 ? num : null;
  } catch {
    return null;
  }
}

/**
 * Executes a search against SerpApi's DuckDuckGo JSON API and returns full
 * metadata including sitelinks, favicons, related searches, and pagination.
 *
 * @param {string} query
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function searchSerpApiDetailed(query, options = {}) {
  const cleanQuery = validateQuery(query);
  const filters = validateSearchOptions({ ...options, source: "serpapi" });
  const apiKey = (options.apiKey ?? process.env.SERPAPI_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new AppError(
      "Missing SERPAPI_API_KEY. Set it in .env or as an environment variable.",
      500
    );
  }

  const httpClient = options.httpClient ?? axios;
  const timeout = options.timeout ?? 15000;

  const params = {
    engine: "duckduckgo",
    q: cleanQuery,
    api_key: apiKey,
    safe: filters.safeSearch,
  };
  if (filters.region) params.kl = filters.region;
  if (filters.timeRange) params.df = filters.timeRange;
  if (filters.start > 0) params.start = filters.start;

  let response;
  try {
    response = await httpClient.get(SERPAPI_ENDPOINT, { params, timeout });
  } catch (err) {
    const status = err.response?.status;
    const apiMessage = err.response?.data?.error;
    const detail = apiMessage || err.message || "Request failed";
    throw new AppError(
      `SerpApi request failed${status ? ` (${status})` : ""}: ${detail}`,
      status && status >= 400 && status < 500 ? status : 502
    );
  }

  const data = response?.data;
  if (data && data.error) {
    throw new AppError(`SerpApi error: ${data.error}`, 502);
  }

  const organicResults = Array.isArray(data?.organic_results)
    ? data.organic_results
    : [];

  let results = organicResults.map((item, index) => ({
    position:
      typeof item.position === "number"
        ? item.position
        : filters.start + index + 1,
    title: typeof item.title === "string" ? item.title.trim() : "",
    url: typeof item.link === "string" ? item.link : "",
    snippet: typeof item.snippet === "string" ? item.snippet.trim() : "",
    favicon: typeof item.favicon === "string" ? item.favicon : "",
    sitelinks: Array.isArray(item.sitelinks)
      ? item.sitelinks
          .filter((s) => s && typeof s.link === "string")
          .map((s) => ({
            title: typeof s.title === "string" ? s.title.trim() : "",
            url: s.link,
            snippet: typeof s.snippet === "string" ? s.snippet.trim() : "",
          }))
      : [],
  }));

  if (filters.limit !== null) {
    results = results.slice(0, filters.limit);
  }

  const relatedSearches = Array.isArray(data?.related_searches)
    ? data.related_searches
        .filter((r) => r && typeof r.query === "string")
        .map((r) => ({
          query: r.query.trim(),
          url: typeof r.link === "string" ? r.link : "",
        }))
    : [];

  const nextStart = parseNextStart(data?.serpapi_pagination);
  const prevStart =
    filters.start > 0 ? Math.max(0, filters.start - 11) : null;

  return {
    query: cleanQuery,
    source: "serpapi",
    filters: {
      region: filters.region,
      timeRange: filters.timeRange,
      safeSearch: filters.safeSearch,
      start: filters.start,
    },
    count: results.length,
    results,
    relatedSearches,
    pagination: {
      start: filters.start,
      nextStart,
      prevStart,
      hasNext: nextStart !== null,
      hasPrev: filters.start > 0,
    },
    totalTimeTaken:
      typeof data?.search_metadata?.total_time_taken === "number"
        ? data.search_metadata.total_time_taken
        : null,
  };
}

/**
 * Searches DuckDuckGo via SerpApi and returns a simple normalized result list.
 *
 * @param {string} query
 * @param {object} [options]
 * @returns {Promise<Array<{position: number, title: string, url: string, snippet: string}>>}
 */
async function searchSerpApi(query, options = {}) {
  const payload = await searchSerpApiDetailed(query, options);
  return payload.results.map(({ position, title, url, snippet }) => ({
    position,
    title,
    url,
    snippet,
  }));
}

/**
 * Extracts DuckDuckGo search results from a DOM Document.
 * Designed to be serialized cleanly into Puppeteer's page.evaluate() as well as
 * tested directly in Node with mock documents.
 *
 * @param {Document} [doc]
 * @returns {{blocked: boolean, results: Array<{title: string, url: string, snippet: string}>}}
 */
function extractDuckDuckGoResults(doc = document) {
  if (doc.querySelector('[data-testid="anomaly-modal"]')) {
    return { blocked: true, results: [] };
  }

  const articles = Array.from(
    doc.querySelectorAll('article[data-testid="result"]')
  );
  if (articles.length > 0) {
    const results = articles
      .map((article) => {
        const titleEl =
          article.querySelector('a[data-testid="result-title-a"]') ||
          article.querySelector("h2 a");
        const snippetEl =
          article.querySelector('[data-result="snippet"]') ||
          article.querySelector('[data-testid="result-snippet"]');
        if (!titleEl || !titleEl.href) {
          return null;
        }
        return {
          title: (titleEl.textContent || "").trim(),
          url: titleEl.href,
          snippet: (snippetEl?.textContent || "").trim(),
        };
      })
      .filter(Boolean);

    return { blocked: false, results };
  }

  const fallbackLinks = Array.from(
    doc.querySelectorAll('a[data-testid="result-title-a"], a.result__url')
  );
  const results = fallbackLinks
    .filter((link) => Boolean(link.href))
    .map((link) => ({
      title: (link.textContent || "").trim(),
      url: link.href,
      snippet: "",
    }));

  return { blocked: false, results };
}

/**
 * Scrapes DuckDuckGo search results directly using Puppeteer and ensures the
 * browser instance is always closed.
 *
 * @param {string} query
 * @param {object} [options]
 * @returns {Promise<Array<{position: number, title: string, url: string, snippet: string, favicon: string, sitelinks: Array}>>}
 */
async function scrapeDuckDuckGo(query, options = {}) {
  const filters = validateSearchOptions({ ...options, source: "duckduckgo" });
  const url = buildDuckDuckGoUrl(query, filters);
  const puppeteerClient = options.puppeteerClient ?? puppeteer;
  const timeout = options.timeout ?? 20000;
  const headless =
    options.headless ?? process.env.PUPPETEER_HEADLESS !== "false";

  const browser = await puppeteerClient.launch({ headless });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });

    try {
      await page.waitForSelector(DUCKDUCKGO_RESULT_SELECTOR, {
        timeout: Math.min(timeout, 10000),
      });
    } catch {
      // Fall through to evaluate whatever DOM settled (e.g. empty results page).
    }

    const extracted = await page.evaluate(extractDuckDuckGoResults);
    if (extracted.blocked) {
      throw new AppError(
        "DuckDuckGo presented an automated verification challenge; unable to scrape results directly. Use SerpApi instead.",
        503
      );
    }

    let items = extracted.results.slice(filters.start);
    if (filters.limit !== null) {
      items = items.slice(0, filters.limit);
    }
    return items.map((item, index) => ({
      position: filters.start + index + 1,
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      favicon: "",
      sitelinks: [],
    }));
  } finally {
    await browser.close();
  }
}

/**
 * Normalizes direct Puppeteer scrape output into the unified search payload shape.
 *
 * @param {string} query
 * @param {object} filters
 * @param {Array<object>} results
 * @returns {object}
 */
function buildScrapedPayload(query, filters, results) {
  return {
    query,
    source: "duckduckgo",
    filters: {
      region: filters.region,
      timeRange: filters.timeRange,
      safeSearch: filters.safeSearch,
      start: filters.start,
    },
    count: results.length,
    results,
    relatedSearches: [],
    pagination: {
      start: filters.start,
      nextStart: null,
      prevStart: filters.start > 0 ? Math.max(0, filters.start - 10) : null,
      hasNext: false,
      hasPrev: filters.start > 0,
    },
    totalTimeTaken: null,
  };
}

/**
 * Executes a unified search across SerpApi, DuckDuckGo (Puppeteer), or Auto
 * fallback mode, with optional TTL caching.
 *
 * @param {string} query
 * @param {object} [options]
 * @param {import("./cache").TtlCache} [options.cache]
 * @param {typeof scrapeDuckDuckGo} [options.scrapeFn]
 * @param {typeof searchSerpApiDetailed} [options.serpApiFn]
 * @returns {Promise<object>}
 */
async function executeSearch(query, options = {}) {
  const cleanQuery = validateQuery(query);
  const parsed = validateSearchOptions(options);
  const cache = options.cache;
  const scrapeFn = options.scrapeFn ?? scrapeDuckDuckGo;
  const serpApiFn = options.serpApiFn ?? searchSerpApiDetailed;

  const cacheKey = cache
    ? cache.constructor.buildKey({
        query: cleanQuery.toLowerCase(),
        source: parsed.source,
        region: parsed.region,
        timeRange: parsed.timeRange,
        safeSearch: parsed.safeSearch,
        start: parsed.start,
        limit: parsed.limit ?? "",
      })
    : null;

  if (cache && !parsed.nocache) {
    const cachedValue = cache.get(cacheKey);
    if (cachedValue) {
      return { ...cachedValue, cached: true };
    }
  }

  const startedAt = Date.now();
  let payload;

  if (parsed.source === "serpapi") {
    payload = await serpApiFn(cleanQuery, { ...options, ...parsed });
  } else if (parsed.source === "duckduckgo") {
    const results = await scrapeFn(cleanQuery, { ...options, ...parsed });
    payload = buildScrapedPayload(cleanQuery, parsed, results);
  } else {
    // Auto mode: attempt direct DuckDuckGo Puppeteer scrape and fall back to SerpApi on challenge.
    try {
      const results = await scrapeFn(cleanQuery, { ...options, ...parsed });
      payload = buildScrapedPayload(cleanQuery, parsed, results);
    } catch (err) {
      if (!(err instanceof AppError && err.statusCode === 503)) {
        throw err;
      }
      const fallback = await serpApiFn(cleanQuery, { ...options, ...parsed });
      payload = {
        ...fallback,
        fallbackFrom: "duckduckgo",
        fallbackReason: err.message,
      };
    }
  }

  const elapsedMs = Date.now() - startedAt;
  const finalPayload = {
    ...payload,
    cached: false,
    elapsedMs,
  };

  if (cache) {
    cache.set(cacheKey, finalPayload);
  }

  return finalPayload;
}

/**
 * Formats search results into a readable CLI output string.
 *
 * @param {Array<{title: string, url?: string, snippet?: string}>} results
 * @returns {string}
 */
function formatSearchResults(results) {
  if (!Array.isArray(results) || results.length === 0) {
    return "Search Results:\nNo results found.";
  }

  const lines = ["Search Results:"];
  for (const { title, url, snippet } of results) {
    const label = title || "(untitled)";
    const summary = snippet ? `: ${snippet}` : "";
    lines.push(`- ${label}${summary}`);
    if (url) {
      lines.push(`  ${url}`);
    }
  }
  return lines.join("\n");
}

/**
 * Escapes a single CSV field following RFC 4180.
 *
 * @param {unknown} value
 * @returns {string}
 */
function escapeCsvField(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

/**
 * Formats search results in text, json, csv, or markdown format.
 *
 * @param {object} payload
 * @param {"text" | "json" | "csv" | "markdown"} [format="text"]
 * @returns {string}
 */
function formatSearchOutput(payload, format = "text") {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  switch (format) {
    case "json":
      return JSON.stringify(payload, null, 2);
    case "csv": {
      const header = "position,title,url,snippet";
      const rows = results.map((r, idx) =>
        [
          escapeCsvField(r.position ?? idx + 1),
          escapeCsvField(r.title),
          escapeCsvField(r.url),
          escapeCsvField(r.snippet),
        ].join(",")
      );
      return [header, ...rows].join("\n");
    }
    case "markdown": {
      if (results.length === 0) {
        return `### Search Results for "${payload?.query ?? ""}"\n\nNo results found.`;
      }
      const lines = [`### Search Results for "${payload?.query ?? ""}"\n`];
      for (const [idx, item] of results.entries()) {
        const pos = item.position ?? idx + 1;
        const title = item.title || "(untitled)";
        const link = item.url ? `[${title}](${item.url})` : title;
        lines.push(`${pos}. **${link}**`);
        if (item.snippet) {
          lines.push(`   ${item.snippet}`);
        }
      }
      return lines.join("\n");
    }
    case "text":
    default:
      return formatSearchResults(results);
  }
}

module.exports = {
  AppError,
  REGION_OPTIONS,
  SAFE_SEARCH_OPTIONS,
  SOURCE_OPTIONS,
  TIME_RANGE_OPTIONS,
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
};
