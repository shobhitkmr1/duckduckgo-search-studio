const readline = require("node:readline/promises");
const { stdin: input, stdout: output } = require("node:process");
const {
  executeSearch,
  formatSearchOutput,
  loadEnv,
} = require("./src/search");

loadEnv();

const HELP_TEXT = `Interactive Commands:
  <query>                 Run a search with active filters
  /next                   Fetch the next page of results
  /prev                   Fetch the previous page of results
  /region <code>|all      Set region filter (e.g. us-en, uk-en, in-en)
  /time <d|w|m|y|all>     Set time filter
  /safe <1|-1|-2>         Set safe search (1=strict, -1=moderate, -2=off)
  /source <mode>          serpapi | auto | duckduckgo
  /format <fmt>           text | json | csv | markdown
  /help                   Show active settings and commands
  /exit                   Quit`;

const FILTER_SETTERS = {
  "/region": { field: "region", label: "Region", defaultVal: "", allowAll: true },
  "/time": { field: "timeRange", label: "Time range", defaultVal: "", allowAll: true },
  "/safe": { field: "safeSearch", label: "Safe search", defaultVal: "-1", allowAll: false },
  "/source": { field: "source", label: "Source", defaultVal: "serpapi", allowAll: false },
};

async function runInteractivePrompt({ rl, searchFn = executeSearch } = {}) {
  const ownRl = !rl;
  const iface = rl ?? readline.createInterface({ input, output });

  const state = {
    source: "serpapi",
    region: "",
    timeRange: "",
    safeSearch: "-1",
    format: "text",
    lastQuery: null,
    lastPayload: null,
  };

  async function performSearch(query, start = 0) {
    try {
      const payload = await searchFn(query, {
        source: state.source,
        region: state.region,
        timeRange: state.timeRange,
        safeSearch: state.safeSearch,
        start,
      });
      state.lastQuery = query;
      state.lastPayload = payload;
      console.log(formatSearchOutput(payload, state.format));
      if (payload.pagination?.hasNext) {
        console.log(
          `\n[Page offset: ${payload.pagination.start} | Next offset: ${payload.pagination.nextStart} — type /next]`
        );
      }
    } catch (err) {
      console.error(`Search failed: ${err.message}`);
    }
  }

  async function handleCommand(line) {
    const [cmd, arg = ""] = line.split(/\s+/, 2);
    if (cmd === "/help") {
      console.log(HELP_TEXT);
      console.log(
        `Current: source=${state.source}, region=${state.region || "all"}, time=${state.timeRange || "all"}, safe=${state.safeSearch}, format=${state.format}`
      );
      return;
    }
    if (cmd === "/next") {
      if (!state.lastQuery || !state.lastPayload?.pagination?.hasNext) {
        console.log("No next page available.");
        return;
      }
      await performSearch(state.lastQuery, state.lastPayload.pagination.nextStart);
      return;
    }
    if (cmd === "/prev") {
      if (!state.lastQuery || !state.lastPayload?.pagination?.hasPrev) {
        console.log("No previous page available.");
        return;
      }
      await performSearch(state.lastQuery, state.lastPayload.pagination.prevStart ?? 0);
      return;
    }
    if (cmd === "/format") {
      state.format = arg || "text";
      console.log(`Format set to: ${state.format}`);
      if (state.lastPayload) {
        console.log(formatSearchOutput(state.lastPayload, state.format));
      }
      return;
    }
    const setter = FILTER_SETTERS[cmd];
    if (setter) {
      const value =
        setter.allowAll && arg === "all" ? "" : arg || setter.defaultVal;
      state[setter.field] = value;
      console.log(`${setter.label} set to: ${value || "all"}`);
      return;
    }
    console.log(`Unknown command "${cmd}". Type /help for options.`);
  }

  try {
    while (true) {
      let line;
      try {
        line = await iface.question("Enter a search query: ");
      } catch (err) {
        // Exit cleanly when piped stdin closes after processing earlier input.
        if (err.code === "ERR_USE_AFTER_CLOSE" || err.name === "AbortError") {
          break;
        }
        throw err;
      }

      const trimmed = line.trim();
      if (!trimmed || trimmed === "/exit" || trimmed === "/quit") {
        break;
      }
      if (trimmed.startsWith("/")) {
        await handleCommand(trimmed);
        continue;
      }
      await performSearch(trimmed, 0);
    }
  } finally {
    if (ownRl) {
      iface.close();
    }
  }
}

async function main() {
  await runInteractivePrompt();
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Search failed: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, runInteractivePrompt };
