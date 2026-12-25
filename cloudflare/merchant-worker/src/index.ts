/**
 * SeloNaChipa restaurant headquarters front door (Cloudflare Worker on `*.selonachipa.com/*` and `merchant.selonachipa.com/*`).
 *
 * 1. Signs the request's host with the shared secret and asks the platform which headquarters it belongs to
 *    (merchant_edge, behind Firebase Hosting at /edge/merchant). Answers are cached for 30 seconds per host.
 * 2. Unknown or suspended hosts get a plain not-found page; renamed hosts get a 301 to the new name.
 * 3. Live headquarters (and merchant.) are served from the merchant portal on Firebase Hosting (/merchant/…);
 *    corporate and courier organisations' addresses (kind "business") from the business portal (/business/…).
 * The Worker never decides who may see data: every data call in the portal checks the signed-in user's membership.
 */
export interface Env { EDGE_URL: string; PORTAL_ORIGIN: string; BASE_DOMAIN: string; MERCHANT_EDGE_SECRET: string }

const enc = new TextEncoder();
async function sign(host: string, ts: number, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${host.toLowerCase()}\n${ts}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Edge = { kind: "hq" | "portal" | "business"; orgId?: string; slug?: string } | { kind: "redirect"; location: string } | { kind: "none" };

async function resolve(host: string, env: Env, ctx: ExecutionContext): Promise<Edge> {
  const cache = caches.default, key = new Request(`https://edge-cache.internal/${host}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const ts = Date.now();
  const r = await fetch(env.EDGE_URL, { headers: { "x-selo-host": host, "x-selo-ts": String(ts), "x-selo-sig": await sign(host, ts, env.MERCHANT_EDGE_SECRET) } });
  const edge: Edge = r.ok ? await r.json() : { kind: "none" };
  if (r.ok || r.status === 404) ctx.waitUntil(cache.put(key, new Response(JSON.stringify(edge), { headers: { "Cache-Control": "max-age=30" } })));
  return edge;
}

const SECURITY = { "Strict-Transport-Security": "max-age=31536000; includeSubDomains", "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY", "Referrer-Policy": "strict-origin-when-cross-origin" };

const notFound = () => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Not found · SeloNaChipa</title><body style="font-family:system-ui;margin:0;display:grid;place-items:center;min-height:100vh;background:#fafafa;color:#222">
<main style="max-width:420px;padding:24px;text-align:center"><h1 style="font-size:20px">This address isn't active</h1>
<p>Check the address, or open SeloNaChipa to find the restaurant or business.</p></main></body>`, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8", ...SECURITY } });

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:") return Response.redirect(`https://${host}${url.pathname}${url.search}`, 301);
    if (host !== env.BASE_DOMAIN && !host.endsWith(`.${env.BASE_DOMAIN}`)) return notFound();
    // www.selonachipa.com → selonachipa.com (the main site on Firebase Hosting), keeping the path.
    if (host === `www.${env.BASE_DOMAIN}`) return Response.redirect(`https://${env.BASE_DOMAIN}${url.pathname}${url.search}`, 301);
    const edge = await resolve(host, env, ctx);
    if (edge.kind === "redirect") return Response.redirect(`${edge.location}${url.pathname}${url.search}`, 301);
    if (edge.kind !== "hq" && edge.kind !== "portal" && edge.kind !== "business") return notFound();
    // Serve the merchant portal; the browser keeps the restaurant's own address.
    // Built assets live at /assets/ on the platform; everything else is the portal page (hash-routed).
    const path = url.pathname.startsWith("/assets/") ? url.pathname : edge.kind === "business" ? "/business/" : "/merchant/";
    const upstream = new URL(`${path}${url.search}`, env.PORTAL_ORIGIN);
    const res = await fetch(upstream.toString(), { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : req.body, redirect: "manual" });
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
    return out;
  },
};
