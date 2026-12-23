import { createServer } from "node:http";
import { loadMcpServerConfig } from "./config.js";
import { createMcpApp } from "./mcp-app.js";

const config = loadMcpServerConfig();
const app = createMcpApp(config);
// A local demo: listen on the loopback interface only. The starter also accepts every request without a token.
createServer((req, res) => void app(req, res)).listen(config.port, "127.0.0.1", () => {
  console.log(`MCP server listening on 127.0.0.1:${config.port}`);
});
