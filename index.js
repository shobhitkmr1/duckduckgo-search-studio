const search = require("./src/search");
const { TtlCache } = require("./src/cache");
const { createRateLimiter } = require("./src/rateLimit");
const { createApp, startServer } = require("./duckduckgo");

if (require.main === module) {
  startServer();
}

module.exports = {
  ...search,
  TtlCache,
  createRateLimiter,
  createApp,
  startServer,
};
