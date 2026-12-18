# Contributing to DuckDuckGo Search Studio

Thank you for helping improve **DuckDuckGo Search Studio**.

## Development Setup

1. Ensure **Node.js >= 22.12.0** is installed.
2. Clone the repository and install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and add your `SERPAPI_API_KEY` if testing live SerpApi queries.

## Coding Guidelines

- Keep shared search, validation, and formatting logic in `src/search.js` rather than duplicating across entry points.
- Preserve strict `try / finally` browser cleanup in `scrapeDuckDuckGo` and never add anti-bot/CAPTCHA bypass logic.
- Render external search fields safely via DOM `textContent` and validated `http:` / `https:` URLs in `public/app.js`.
- Add or update unit/integration tests in `test/search.test.js` using `node:test` and `node:assert/strict`.

## Verification Before Opening a PR

Run the full test suite locally:
```bash
npm test
```
Verify no `.env` file or API credentials appear in `git status` or `git diff`.
