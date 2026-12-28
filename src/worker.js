const MAX_FILE_SIZE = 50 * 1024 * 1024;
const APP_STORAGE_LIMIT = 9 * 1024 * 1024 * 1024;
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const COOKIE = "mvc_session";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}
function base64url(bytes) {
  let s = ""; for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function unbase64url(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - s.length % 4) % 4);
  const raw = atob(s); return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function sign(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}
async function makeToken(secret) {
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ exp: Math.floor(Date.now()/1000) + SESSION_SECONDS })));
  return payload + "." + await sign(payload, secret);
}
async function validToken(token, secret) {
  if (!token || !secret) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;
  const expected = await sign(payload, secret);
  if (signature.length !== expected.length) return false;
  let diff = 0; for (let i=0;i<signature.length;i++) diff |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff) return false;
  try { return JSON.parse(new TextDecoder().decode(unbase64url(payload))).exp > Math.floor(Date.now()/1000); } catch { return false; }
}
function cookieValue(request) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) { const [k, ...v] = part.trim().split("="); if (k === COOKIE) return v.join("="); }
  return "";
}
function cookie(token, maxAge) {
  return COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + maxAge;
}
function safeName(name) {
  return (name || "video").replace(/[\\/\r\n\0]/g, "_").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 180) || "video";
}
function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}
async function authorized(request, env) {
  return validToken(cookieValue(request), env.SESSION_SECRET);
}
async function getVideo(id, env) {
  return env.DB.prepare("SELECT id, object_key, file_name, size_bytes, mime_type, created_at FROM videos WHERE id = ?").bind(id).first();
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (!env.APP_PASSWORD || !env.SESSION_SECRET || !env.DB || !env.VIDEOS) return json({ error: "Server setup is incomplete. Configure Worker secrets and bindings." }, 503);
    if (["POST","PUT","DELETE"].includes(request.method) && !sameOrigin(request)) return json({ error: "Invalid request origin." }, 403);

    if (url.pathname === "/api/login" && request.method === "POST") {
      let body; try { body = await request.json(); } catch { return json({ error: "Invalid JSON." }, 400); }
      if (typeof body.password !== "string" || body.password !== env.APP_PASSWORD) return json({ error: "Нууц үг буруу байна." }, 401);
      const token = await makeToken(env.SESSION_SECRET);
      return json({ ok: true }, 200, { "set-cookie": cookie(token, SESSION_SECONDS) });
    }
    if (url.pathname === "/api/logout" && request.method === "POST") {
      return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
    }
    if (!await authorized(request, env)) return json({ error: "Нэвтрэх шаардлагатай." }, 401);
    if (url.pathname === "/api/me" && request.method === "GET") return json({ ok: true });
    if (url.pathname === "/api/videos" && request.method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, file_name AS name, size_bytes AS size, mime_type AS type, created_at FROM videos ORDER BY created_at DESC").all();
      return json({ videos: results || [] });
    }
    if (url.pathname === "/api/videos" && request.method === "PUT") {
      const name = safeName(url.searchParams.get("name"));
      const type = request.headers.get("Content-Type") || "application/octet-stream";
      const length = Number(request.headers.get("Content-Length") || 0);
      if (!type.startsWith("video/")) return json({ error: "Зөвхөн видео файл зөвшөөрнө." }, 415);
      if (length > MAX_FILE_SIZE) return json({ error: "Видео 50 MB-аас бага байх ёстой." }, 413);
      const usage = await env.DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS used FROM videos").first();
      if (length && Number(usage?.used || 0) + length > APP_STORAGE_LIMIT) return json({ error: "Үнэгүй багцын 9 GB хязгаарт хүрсэн байна. Эхлээд хуучин видео устгана уу." }, 413);
      if (!request.body) return json({ error: "Файл хоосон байна." }, 400);
      const id = crypto.randomUUID();
      const key = "private/" + id;
      try {
        let received = 0;\n        const limitedBody = request.body.pipeThrough(new TransformStream({ transform(chunk, controller) { received += chunk.byteLength; if (received > MAX_FILE_SIZE) throw new Error("FILE_TOO_LARGE"); controller.enqueue(chunk); } }));\n        await env.VIDEOS.put(key, limitedBody, { httpMetadata: { contentType: type, cacheControl: "private, no-store" }, customMetadata: { fileName: name } });
        const head = await env.VIDEOS.head(key);
        const actualSize = head?.size ?? length;
        if (actualSize > MAX_FILE_SIZE) { await env.VIDEOS.delete(key); return json({ error: "Видео 50 MB-аас хэтэрлээ." }, 413); }
        const latestUsage = await env.DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS used FROM videos").first();
        if (Number(latestUsage?.used || 0) + actualSize > APP_STORAGE_LIMIT) { await env.VIDEOS.delete(key); return json({ error: "Үнэгүй багцын 9 GB хязгаарт хүрсэн байна. Эхлээд хуучин видео устгана уу." }, 413); }
        await env.DB.prepare("INSERT INTO videos (id, object_key, file_name, size_bytes, mime_type) VALUES (?, ?, ?, ?, ?)").bind(id, key, name, actualSize, type).run();
        return json({ ok: true, id, size: actualSize }, 201);
      } catch (e) {
        await env.VIDEOS.delete(key);
        if (received > MAX_FILE_SIZE || e?.message === "FILE_TOO_LARGE") return json({ error: "Видео 50 MB-аас хэтэрлээ." }, 413);\n        return json({ error: "Upload хадгалахад алдаа гарлаа: " + (e?.message || "unknown") }, 500);
      }
    }
    const match = url.pathname.match(/^\/api\/videos\/([0-9a-f-]+)(?:\/(content))?$/i);
    if (match) {
      const video = await getVideo(match[1], env);
      if (!video) return json({ error: "Видео олдсонгүй." }, 404);
      if (request.method === "DELETE" && !match[2]) {
        await env.VIDEOS.delete(video.object_key);
        await env.DB.prepare("DELETE FROM videos WHERE id = ?").bind(video.id).run();
        return json({ ok: true });
      }
      if ((request.method === "GET" || request.method === "HEAD") && match[2]) {
        const rangeHeader = request.headers.get("Range");
        let range;
        let status = 200;
        if (rangeHeader) {
          const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
          if (!m) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + video.size_bytes } });
          let start, end;
          if (!m[1]) { const suffix = Number(m[2]); start = Math.max(0, video.size_bytes - suffix); end = video.size_bytes - 1; }
          else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), video.size_bytes - 1) : video.size_bytes - 1; }
          if (start >= video.size_bytes || end < start) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + video.size_bytes } });
          range = { offset: start, length: end - start + 1 }; status = 206;
        }
        const object = await env.VIDEOS.get(video.object_key, range ? { range } : {});
        if (!object) return json({ error: "Файл олдсонгүй." }, 404);
        const headers = new Headers();
        headers.set("Content-Type", video.mime_type || "application/octet-stream");
        headers.set("Accept-Ranges", "bytes");
        headers.set("Cache-Control", "private, no-store");
        const disposition = url.searchParams.has("download") ? "attachment" : "inline";
        const asciiName = video.file_name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
        const encodedName = encodeURIComponent(video.file_name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
        headers.set("Content-Disposition", disposition + '; filename="' + asciiName + '"; filename*=UTF-8\'\'' + encodedName);
        headers.set("Content-Length", String(range ? range.length : video.size_bytes));
        if (range) headers.set("Content-Range", "bytes " + range.offset + "-" + (range.offset + range.length - 1) + "/" + video.size_bytes);
        return new Response(request.method === "HEAD" ? null : object.body, { status, headers });
      }
    }
    return json({ error: "Not found." }, 404);
  }
};