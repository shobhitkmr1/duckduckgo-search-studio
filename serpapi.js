const { parseArgs } = require("node:util");
const {
  executeSearch,
  formatSearchOutput,
  loadEnv,
} = require("./src/search");

loadEnv();

const HELP_TEXT = `Usage: node serpapi.js [query] [options]

Options:
  -q, --query <text>       Search query (default: "pc games")
  -s, --source <mode>      serpapi | auto | duckduckgo (default: serpapi)
  -r, --region <code>      Region/language code, e.g. us-en, uk-en, in-en
  -t, --time <range>       d (day), w (week), m (month), y (year), or YYYY-MM-DD..YYYY-MM-DD
      --safe <level>       1 (strict), -1 (moderate, default), -2 (off)
      --start <offset>     Pagination result offset (default: 0)
  -l, --limit <count>      Max results to display (1-50)
  -f, --format <fmt>       text (default) | json | csv | markdown
  -h, --help               Show this help message
`;

/**
 * Parses CLI flags for serpapi.js.
 *
 * @param {string[]} argv
 */
function parseCliArgs(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      query: { type: "string", short: "q" },
      source: { type: "string", short: "s", default: "serpapi" },
      region: { type: "string", short: "r", default: "" },
      time: { type: "string", short: "t", default: "" },
      safe: { type: "string", default: "-1" },
      start: { type: "string", default: "0" },
      limit: { type: "string", short: "l" },
      format: { type: "string", short: "f", default: "text" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const query =
    (values.query ?? positionals.join(" ")).trim() || "pc games";

  return {
    help: values.help,
    query,
    format: values.format,
    options: {
      source: values.source,
      region: values.region,
      timeRange: values.time,
      safeSearch: values.safe,
      start: values.start,
      limit: values.limit,
    },
  };
}

async function main() {
  const parsed = parseCliArgs();
  if (parsed.help) {
    console.log(HELP_TEXT);
    return;
  }

  const payload = await executeSearch(parsed.query, parsed.options);
  console.log(formatSearchOutput(payload, parsed.format));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Search failed: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseCliArgs };
