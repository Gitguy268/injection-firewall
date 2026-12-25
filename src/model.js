// Downloads the Browser Guard injection model once and checks every file against a pinned hash.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const REVISION = "10f8c0e2218d9a8a38b76a6f221178eaac91e051";
const FOLDER = "injection_guard_v2";
const FILES = {
  "injection_guard.onnx": "016bfe1fa82f51a449d897cb29afd387187695f5bb240d7d8266d477cd75d104",
  "tokenizer.json": "6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30",
  "tokenizer_config.json": "798748eddd200c4e78c268c502e07ff9432444d48512b1d1aae153be83b06b7e",
  "guard.json": "088f85d4fdd469e6abaa10b4be1b477494a443639709847725efc8d6d780b8f0",
};

const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** Folder with the verified model files. INJECTION_FIREWALL_MODEL points at your own copy instead. */
export async function modelDir() {
  if (process.env.INJECTION_FIREWALL_MODEL) return process.env.INJECTION_FIREWALL_MODEL;
  const dir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "injection-firewall", REVISION.slice(0, 12));
  await mkdir(dir, { recursive: true });
  await Promise.all(Object.entries(FILES).map(async ([name, hash]) => {
    const path = join(dir, name);
    const ready = async () => sha256(await readFile(path).catch(() => "")) === hash;
    if (await ready()) return;
    const url = `https://huggingface.co/Lucasgitguy-co/browser-guard/resolve/${REVISION}/${FOLDER}/${name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`model download failed: ${res.status} for ${name}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (sha256(body) !== hash) throw new Error(`model download failed: wrong checksum for ${name}`);
    const tmp = `${path}.${process.pid}`; // two agents may start at the same time
    await writeFile(tmp, body);
    await rename(tmp, path).catch(async (e) => { // Windows refuses while the other one has the file open
      await rm(tmp, { force: true });
      if (!(await ready())) throw e;
    });
  }));
  return dir;
}
