// By hand, needs obscura: node test/obscura.mjs <url>...   Shows what an agent gets from each page.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const client = new Client({ name: "check", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("../src/cli.js", import.meta.url).pathname, "--", "obscura", "mcp"], env: process.env, maxBufferSize: 64 * 2 ** 20 }));
for (const url of process.argv.slice(2)) {
  console.log(url);
  for (const [name, args] of [["browser_navigate", { url }], ["browser_evaluate", { expression: "document.documentElement.outerHTML" }]]) {
    const t = performance.now();
    const r = await client.callTool({ name, arguments: args }).catch((e) => ({ content: [{ type: "text", text: `ERROR ${e.message}` }] }));
    const s = JSON.stringify(r);
    if (s.length < 1000) console.log(`  ${s}`);
    console.log(`  ${name} ${s.length} chars ${Math.round(performance.now() - t)} ms, removed ${s.split("removed by injection-firewall").length - 1}${s.includes("attacker.example") ? " LEAK" : ""}${s.includes("ERROR") ? ` ${s.slice(0, 200)}` : ""}`);
  }
}
await client.close();
