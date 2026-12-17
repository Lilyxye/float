// Netlify Edge Function: generic same-origin proxy for relay stations
// that reject cross-origin browser requests (CORS), e.g. Sub2API sites.
//
// Put this file in your repo at:  netlify/edge-functions/relay-proxy.ts
//
// URL format:
//   /relay/<SECRET>/<api-host>/<path...>
//   e.g. /relay/<SECRET>/api.panshiapi.com/v1
//        -> https://api.panshiapi.com/v1
//   For a plain-http upstream, insert the scheme:
//        /relay/<SECRET>/http/<api-host>/<path...>
//
// <SECRET> must match the RELAY_SECRET environment variable set in the
// Netlify UI (scope must include Functions). Never commit the secret to
// the repo. Without the secret this proxy answers 404 to everyone, so
// it cannot be used as an open proxy by strangers.

type EnvGlobal = {
  Netlify?: { env?: { get?: (key: string) => string | undefined } };
  Deno?: { env?: { get?: (key: string) => string | undefined } };
};

function getSecret(): string | undefined {
  const g = globalThis as unknown as EnvGlobal;
  return g.Netlify?.env?.get?.("RELAY_SECRET") ?? g.Deno?.env?.get?.("RELAY_SECRET");
}

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      a >= 224
    );
  }
  return false;
}

function corsHeaders(request: Request): Headers {
  const headers = new Headers();
  headers.set(
    "access-control-allow-origin",
    request.headers.get("origin") ?? "*",
  );
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  headers.set(
    "access-control-allow-headers",
    request.headers.get("access-control-request-headers") ?? "*",
  );
  headers.set("access-control-max-age", "86400");
  headers.set("vary", "Origin");
  return headers;
}

export default async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  // parts = ["relay", "<SECRET>", "<api-host>", ...rest]

  const secret = getSecret();
  if (parts[0] !== "relay" || !secret || parts[1] !== secret) {
    return new Response("Not found", { status: 404 });
  }

  let idx = 2;
  let scheme = "https";
  if (parts[idx] === "http" || parts[idx] === "https") {
    scheme = parts[idx];
    idx += 1;
  }

  const hostPort = parts[idx] ?? "";
  const hostname = hostPort.split(":")[0].toLowerCase();
  if (
    !/^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(hostPort) ||
    !hostname.includes(".") ||
    hostname === url.hostname.toLowerCase() ||
    isBlockedHost(hostname)
  ) {
    return new Response("Not found", { status: 404 });
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const target = new URL(
    `${scheme}://${hostPort}/${parts.slice(idx + 1).join("/")}`,
  );
  target.search = url.search;

  const headers = new Headers(request.headers);
  for (const name of [
    "host",
    "origin",
    "referer",
    "connection",
    "content-length",
    "accept-encoding",
  ]) {
    headers.delete(name);
  }

  const init: RequestInit = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch {
    const errHeaders = corsHeaders(request);
    errHeaders.set("content-type", "application/json");
    return new Response(
      JSON.stringify({ error: { message: "Relay proxy could not reach upstream" } }),
      { status: 502, headers: errHeaders },
    );
  }

  const responseHeaders = new Headers(upstream.headers);
  for (const name of [
    "content-encoding",
    "content-length",
    "transfer-encoding",
    "connection",
    "set-cookie",
  ]) {
    responseHeaders.delete(name);
  }
  responseHeaders.set("cache-control", "no-store");
  for (const [name, value] of corsHeaders(request)) {
    responseHeaders.set(name, value);
  }

  // Stream the body through untouched so SSE replies are not buffered.
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
};

export const config = { path: "/relay/*" };
