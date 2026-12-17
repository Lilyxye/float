// Same-origin proxy for relay stations that reject cross-origin
// browser requests (CORS), e.g. Sub2API-based sites.
// Frontend Base URL: https://<your-site>/relay/panshi/v1
// Add more stations by adding a line to UPSTREAMS.

const UPSTREAMS: Record<string, string> = {
  panshi: "https://panshiapi.com",
};

function corsHeaders(request: Request): Headers {
  const headers = new Headers();
  headers.set("access-control-allow-origin", request.headers.get("origin") ?? "*");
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
  const upstreamBase = parts[0] === "relay" ? UPSTREAMS[parts[1] ?? ""] : undefined;
  if (!upstreamBase) return new Response("Unknown relay", { status: 404 });

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }

  const target = new URL(upstreamBase);
  target.pathname = "/" + parts.slice(2).join("/");
  target.search = url.search;

  const headers = new Headers(request.headers);
  for (const name of ["host", "origin", "referer", "connection", "content-length", "accept-encoding"]) {
    headers.delete(name);
  }

  const init: RequestInit = { method: request.method, headers, redirect: "manual" };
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
  for (const name of ["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"]) {
    responseHeaders.delete(name);
  }
  responseHeaders.set("cache-control", "no-store");
  for (const [name, value] of corsHeaders(request)) {
    responseHeaders.set(name, value);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
};

export const config = { path: "/relay/*" };
