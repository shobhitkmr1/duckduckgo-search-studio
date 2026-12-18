(() => {
  const HISTORY_KEY = "ddg_search_history_v1";
  const THEME_KEY = "ddg_theme_v1";

  const form = document.getElementById("search-form");
  const queryInput = document.getElementById("query-input");
  const clearQueryBtn = document.getElementById("clear-query-btn");
  const sourceSelect = document.getElementById("source-select");
  const regionSelect = document.getElementById("region-select");
  const timeSelect = document.getElementById("time-select");
  const safeSelect = document.getElementById("safe-select");
  const limitSelect = document.getElementById("limit-select");
  const customDateRow = document.getElementById("custom-date-row");
  const dateFromInput = document.getElementById("date-from");
  const dateToInput = document.getElementById("date-to");
  const applyDateBtn = document.getElementById("apply-date-btn");
  const refreshBtn = document.getElementById("refresh-btn");
  const resetFiltersBtn = document.getElementById("reset-filters-btn");
  const themeToggle = document.getElementById("theme-toggle");
  const cacheStatsBtn = document.getElementById("cache-stats-btn");
  const cacheBadge = document.getElementById("cache-badge");
  const clearCacheBtn = document.getElementById("clear-cache-btn");
  const statusBar = document.getElementById("status-bar");
  const statusSummary = document.getElementById("status-summary");
  const noticeBanner = document.getElementById("notice-banner");
  const resultsContainer = document.getElementById("results-container");
  const relatedSection = document.getElementById("related-section");
  const relatedChips = document.getElementById("related-chips");
  const paginationBar = document.getElementById("pagination-bar");
  const prevPageBtn = document.getElementById("prev-page-btn");
  const nextPageBtn = document.getElementById("next-page-btn");
  const pageIndicator = document.getElementById("page-indicator");
  const historyBar = document.getElementById("history-bar");
  const historyChips = document.getElementById("history-chips");
  const clearHistoryBtn = document.getElementById("clear-history-btn");
  const exportJsonBtn = document.getElementById("export-json-btn");
  const exportCsvBtn = document.getElementById("export-csv-btn");

  let activeController = null;
  let lastPayload = null;
  let currentStart = 0;

  function safeHref(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === "http:" || parsed.protocol === "https:"
        ? parsed.href
        : null;
    } catch {
      return null;
    }
  }

  function applyTheme(theme) {
    const chosen = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", chosen);
    localStorage.setItem(THEME_KEY, chosen);
    themeToggle.textContent = chosen === "dark" ? "Light Mode" : "Dark Mode";
  }

  function getHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveHistory(query) {
    const clean = query.trim();
    if (!clean) return;
    const next = [clean, ...getHistory().filter((q) => q !== clean)].slice(0, 8);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    renderHistory();
  }

  function renderHistory() {
    const items = getHistory();
    historyChips.replaceChildren();
    if (items.length === 0) {
      historyBar.hidden = true;
      return;
    }
    historyBar.hidden = false;
    for (const q of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = q;
      btn.addEventListener("click", () => {
        queryInput.value = q;
        toggleClearBtn();
        runSearch({ start: 0 });
      });
      historyChips.appendChild(btn);
    }
  }

  function toggleClearBtn() {
    clearQueryBtn.hidden = !queryInput.value.trim();
  }

  function populateSelect(select, options, extraOptions = []) {
    select.replaceChildren();
    for (const opt of [...options, ...extraOptions]) {
      const el = document.createElement("option");
      el.value = opt.value;
      el.textContent = opt.label;
      select.appendChild(el);
    }
  }

  function getEffectiveTimeRange() {
    if (timeSelect.value === "custom") {
      if (dateFromInput.value && dateToInput.value) {
        return `${dateFromInput.value}..${dateToInput.value}`;
      }
      return "";
    }
    return timeSelect.value;
  }

  function syncUrlFromState(query, start) {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (sourceSelect.value && sourceSelect.value !== "serpapi") {
      params.set("source", sourceSelect.value);
    }
    if (regionSelect.value) params.set("region", regionSelect.value);
    const timeVal = getEffectiveTimeRange();
    if (timeVal) params.set("time", timeVal);
    if (safeSelect.value && safeSelect.value !== "-1") {
      params.set("safe", safeSelect.value);
    }
    if (limitSelect.value) params.set("limit", limitSelect.value);
    if (start > 0) params.set("start", String(start));

    const qs = params.toString();
    const targetUrl = qs ? `/?${qs}` : "/";
    window.history.replaceState(null, "", targetUrl);
  }

  function readStateFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q") || "";
    queryInput.value = q;
    toggleClearBtn();

    if (params.get("source")) sourceSelect.value = params.get("source");
    if (params.get("region")) regionSelect.value = params.get("region");
    if (params.get("safe")) safeSelect.value = params.get("safe");
    if (params.get("limit")) limitSelect.value = params.get("limit");

    const timeParam = params.get("time") || "";
    if (timeParam.includes("..")) {
      timeSelect.value = "custom";
      const [from, to] = timeParam.split("..");
      dateFromInput.value = from || "";
      dateToInput.value = to || "";
      customDateRow.hidden = false;
    } else if (timeParam) {
      timeSelect.value = timeParam;
    }

    const startNum = Number(params.get("start") || 0);
    currentStart = Number.isInteger(startNum) && startNum >= 0 ? startNum : 0;
    return q;
  }

  async function refreshCacheBadge() {
    try {
      const res = await fetch("/api/cache");
      if (!res.ok) return;
      const stats = await res.json();
      cacheBadge.textContent = `${stats.size} entries (${stats.hits} hits)`;
    } catch {
      // Ignore background stats failure.
    }
  }

  function showLoading() {
    noticeBanner.hidden = true;
    relatedSection.hidden = true;
    paginationBar.hidden = true;
    resultsContainer.replaceChildren();
    for (let i = 0; i < 4; i += 1) {
      const skel = document.createElement("div");
      skel.className = "skeleton-card";
      resultsContainer.appendChild(skel);
    }
  }

  function showNotice(message, { showSerpFallback = false } = {}) {
    noticeBanner.replaceChildren();
    const text = document.createElement("span");
    text.textContent = message;
    noticeBanner.appendChild(text);

    if (showSerpFallback) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn btn-secondary btn-sm";
      retryBtn.textContent = "Retry with SerpApi";
      retryBtn.addEventListener("click", () => {
        sourceSelect.value = "serpapi";
        runSearch({ start: 0 });
      });
      noticeBanner.appendChild(retryBtn);
    }

    noticeBanner.hidden = false;
  }

  function renderStatus(payload) {
    statusSummary.replaceChildren();
    const countSpan = document.createElement("span");
    countSpan.textContent = `${payload.count} results for "${payload.query}"`;
    statusSummary.appendChild(countSpan);

    const sourceBadge = document.createElement("span");
    sourceBadge.className = "badge";
    sourceBadge.textContent = payload.fallbackFrom
      ? `Auto -> ${payload.source}`
      : `Source: ${payload.source}`;
    statusSummary.appendChild(sourceBadge);

    const cacheTag = document.createElement("span");
    cacheTag.className = `badge ${payload.cached ? "badge-ok" : ""}`;
    cacheTag.textContent = payload.cached
      ? "Cached"
      : `Live (${payload.elapsedMs ?? 0}ms)`;
    statusSummary.appendChild(cacheTag);

    if (payload.fallbackFrom) {
      const fbBadge = document.createElement("span");
      fbBadge.className = "badge badge-warn";
      fbBadge.textContent = "DuckDuckGo challenged -> fell back to SerpApi";
      statusSummary.appendChild(fbBadge);
    }

    statusBar.hidden = false;
  }

  function renderResults(payload) {
    resultsContainer.replaceChildren();
    renderStatus(payload);

    if (!payload.results || payload.results.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-hero";
      const h = document.createElement("h2");
      h.textContent = "No results found";
      const p = document.createElement("p");
      p.textContent = "Try adjusting your query or clearing region/date filters.";
      empty.append(h, p);
      resultsContainer.appendChild(empty);
    } else {
      for (const item of payload.results) {
        const card = document.createElement("article");
        card.className = "result-card";

        const meta = document.createElement("div");
        meta.className = "result-meta";

        const pos = document.createElement("span");
        pos.className = "result-pos";
        pos.textContent = `#${item.position ?? ""}`;
        meta.appendChild(pos);

        const faviconHref = item.favicon ? safeHref(item.favicon) : null;
        if (faviconHref) {
          const img = document.createElement("img");
          img.className = "result-favicon";
          img.src = faviconHref;
          img.alt = "";
          img.loading = "lazy";
          img.addEventListener("error", () => img.remove());
          meta.appendChild(img);
        }

        const urlText = document.createElement("span");
        urlText.className = "result-url-text";
        urlText.textContent = item.url || "";
        meta.appendChild(urlText);
        card.appendChild(meta);

        const linkHref = safeHref(item.url);
        if (linkHref) {
          const titleLink = document.createElement("a");
          titleLink.className = "result-title";
          titleLink.href = linkHref;
          titleLink.target = "_blank";
          titleLink.rel = "noopener noreferrer";
          titleLink.textContent = item.title || linkHref;
          card.appendChild(titleLink);
        } else {
          const titleSpan = document.createElement("div");
          titleSpan.className = "result-title";
          titleSpan.textContent = item.title || "(untitled)";
          card.appendChild(titleSpan);
        }

        if (item.snippet) {
          const snippet = document.createElement("p");
          snippet.className = "result-snippet";
          snippet.textContent = item.snippet;
          card.appendChild(snippet);
        }

        if (Array.isArray(item.sitelinks) && item.sitelinks.length > 0) {
          const grid = document.createElement("div");
          grid.className = "sitelinks-grid";
          for (const sl of item.sitelinks.slice(0, 6)) {
            const slHref = safeHref(sl.url);
            if (!slHref) continue;
            const box = document.createElement("div");
            box.className = "sitelink-item";
            const a = document.createElement("a");
            a.href = slHref;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.textContent = sl.title || slHref;
            box.appendChild(a);
            if (sl.snippet) {
              const p = document.createElement("p");
              p.textContent = sl.snippet;
              box.appendChild(p);
            }
            grid.appendChild(box);
          }
          if (grid.childElementCount > 0) {
            card.appendChild(grid);
          }
        }

        resultsContainer.appendChild(card);
      }
    }

    relatedChips.replaceChildren();
    if (Array.isArray(payload.relatedSearches) && payload.relatedSearches.length > 0) {
      for (const rel of payload.relatedSearches) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip";
        chip.textContent = rel.query;
        chip.addEventListener("click", () => {
          queryInput.value = rel.query;
          toggleClearBtn();
          runSearch({ start: 0 });
        });
        relatedChips.appendChild(chip);
      }
      relatedSection.hidden = false;
    } else {
      relatedSection.hidden = true;
    }

    const pagination = payload.pagination || {};
    if (pagination.hasPrev || pagination.hasNext) {
      prevPageBtn.disabled = !pagination.hasPrev;
      nextPageBtn.disabled = !pagination.hasNext;
      pageIndicator.textContent = `Offset ${pagination.start ?? 0} (${payload.count} shown)`;
      paginationBar.hidden = false;
    } else {
      paginationBar.hidden = true;
    }
  }

  async function runSearch({ start = 0, nocache = false } = {}) {
    const query = queryInput.value.trim();
    if (!query) return;

    currentStart = start;
    syncUrlFromState(query, start);
    saveHistory(query);

    if (activeController) {
      activeController.abort();
    }
    activeController = new AbortController();
    showLoading();

    const params = new URLSearchParams({
      q: query,
      source: sourceSelect.value || "serpapi",
      safe: safeSelect.value || "-1",
      start: String(start),
    });
    if (regionSelect.value) params.set("region", regionSelect.value);
    const timeVal = getEffectiveTimeRange();
    if (timeVal) params.set("time", timeVal);
    if (limitSelect.value) params.set("limit", limitSelect.value);
    if (nocache) params.set("nocache", "1");

    try {
      const res = await fetch(`/api/search?${params.toString()}`, {
        signal: activeController.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        resultsContainer.replaceChildren();
        statusBar.hidden = true;
        showNotice(data.error || `Request failed (${res.status})`, {
          showSerpFallback: res.status === 503,
        });
        return;
      }
      lastPayload = data;
      noticeBanner.hidden = true;
      renderResults(data);
      refreshCacheBadge();
    } catch (err) {
      if (err.name === "AbortError") return;
      resultsContainer.replaceChildren();
      statusBar.hidden = true;
      showNotice(`Network error: ${err.message}`);
    }
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function csvEscape(val) {
    const str = String(val ?? "");
    return /[",\r\n]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
  }

  async function init() {
    applyTheme(localStorage.getItem(THEME_KEY) || "dark");
    renderHistory();

    try {
      const metaRes = await fetch("/api/meta");
      if (metaRes.ok) {
        const meta = await metaRes.json();
        populateSelect(sourceSelect, meta.sources);
        populateSelect(regionSelect, meta.regions);
        populateSelect(timeSelect, meta.timeRanges, [
          { value: "custom", label: "Custom range..." },
        ]);
        populateSelect(safeSelect, meta.safeSearch);
      }
    } catch {
      // Fallback handled if meta unavailable.
    }

    const initialQuery = readStateFromUrl();
    refreshCacheBadge();
    if (initialQuery) {
      runSearch({ start: currentStart });
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    runSearch({ start: 0 });
  });

  queryInput.addEventListener("input", toggleClearBtn);

  clearQueryBtn.addEventListener("click", () => {
    queryInput.value = "";
    toggleClearBtn();
    queryInput.focus();
  });

  timeSelect.addEventListener("change", () => {
    const isCustom = timeSelect.value === "custom";
    customDateRow.hidden = !isCustom;
    if (!isCustom && queryInput.value.trim()) {
      runSearch({ start: 0 });
    }
  });

  applyDateBtn.addEventListener("click", () => {
    if (!dateFromInput.value || !dateToInput.value) {
      showNotice("Please select both a start and end date.");
      return;
    }
    if (queryInput.value.trim()) {
      runSearch({ start: 0 });
    }
  });

  for (const el of [sourceSelect, regionSelect, safeSelect, limitSelect]) {
    el.addEventListener("change", () => {
      if (queryInput.value.trim()) {
        runSearch({ start: 0 });
      }
    });
  }

  refreshBtn.addEventListener("click", () => {
    if (queryInput.value.trim()) {
      runSearch({ start: currentStart, nocache: true });
    }
  });

  resetFiltersBtn.addEventListener("click", () => {
    sourceSelect.value = "serpapi";
    regionSelect.value = "";
    timeSelect.value = "";
    safeSelect.value = "-1";
    limitSelect.value = "";
    dateFromInput.value = "";
    dateToInput.value = "";
    customDateRow.hidden = true;
    if (queryInput.value.trim()) {
      runSearch({ start: 0 });
    } else {
      syncUrlFromState("", 0);
    }
  });

  prevPageBtn.addEventListener("click", () => {
    if (lastPayload?.pagination?.hasPrev) {
      runSearch({ start: lastPayload.pagination.prevStart ?? 0 });
    }
  });

  nextPageBtn.addEventListener("click", () => {
    if (lastPayload?.pagination?.hasNext) {
      runSearch({ start: lastPayload.pagination.nextStart });
    }
  });

  clearHistoryBtn.addEventListener("click", () => {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
  });

  clearCacheBtn.addEventListener("click", async () => {
    await fetch("/api/cache", { method: "DELETE" });
    refreshCacheBadge();
  });

  cacheStatsBtn.addEventListener("click", refreshCacheBadge);

  themeToggle.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark");
  });

  exportJsonBtn.addEventListener("click", () => {
    if (!lastPayload) return;
    downloadFile(
      "search-results.json",
      JSON.stringify(lastPayload, null, 2),
      "application/json"
    );
  });

  exportCsvBtn.addEventListener("click", () => {
    if (!lastPayload?.results) return;
    const rows = [
      "position,title,url,snippet",
      ...lastPayload.results.map((r, i) =>
        [
          csvEscape(r.position ?? i + 1),
          csvEscape(r.title),
          csvEscape(r.url),
          csvEscape(r.snippet),
        ].join(",")
      ),
    ];
    downloadFile("search-results.csv", rows.join("\n"), "text/csv");
  });

  for (const chip of document.querySelectorAll(".starter-chip")) {
    chip.addEventListener("click", () => {
      queryInput.value = chip.dataset.query || "";
      toggleClearBtn();
      runSearch({ start: 0 });
    });
  }

  document.addEventListener("keydown", (e) => {
    if (
      e.key === "/" &&
      document.activeElement !== queryInput &&
      !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault();
      queryInput.focus();
    } else if (e.key === "Escape" && document.activeElement === queryInput) {
      queryInput.blur();
    }
  });

  init();
})();
