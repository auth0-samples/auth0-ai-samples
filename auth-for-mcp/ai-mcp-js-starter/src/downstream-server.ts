import { loadDownstreamConfig } from "./config.js";
import { createDownstreamServer } from "./downstream-api.js";

const config = loadDownstreamConfig();
// A local demo: listen on the loopback interface only.
createDownstreamServer(config).listen(config.port, "127.0.0.1", () => {
  console.log(`Downstream API listening on 127.0.0.1:${config.port}`);
});
