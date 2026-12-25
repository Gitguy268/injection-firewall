#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadGuard } from "./guard.js";
import { modelDir } from "./model.js";
import { proxy } from "./proxy.js";

const USAGE = `Usage:
  injection-firewall -- <command> [args...]                 put it in front of a local MCP server
  injection-firewall <url> [--header "Name: value"]...      put it in front of a remote MCP server (HTTP)`;

const maxBufferSize = 64 * 2 ** 20; // the SDK stops at 10 MB, and a page with screenshots can pass that
const log = (line) => console.error(`[injection-firewall] ${line}`); // stdout belongs to MCP
const fail = (line) => { console.error(line); process.exit(2); };

function upstream(argv) {
  const split = argv.indexOf("--");
  let own;
  try {
    own = parseArgs({ args: split < 0 ? argv : argv.slice(0, split), allowPositionals: true, options: { header: { type: "string", multiple: true }, help: { type: "boolean", short: "h" } } });
  } catch (e) {
    fail(`${e.message}\n\n${USAGE}`);
  }
  if (own.values.help) { console.log(USAGE); process.exit(0); }
  const [command, ...args] = split < 0 ? [] : argv.slice(split + 1);
  if (command && !own.positionals.length && !own.values.header) return new StdioClientTransport({ command, args, env: process.env, stderr: "inherit", maxBufferSize });
  const [url, ...rest] = own.positionals;
  if (command || rest.length || !/^https?:\/\//.test(url ?? "") || !URL.canParse(url)) fail(USAGE);
  const headers = new Headers();
  for (const h of own.values.header ?? []) {
    const at = h.indexOf(":");
    if (at < 1) fail(`--header needs "Name: value"\n\n${USAGE}`);
    headers.append(h.slice(0, at).trim(), h.slice(at + 1).trim());
  }
  return new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
}

// Loaded in the background: the MCP handshake never waits for the download. After a failure the next message tries again.
let guard;
const getGuard = () => (guard ??= modelDir().then(loadGuard).catch((e) => { guard = undefined; throw e; }));

const transport = upstream(process.argv.slice(2));
getGuard().catch((e) => log(`the model is not available yet: ${e.message}`));
proxy(transport, getGuard, log, maxBufferSize).catch((e) => { log(e.message); process.exit(1); });
