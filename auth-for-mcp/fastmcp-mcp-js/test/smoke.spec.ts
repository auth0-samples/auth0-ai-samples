import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer as createNetServer } from "node:net";
import type { AddressInfo } from "node:net";
import type { FastMCP } from "fastmcp";
import type { Auth0Session } from "@auth0/ai-fastmcp";
import { setupServer } from "msw/node";
import { createAuth0Handlers, createTestKey, mintAccessToken, scopeMode } from "./support.js";
import type { TestKey } from "./support.js";

// Offline: the Auth0 tenant is replaced by MSW handlers and the server listens on loopback.

/** The platform `fetch`, captured before MSW patches the global one. The tests talk to the server through it. */
const socketFetch: typeof fetch = globalThis.fetch;

const DOMAIN = "tenant.example.com";
const AUDIENCE = "http://localhost:3001/mcp";

let key: TestKey;
let tenant: ReturnType<typeof createAuth0Handlers>;
let base: string;
let mcpUrl: string;
let server: FastMCP<Auth0Session>;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

const msw = setupServer();

beforeAll(async () => {
  key = await createTestKey();
  tenant = createAuth0Handlers({ key, domain: DOMAIN, scope: scopeMode.echo });
  msw.listen({
    onUnhandledRequest(request, print) {
      if (new URL(request.url).hostname === "127.0.0.1") return;
      print.error();
    },
  });
  // The handlers come from the shared test support, which may resolve its own copy of msw.
  msw.use(...(tenant.handlers as unknown as Parameters<typeof msw.use>));

  process.env.AUTH0_DOMAIN = DOMAIN;
  process.env.AUTH0_AUDIENCE = AUDIENCE;
  const { createServer } = await import("../src/server.js");
  const port = await freePort();
  const created = createServer();
  server = created.server;
  await server.start({
    transportType: "httpStream",
    httpStream: { port, host: "127.0.0.1", endpoint: created.endpoint, stateless: true },
  });
  base = `http://127.0.0.1:${port}`;
  mcpUrl = `${base}${created.endpoint}`;
});

afterAll(async () => {
  msw.close();
  await server.stop();
});

interface ToolResult {
  result?: { isError?: boolean; content: Array<{ text: string }> };
}

function callerToken(scope: string, extra: { aud?: string; claims?: Record<string, unknown> } = {}) {
  return mintAccessToken(key, {
    iss: tenant.issuer,
    aud: extra.aud ?? AUDIENCE,
    sub: "user|1",
    scope,
    claims: { azp: "client-a", ...extra.claims },
  });
}

function post(body: unknown, token?: string) {
  return socketFetch(mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
}

/** The last JSON message of a response that is plain JSON or a server-sent event stream. */
function messageOf(body: string): unknown {
  const events = [...body.matchAll(/^data: (.*)$/gm)].map((match) => match[1]!).filter((data) => data.trim() !== "");
  return JSON.parse(events.length > 0 ? events[events.length - 1]! : body);
}

function callTool(name: string, token?: string, args: Record<string, unknown> = {}) {
  return post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, token);
}

async function run(name: string, scope: string, args: Record<string, unknown> = {}, claims?: Record<string, unknown>) {
  const response = await callTool(name, await callerToken(scope, { claims }), args);
  expect(response.status).toBe(200);
  const body = messageOf(await response.text()) as ToolResult;
  return { text: body.result?.content[0]?.text ?? "", isError: body.result?.isError === true };
}

describe("example MCP server", () => {
  it("challenges a request without a token and serves the protected resource metadata", async () => {
    const challenge = await callTool("get_datetime");
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toMatch(/resource_metadata=/);

    const metadata = await socketFetch(`${base}/.well-known/oauth-protected-resource/mcp`);
    expect(metadata.status).toBe(200);
    const body = (await metadata.json()) as { resource?: string; authorization_servers?: string[] };
    expect(body.resource).toBe(AUDIENCE);
    expect(body.authorization_servers).toEqual([`https://${DOMAIN}/`]);
  });

  it("answers 401 for a token issued for another audience", async () => {
    const wrong = await callerToken("tool:whoami tool:greet", { aud: "http://localhost:3001/" });
    expect((await callTool("get_datetime", wrong)).status).toBe(401);
    const other = await callerToken("tool:whoami tool:greet", { aud: "https://other.example.com/mcp" });
    expect((await callTool("whoami", other)).status).toBe(401);
  });

  it("answers 401 for a token from another issuer", async () => {
    const token = await mintAccessToken(key, {
      iss: "https://other-tenant.example.com/",
      aud: AUDIENCE,
      sub: "user|1",
      scope: "tool:whoami",
    });
    expect((await callTool("whoami", token)).status).toBe(401);
  });

  it.each([
    ["whoami", "tool:whoami"],
    ["greet", "tool:greet"],
  ])("runs %s with its scope", async (tool, scope) => {
    const result = await run(tool, `openid ${scope}`);
    expect(result.isError).toBe(false);
    expect(result.text).toContain("user|1");
  });

  it.each([
    ["whoami", "tool:whoami", "tool:greet"],
    ["greet", "tool:greet", "tool:whoami"],
  ])("refuses %s without %s, even with another tool scope", async (tool, scope, other) => {
    const result = await run(tool, `openid ${other}`);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Missing/);
    const none = await run(tool, "openid");
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/Missing/);
  });

  it("runs get_datetime without any tool scope", async () => {
    const result = await run("get_datetime", "openid");
    expect(result.isError).toBe(false);
    expect(new Date(result.text).toISOString()).toBe(result.text);
  });

  it("returns the subject, client id and scopes from whoami, and no name or email", async () => {
    const result = await run("whoami", "openid tool:whoami", {}, {
      name: "Ada Lovelace",
      email: "ada@example.com",
      client_id: "client-a",
    });
    const body = JSON.parse(result.text) as { user: Record<string, unknown>; scopes: string[] };
    expect(body.user["sub"]).toBe("user|1");
    expect(body.user).not.toHaveProperty("name");
    expect(body.user).not.toHaveProperty("email");
    expect(body.scopes).toContain("tool:whoami");
    expect(result.text).not.toContain("ada@example.com");
  });
});
