# DuckDuckGo Search Studio

[![CI](https://github.com/shobhitkmr1/duckduckgo-search-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/shobhitkmr1/duckduckgo-search-studio/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12.0-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white)
![Puppeteer](https://img.shields.io/badge/Puppeteer-26.x-40B5A4?logo=puppeteer&logoColor=white)
![License](https://img.shields.io/badge/License-ISC-blue)

A full-stack DuckDuckGo search platform powered by **Express 5**, **SerpApi**, and **Puppeteer 26**—featuring a responsive dark/light Web UI, a cached and rate-limited REST API with automatic challenge fallback, and scriptable/interactive CLI tools.

<img src="serpapi.png" alt="SerpApi DuckDuckGo Search Studio banner" width="720">

---

## Key Features

- **Multi-Engine Search & Auto Fallback**: Query via **SerpApi** (`axios`), direct **DuckDuckGo Browser** scraping (`puppeteer`), or **Auto Fallback** (attempts direct Puppeteer scraping and falls back to SerpApi on verification challenge `503`).
- **Precision Search Filters**: Region localization (`kl`), preset time filters (`d`, `w`, `m`, `y`), custom date intervals (`YYYY-MM-DD..YYYY-MM-DD`), Safe Search (`1` strict, `-1` moderate, `-2` off), and result limits (`1–50`).
- **Offset Pagination & Rich Metadata**: `Previous` / `Next` pagination backed by `serpapi_pagination`, favicons, nested sitelinks, and clickable related search chips.
- **Performance & Protection**: Bounded in-memory LRU + TTL cache (`TtlCache`), per-IP fixed-window rate limiting (`X-RateLimit-*` headers + HTTP `429`), and strict Chromium cleanup.
- **Modern Search Web UI**: Dark/light theme toggle, URL state synchronization, `AbortController` request cancellation, recent history, cache metrics/clear/bypass controls, and JSON/CSV export.
- **Dual CLI Modes**: Flag-driven batch CLI (`serpapi.js`) supporting `text`, `json`, `csv`, and `markdown` outputs, plus an interactive search REPL (`user_input.js`).

---

## Architecture Overview

See [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) for the complete system design, sequence diagrams, API contracts, security model, and scaling trade-offs.

```mermaid
flowchart LR
    Clients["Web UI / REST API / CLI"] --> Express["Express 5 + Rate Limiter (duckduckgo.js)"]
    Express --> Core["Validation + executeSearch (src/search.js)"]
    Core <--> Cache["LRU + TTL Cache (src/cache.js)"]
    Core --> SerpApi["SerpApi JSON API (axios)"]
    Core --> Puppeteer["Chromium Scraper (puppeteer)"]
```

---

## Project Structure

```text
duckduckgo-search-studio/
├── docs/
│   └── SYSTEM_DESIGN.md      # Full architecture, sequence flows, and scaling notes
├── public/
│   ├── index.html            # Search Studio web shell
│   ├── styles.css            # Dark/light responsive styling
│   └── app.js                # Client state, URL sync, XSS-safe DOM rendering
├── src/
│   ├── search.js             # Validation, orchestration, SerpApi & Puppeteer adapters
│   ├── cache.js              # Bounded LRU + TTL cache
│   └── rateLimit.js          # Fixed-window per-IP rate limiting middleware
├── test/
│   └── search.test.js        # Unit & Express integration test suite (node:test)
├── .github/
│   ├── workflows/ci.yml      # GitHub Actions CI (Node 22 & 24)
│   └── ISSUE_TEMPLATE/       # Bug report & feature request templates
├── duckduckgo.js             # Express 5 server & API entry point
├── serpapi.js                # Batch CLI with flags & multi-format output
├── user_input.js             # Interactive REPL CLI
├── index.js                  # Package entry point exporting public modules
├── .env.example              # Environment variable template
└── package.json
```

---

## Getting Started

### Prerequisites

- **Node.js** `>= 22.12.0` (uses native `process.loadEnvFile()`, `node:test`, `node:util` `parseArgs`, and `node:readline/promises`)
- A **SerpApi API key** (`SERPAPI_API_KEY`) for SerpApi queries and `auto` fallback

### Installation

```bash
git clone https://github.com/shobhitkmr1/duckduckgo-search-studio.git
cd duckduckgo-search-studio
npm install
```

Create a `.env` file from the example template:

```bash
cp .env.example .env
```

Update `.env`:

```env
SERPAPI_API_KEY=your_serpapi_api_key_here
PORT=3000
PUPPETEER_HEADLESS=true
```

---

## Usage

### 1. Start the Web App & REST API

```bash
npm start
```

Open `http://localhost:3000/` in your browser to launch **DuckDuckGo Search Studio**.

#### REST API Endpoints

- `GET /health` — Health status, SerpApi configuration status, and cache statistics
- `GET /api/meta` — Available engines, regions, time ranges, and safe search levels
- `GET /api/search?q=<query>&source=serpapi|auto|duckduckgo&region=us-en&time=w&safe=-1&start=0&limit=10&nocache=1`
- `GET /serpapi?q=<query>` — Direct SerpApi JSON search
- `GET /api/cache` / `DELETE /api/cache` — Inspect or clear the TTL cache
- `GET /?q=<query>` — Serves the Web UI for HTML requests (`Accept: text/html`) or JSON search results for API clients

### 2. Batch CLI (`serpapi.js`)

```bash
# Default search ("pc games")
npm run search

# Filtered search with JSON/CSV/Markdown output
node serpapi.js "rust lang" --region us-en --time w --safe 1 --start 0 --limit 10 --format json
node serpapi.js "node.js 24" --format csv
node serpapi.js "puppeteer" --source auto --format markdown
```

Run `node serpapi.js --help` to view all supported CLI flags.

### 3. Interactive Search REPL (`user_input.js`)

```bash
npm run search:interactive
```

Supported interactive commands:
- `<query>` — Execute a search using current filters
- `/region <code>|all` — Set region (e.g., `us-en`, `uk-en`, `in-en`)
- `/time <d|w|m|y|all>` — Set time filter
- `/safe <1|-1|-2>` — Set safe search (`1` strict, `-1` moderate, `-2` off)
- `/source <serpapi|auto|duckduckgo>` — Switch engine
- `/format <text|json|csv|markdown>` — Change output format
- `/next` / `/prev` — Paginate through results
- `/help` / `/exit` — Show settings or quit

---

## Testing

Run the automated unit and HTTP integration suite (Node built-in test runner):

```bash
npm test
```

---

## Contributing & License

Contributions are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.  
Licensed under the [ISC License](LICENSE).
