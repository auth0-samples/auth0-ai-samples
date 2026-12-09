import { createServer } from "node:http";
import { loadMcpServerConfig } from "./config.js";
import { createMcpApp } from "./mcp-app.js";

const config = loadMcpServerConfig();
const app = createMcpApp(config);
// The starter accepts every request without a token, so it listens on the loopback interface only.
createServer((req, res) => void app(req, res)).listen(config.port, "127.0.0.1", () => {
  console.log(`MCP server listening on 127.0.0.1:${config.port}`);
});
