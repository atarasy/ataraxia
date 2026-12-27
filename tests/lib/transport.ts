export const BUN_VERSION = "1.4.5";

export function requireFixtureRun(): void {
  if (Bun.version !== BUN_VERSION) {
    throw new Error(`Run the probes with the pinned Bun ${BUN_VERSION} runtime`);
  }
  if (process.env.VALENCE_DISPOSABLE_FIXTURES !== "1") {
    throw new Error("Set VALENCE_DISPOSABLE_FIXTURES=1 for a disposable deployment with dedicated keys");
  }
}

export function probeTarget(name: string): string {
  const configured = process.env[name];
  if (!configured) throw new Error(`${name} is required`);
  return validateTarget(configured, name).href.replace(/\/+$/, "");
}

function validateTarget(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must identify a valid probe endpoint`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new Error(`${label} must use HTTPS or loopback HTTP without credentials, query or fragment`);
  }
  return url;
}

export type Probe = {
  status: number;
  body: unknown;
  text: string;
};

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 4_000;

export async function readProbeBody(response: Response, abort: () => void): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        abort();
        throw new Error("Probe response exceeds the decoded byte limit");
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
  chunks.push(decoder.decode());
  return chunks.join("");
}

export async function sendProbe(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Probe> {
  requireFixtureRun();
  const origin = validateTarget(base, "Probe endpoint");
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error("Probe request path must be relative to its configured endpoint");
  }
  const url = new URL(`${base}${path}`);
  const prefix = origin.pathname.replace(/\/+$/, "");
  if (url.origin !== origin.origin || !url.pathname.startsWith(`${prefix}/`) || url.hash) {
    throw new Error("Probe request leaves its configured endpoint");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: controller.signal,
    });
    const text = await readProbeBody(response, () => controller.abort());
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      // Text is also used for routes whose response is intentionally not JSON.
    }
    return { status: response.status, body: parsed, text };
  } finally {
    clearTimeout(timeout);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireObject(response: Probe, status: number, label: string) {
  if (response.status !== status || !isRecord(response.body)) {
    throw new Error(`${label}: expected status ${status} and a JSON object, got ${response.status}`);
  }
  return response.body;
}

export function segment(id: string): string {
  if (!id || id === "." || id === "..") throw new Error("Invalid path segment");
  return encodeURIComponent(id);
}
