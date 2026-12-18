# System Design & Architecture — DuckDuckGo Search Studio

This document describes the architecture, data flows, component responsibilities, API contracts, security boundaries, and scalability trade-offs of **DuckDuckGo Search Studio**.

---

## 1. Goals & Requirements

### Functional Requirements
1. **Multi-Engine Search**: Query DuckDuckGo through either SerpApi's JSON API (`serpapi`) or headless Chromium browser scraping (`duckduckgo`), plus an `auto` mode that falls back to SerpApi when direct scraping hits an automated verification challenge.
2. **Search Controls & Pagination**: Support region/language localization (`kl`), time range presets (`d`, `w`, `m`, `y`) and custom date intervals (`YYYY-MM-DD..YYYY-MM-DD`), safe search (`1`, `-1`, `-2`), result limits (`1–50`), and offset-based pagination (`start`, `nextStart`, `prevStart`).
3. **Multiple Interfaces**: Serve a browser-based Search Studio UI, a REST JSON API (`Express 5`), a scriptable flag-driven CLI (`serpapi.js`), and an interactive REPL (`user_input.js`).

### Non-Functional Requirements
1. **Low-Latency Repeat Queries**: Bounded in-memory LRU + TTL cache to avoid redundant upstream API/browser latency and SerpApi quota usage.
2. **Abuse & Resource Protection**: Per-IP fixed-window rate limiting on search endpoints and guaranteed browser cleanup (`try / finally`) to prevent leaked Chromium processes.
3. **Security Hygiene**: Zero hardcoded credentials in source code, strict query/filter validation, and XSS-safe DOM rendering on the frontend.

---

## 2. High-Level Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Surfaces"]
        WebUI["Web UI (public/index.html, app.js)"]
        ApiClient["REST API Consumers"]
        CliBatch["Batch CLI (serpapi.js)"]
        CliRepl["Interactive REPL (user_input.js)"]
    end

    subgraph Server["Express 5 HTTP Layer (duckduckgo.js)"]
        Static["Static Assets (express.static)"]
        RateLimit["Rate Limiter (src/rateLimit.js)"]
        Router["Routes: /, /api/search, /api/meta, /api/cache, /serpapi, /health"]
        ErrMw["Error Middleware (AppError -> JSON HTTP Status)"]
    end

    subgraph Core["Search & Caching Core (src/search.js, src/cache.js)"]
        Validator["Query & Filter Validator"]
        Orchestrator["executeSearch Orchestrator"]
        Cache["Bounded LRU + TTL Cache (TtlCache)"]
        Formatter["Output Formatters (text, json, csv, markdown)"]
    end

    subgraph Providers["Upstream Search Providers"]
        SerpAdapter["SerpApi Adapter (axios -> serpapi.com/search.json)"]
        BrowserAdapter["Puppeteer Scraper (Chromium -> duckduckgo.com)"]
    end

    WebUI --> Static
    WebUI --> RateLimit
    ApiClient --> RateLimit
    RateLimit --> Router
    Router --> Validator
    Validator --> Orchestrator
    CliBatch --> Orchestrator
    CliRepl --> Orchestrator
    CliBatch --> Formatter
    CliRepl --> Formatter
    Orchestrator <--> Cache
    Orchestrator --> SerpAdapter
    Orchestrator --> BrowserAdapter
    Router --> ErrMw
```

### Module Responsibilities

| Module | Role | Key Exports |
| --- | --- | --- |
| `duckduckgo.js` | Express 5 HTTP server, content negotiation, route wiring, graceful shutdown | `createApp`, `startServer` |
| `src/search.js` | Input validation, search orchestration, SerpApi client, Puppeteer scraper, formatters | `executeSearch`, `searchSerpApiDetailed`, `scrapeDuckDuckGo`, `validateSearchOptions` |
| `src/cache.js` | Bounded LRU eviction + TTL expiration cache with hit/miss metrics | `TtlCache` |
| `src/rateLimit.js` | Fixed-window per-IP rate limiting middleware with `X-RateLimit-*` headers | `createRateLimiter` |
| `serpapi.js` | Flag-driven CLI using `node:util` `parseArgs` | `parseCliArgs`, `main` |
| `user_input.js` | Interactive REPL using `node:readline/promises` with pagination and filter commands | `runInteractivePrompt`, `main` |
| `public/` | Zero-framework browser UI with URL sync, theme toggle, history, and JSON/CSV export | `index.html`, `styles.css`, `app.js` |

---

## 3. Request Lifecycle & Auto-Fallback Flow

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as Web UI / API Client
    participant RL as Rate Limiter
    participant Core as executeSearch (src/search.js)
    participant Cache as TtlCache (src/cache.js)
    participant DDG as Puppeteer -> duckduckgo.com
    participant Serp as Axios -> serpapi.com

    User->>UI: Submit query + filters (source=auto)
    UI->>RL: GET /api/search?q=...&source=auto
    alt Limit exceeded
        RL-->>UI: 429 Too Many Requests
    else Within quota
        RL->>Core: Forward validated request
        Core->>Cache: Lookup deterministic key
        alt Cache Hit (and nocache != 1)
            Cache-->>Core: Cached payload
            Core-->>UI: 200 OK (cached: true)
        else Cache Miss
            Core->>DDG: Launch Chromium & navigate
            alt Challenge detected ([data-testid="anomaly-modal"])
                DDG-->>Core: Throw AppError (503) & close browser
                Core->>Serp: Fallback request with kl/df/safe/start
                Serp-->>Core: Normalized JSON + sitelinks + pagination
                Core->>Cache: Store payload (TTL 5m)
                Core-->>UI: 200 OK (source: serpapi, fallbackFrom: duckduckgo)
            else Results extracted
                DDG-->>Core: Extracted cards & close browser
                Core->>Cache: Store payload (TTL 5m)
                Core-->>UI: 200 OK (source: duckduckgo)
            end
        end
    end
```

---

## 4. Core Component Design

### 4.1 Bounded LRU + TTL Cache (`src/cache.js`)
- **Key Normalization**: `TtlCache.buildKey(params)` sorts parameter keys lexicographically (`query` lowercased, `source`, `region`, `timeRange`, `safeSearch`, `start`, `limit`) before JSON serialization, ensuring equivalent queries share cache entries regardless of query string parameter order.
- **Eviction Policy**: Built atop JavaScript `Map` insertion ordering:
  - `get(key)` deletes expired entries lazily; valid hits are re-inserted to mark them as most-recently-used (`O(1)`).
  - `set(key, value)` evicts `this.store.keys().next().value` (least-recently-used) when `size >= maxEntries` (`200` by default, `5` minute TTL).
- **Bypass**: Passing `nocache=1` or `nocache=true` skips cache lookup while still refreshing the stored entry on completion.

### 4.2 Fixed-Window Rate Limiter (`src/rateLimit.js`)
- Tracks `{ count, resetAt }` buckets keyed by `req.ip || req.socket.remoteAddress` (`60` requests per `60_000` ms window by default).
- Sets `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` response headers on every search request and responds with HTTP `429` when exceeded.
- Performs opportunistic cleanup of expired IP buckets once map size exceeds `1,000` entries to cap memory growth.

### 4.3 Input Validation & Normalization (`src/search.js`)
All query parameters pass through `validateQuery` and `validateSearchOptions` before reaching providers:
- `q`: Must be a non-empty trimmed string (rejects Express repeated-param arrays such as `?q=a&q=b` with `400`).
- `source`: Allowlist `{ serpapi, duckduckgo, auto }`.
- `region` (`kl`): Matches `^[a-z]{2}-[a-z]{2}$` (e.g., `us-en`, `uk-en`, `in-en`) or empty string.
- `time` (`df`): Allowlist `{ "", d, w, m, y }` or strict custom date range `^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$`.
- `safe`: Allowlist `{ 1, -1, -2 }`.
- `start`: Non-negative integer (`>= 0`).
- `limit`: Integer in `[1, 50]`.

### 4.4 Browser Lifecycle & Challenge Policy (`scrapeDuckDuckGo`)
- Launches Puppeteer inside a strict `try { ... } finally { await browser.close(); }` block so navigation timeouts or selector errors never leak Chromium processes.
- Explicitly checks for `[data-testid="anomaly-modal"]` alongside modern (`article[data-testid="result"]`) and legacy (`a.result__url`) selectors. If an automated verification challenge appears, scraping halts immediately and throws `AppError(503)` without attempting to solve or bypass anti-bot gates.

### 4.5 Frontend Architecture (`public/`)
- **State & URL Sync**: All search filters and pagination offsets sync with browser history via `history.replaceState`, making filtered search URLs directly shareable/reloadable.
- **Concurrency Control**: Uses `AbortController` to cancel superseded in-flight `/api/search` requests when filters or queries change rapidly.
- **XSS Mitigation**: External result titles, snippets, URLs, sitelinks, and related queries are rendered via `.textContent` and `URL` protocol allowlisting (`http:` / `https:` only), never `innerHTML`.

---

## 5. REST API Contract

| Endpoint | Method | Purpose | Success Status |
| --- | --- | --- | --- |
| `/` | `GET` | Serves Web UI when `Accept` includes `text/html` (unless `?format=json`); otherwise executes DuckDuckGo JSON search (`?q=...`) | `200` |
| `/api/search` | `GET` | Unified search endpoint with `q`, `source`, `region`, `time`, `safe`, `start`, `limit`, `nocache` | `200` |
| `/serpapi` | `GET` | Direct SerpApi search endpoint | `200` |
| `/api/meta` | `GET` | Returns supported engines, regions, time ranges, safe search options, and `serpapiConfigured` boolean | `200` |
| `/api/cache` | `GET` | Returns `{ size, maxEntries, ttlMs, hits, misses, evictions }` | `200` |
| `/api/cache` | `DELETE` | Clears cache and returns `{ cleared }` | `200` |
| `/health` | `GET` | Health probe with `serpapiConfigured` flag and cache stats | `200` |

### Error Status Mapping
- `400` — Invalid or missing query/filter parameter (`AppError`)
- `429` — Rate limit exceeded (`createRateLimiter`)
- `500` — Missing `SERPAPI_API_KEY` or unexpected internal failure
- `502` — Upstream SerpApi error payload or transport failure
- `503` — DuckDuckGo automated verification challenge encountered (`AppError`)

---

## 6. Security & Scalability Trade-Offs

| Area | Current Design | Production Scaling Path |
| --- | --- | --- |
| **Caching** | Process-local `Map` (`TtlCache`, max `200` entries) | Replace with Redis (`GET`/`SET EX`) for shared multi-instance caching |
| **Rate Limiting** | Process-local IP buckets (`60 req/min`) | Use Redis sliding-window / token-bucket limiter and configure `app.set('trust proxy', 1)` behind a load balancer |
| **Browser Scraping** | Launches/closes Chromium per `duckduckgo` request | Maintain a bounded browser context pool or dedicated worker queue to amortize browser startup |
| **Secrets** | Loaded from `.env` via Node's native `process.loadEnvFile()` | Inject `SERPAPI_API_KEY` via platform secret manager / environment variables |
