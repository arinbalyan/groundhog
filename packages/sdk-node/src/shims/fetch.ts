import http = require("node:http");
import https = require("node:https");

interface FetchedResponse {
  status: number;
  statusText: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function abortError(): Error {
  return new DOMException("This operation was aborted", "AbortError");
}

function requestOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  signal: AbortSignal | null,
): Promise<FetchedResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            statusText: response.statusMessage ?? "",
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    if (signal) {
      const onAbort = () => request.destroy(abortError());
      signal.addEventListener("abort", onAbort, { once: true });
      request.on("close", () => signal.removeEventListener("abort", onAbort));
    }
    if (body) request.write(body);
    request.end();
  });
}

function toHeaders(source: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(source)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  return headers;
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function simulatedFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const request = new Request(input, init);
  let url = new URL(request.url);
  let method = request.method;
  let body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
  let redirected = false;

  for (let redirects = 0; ; redirects++) {
    const response = await requestOnce(url, method, Object.fromEntries(request.headers), body, request.signal);
    const location = response.headers.location;

    if (isRedirect(response.status) && location && request.redirect !== "manual") {
      if (request.redirect === "error") throw new TypeError("fetch failed: redirect mode is set to error");
      if (redirects >= 20) throw new TypeError("fetch failed: redirect count exceeded");
      const next = new URL(location, url);
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      url = next;
      redirected = true;
      continue;
    }

    const nullBody = response.status === 204 || response.status === 205 || response.status === 304 || method === "HEAD";
    const result = new Response(nullBody ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: toHeaders(response.headers),
    });
    Object.defineProperty(result, "url", { value: url.toString() });
    Object.defineProperty(result, "redirected", { value: redirected });
    return result;
  }
}

export function installFetch(): void {
  globalThis.fetch = simulatedFetch as typeof fetch;
}
