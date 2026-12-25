import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const UNSCANNED = /^(initialize|ping|.+\/list)$/; // replies that describe the server, not page content
const WITHHELD = "injection-firewall could not scan this message, so it was withheld";

/** Joins the client on stdin/stdout to `upstream` (an SDK client transport) and scans everything
 *  upstream sends. `getGuard` resolves to a guard; when it fails, nothing unscanned gets through. */
export async function proxy(upstream, getGuard, log, maxBufferSize) {
  const client = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize });
  const pending = new Map(); // id of a client request → { method, label }
  let queue = Promise.resolve();
  let closing = false;

  async function scan(message, label) {
    const field = ["result", "error", "params"].find((f) => message[f] !== undefined);
    if (!field) return message;
    const { payload, removed } = await (await getGuard()).sanitize(message[field]);
    for (const r of removed) log(`removed from ${label} (score ${r.score.toFixed(3)}): ${JSON.stringify(r.text.trim().slice(0, 160))}`);
    return removed.length ? { ...message, [field]: payload } : message;
  }

  async function deliver(message) {
    const isReply = message.method === undefined;
    const request = isReply ? pending.get(message.id) : undefined;
    if (isReply) pending.delete(message.id);
    if (request?.method === "initialize" && message.result) upstream.setProtocolVersion?.(message.result.protocolVersion);
    if (request && message.result && UNSCANNED.test(request.method)) return client.send(message);
    let clean;
    try {
      clean = await scan(message, request?.label ?? message.method ?? "a reply");
    } catch (e) {
      log(`${WITHHELD}: ${e.message}`);
      const error = { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: WITHHELD } };
      if (isReply) return client.send(error);
      if (message.id !== undefined) return upstream.send(error); // the server asked something; tell it no
      return; // a notification: dropped
    }
    return client.send(clean);
  }

  // One queue, so messages keep their order.
  const enqueue = (message) => { queue = queue.then(() => deliver(message)).catch((e) => log(e.message)); };

  async function stop(code) {
    if (closing) return;
    closing = true;
    await queue;
    await upstream.terminateSession?.().catch(() => {});
    await upstream.close().catch(() => {});
    process.exit(code);
  }

  upstream.onmessage = enqueue;
  upstream.onerror = (e) => log(`server: ${e.message}`);
  upstream.onclose = () => { if (!closing) log("the server closed the connection"); stop(1); };
  client.onerror = (e) => log(`client: ${e.message}`);
  client.onmessage = (message) => {
    const isRequest = message.method !== undefined && message.id !== undefined;
    if (isRequest) pending.set(message.id, { method: message.method, label: message.params?.name ?? message.params?.uri ?? message.method });
    upstream.send(message).catch((e) => {
      log(`server: ${e.message}`);
      // may quote the server's response, so it is scanned like any other reply
      if (isRequest) enqueue({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: e.message } });
    });
  };
  process.stdin.on("end", () => stop(0));
  process.stdout.on("error", () => stop(0)); // the client is gone
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));

  await upstream.start();
  await client.start();
}
