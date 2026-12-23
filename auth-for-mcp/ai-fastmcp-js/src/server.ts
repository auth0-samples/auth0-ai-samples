import { loadAppConfig } from "./config.js";
import { createApp } from "./app.js";
import { createAuth } from "./auth.js";

const config = loadAppConfig();
const auth = createAuth(config);
const server = createApp(config, { auth });
await server.start({
  transportType: "httpStream",
  // A local demo: listen on the loopback interface only.
  httpStream: { endpoint: auth.endpoint, host: "127.0.0.1", port: config.port, stateless: true },
});
console.log(`MCP server listening on 127.0.0.1:${config.port} at ${auth.endpoint}`);
