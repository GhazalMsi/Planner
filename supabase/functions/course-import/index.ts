// @ts-nocheck
// Planner course import: given a course link, returns its sessions in order: [{t: title, s: seconds, u: link, at: start second}].
// YouTube playlists and videos (with chapters) work without any key. If a YOUTUBE_API_KEY secret is set, the official API is used first.
// Other sites are best-effort: structured data on the page, then any list of titles with durations.
// Deploy in the Supabase dashboard: Edge Functions > Deploy a new function > Via editor, name "course-import", paste this file,
// then in the function's settings turn OFF "Verify JWT" (the planner calls it with the public key only).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX = 300;
const json = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

// ---------- shared text parser (same algorithm as cimpParse in the planner) ----------
const digits = (s) => String(s || "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
function durOf(line) {
  const s = digits(line); let m, best = null;
  const re = /(?:^|[^\d:])(\d{1,2}):([0-5]\d):([0-5]\d)(?![\d:])|(?:^|[^\d:])(\d{1,3}):([0-5]\d)(?![\d:])/g;
  while ((m = re.exec(s))) { const sec = m[1] != null ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[4] * 60 + +m[5]; best = { s: sec, a: m.index + m[0].search(/\d/), b: m.index + m[0].length }; }
  if (best) return best;
  const h = s.match(/(\d+(?:\.\d+)?)\s*(?:ساعت|hours?|hrs?|h)(?![a-z])/i), mi = s.match(/(\d+)\s*(?:دقیقه|minutes?|mins?|m)(?![a-z])/i), se = s.match(/(\d+)\s*(?:ثانیه|seconds?|secs?|s)(?![a-z])/i);
  if (!h && !mi) return null;
  const all = [h, mi, se].filter(Boolean);
  return { s: Math.round((h ? parseFloat(h[1]) * 3600 : 0) + (mi ? +mi[1] * 60 : 0) + (se ? +se[1] : 0)), a: Math.min(...all.map((x) => x.index)), b: Math.max(...all.map((x) => x.index + x[0].length)) };
}
const clean = (t) => String(t || "").replace(/^[\s\-–—•·*|▶►●○✓✔#.)(:]+/, "").replace(/[\s\-–—•·*|:(]+$/, "").replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
function parseText(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean), out = []; let pend = null;
  const starts = lines.map((l) => { const m = digits(l).match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+)$/); return m ? { s: +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3], t: clean(m[4]) } : null; }).filter(Boolean);
  if (starts.length >= 3 && starts[0].s <= 60 && starts.every((x, i) => !i || x.s > starts[i - 1].s) && starts.length >= lines.length * 0.6)
    return starts.map((x, i) => ({ t: x.t, s: i < starts.length - 1 ? starts[i + 1].s - x.s : 0, at: x.s }));
  for (const l of lines) {
    if (/^\d+\s*(?:lectures?|lessons?|videos?|درس|جلسه|ویدیو|ویدئو)\s*[•·|,،-]/i.test(digits(l))) continue;
    const d = durOf(l);
    if (!d) { if (l.length > 1 && l.length < 200) pend = l; continue; }
    let t = clean(l.slice(0, d.a) + " " + l.slice(d.b));
    if (!t && pend) t = clean(pend);
    pend = null;
    if (d.s > 0 && d.s < 12 * 3600) out.push({ t, s: d.s });
  }
  return out.slice(0, MAX);
}
// chapters written in a video description: "00:00 Intro" lines
function chapters(desc, total) {
  const lines = String(desc || "").split(/\r?\n/), cs = [];
  for (const l of lines) { const m = digits(l).match(/^\s*(?:[\-•▶►]\s*)?\(?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\)?\s*[\-–—:|]?\s*(.+)$/); if (m) cs.push({ at: +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3], t: clean(m[4]) }); }
  if (cs.length < 3 || cs[0].at > 5 || !cs.every((x, i) => !i || x.at > cs[i - 1].at)) return null;
  return cs.map((x, i) => ({ t: x.t, at: x.at, s: Math.max(0, (i < cs.length - 1 ? cs[i + 1].at : total || x.at) - x.at) }));
}
const isoDur = (p) => { const m = String(p || "").match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + Math.round(+m[4] || 0) : 0; };
const txt = (o) => !o ? "" : typeof o === "string" ? o : o.simpleText || (o.runs ? o.runs.map((r) => r.text).join("") : "") || (o.content || "");
const hms = (s) => { const p = String(s || "").split(":").map(Number); return p.some(isNaN) ? 0 : p.reduce((a, x) => a * 60 + x, 0); };
function walk(o, fn, depth = 0) { if (!o || typeof o !== "object" || depth > 60) return; if (fn(o) === false) return; for (const k in o) walk(o[k], fn, depth + 1); }

// ---------- YouTube ----------
const YT = "https://www.youtube.com/youtubei/v1/";
const ctx = () => ({ client: { clientName: "WEB", clientVersion: "2.20251120.01.00", hl: "en", gl: "US" } });
async function yti(ep, body) {
  const r = await fetch(YT + ep + "?prettyPrint=false", { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": UA, "Origin": "https://www.youtube.com", "X-YouTube-Client-Name": "1", "X-YouTube-Client-Version": "2.20251120.01.00" }, body: JSON.stringify({ context: ctx(), ...body }) });
  if (!r.ok) throw new Error("yt " + r.status); return r.json();
}
function ytIds(u) { const x = new URL(u); let v = x.searchParams.get("v") || ""; const list = x.searchParams.get("list") || "";
  if (/youtu\.be$/.test(x.hostname)) v = x.pathname.slice(1); const m = x.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/); if (m) v = m[1]; return { v, list }; }
function ytItems(data, list, seen, out) {
  walk(data, (o) => {
    if (o.playlistVideoRenderer) { const p = o.playlistVideoRenderer; if (p.videoId && !seen[p.videoId] && (p.isPlayable !== false)) { seen[p.videoId] = 1; out.push({ t: txt(p.title), s: +p.lengthSeconds || hms(txt(p.lengthText)), u: "https://www.youtube.com/watch?v=" + p.videoId + "&list=" + list }); } return false; }
    if (o.playlistPanelVideoRenderer) { const p = o.playlistPanelVideoRenderer; if (p.videoId && !seen[p.videoId]) { seen[p.videoId] = 1; out.push({ t: txt(p.title), s: hms(txt(p.lengthText)), u: "https://www.youtube.com/watch?v=" + p.videoId + "&list=" + list }); } return false; }
    if (o.lockupViewModel && o.lockupViewModel.contentType === "LOCKUP_CONTENT_TYPE_VIDEO") { const l = o.lockupViewModel, id = l.contentId; if (id && !seen[id]) { seen[id] = 1; let t = "", s = 0;
      walk(l, (q) => { if (!t && q.lockupMetadataViewModel) t = txt(q.lockupMetadataViewModel.title); if (!s && q.thumbnailBadgeViewModel && /^\d+(:\d\d)+$/.test(q.thumbnailBadgeViewModel.text || "")) s = hms(q.thumbnailBadgeViewModel.text); });
      out.push({ t, s, u: "https://www.youtube.com/watch?v=" + id + "&list=" + list }); } return false; }
  });
}
function contToken(data) { let tok = ""; walk(data, (o) => { if (o.continuationItemRenderer) { walk(o.continuationItemRenderer, (q) => { if (!tok && q.continuationCommand && q.continuationCommand.token) tok = q.continuationCommand.token; }); return false; } }); return tok; }
async function ytPlaylist(list) {
  const data = await yti("browse", { browseId: "VL" + list }), seen = {}, out = [];
  let title = ""; walk(data, (o) => { if (!title && o.playlistMetadataRenderer) title = o.playlistMetadataRenderer.title; if (!title && o.playlistHeaderRenderer) title = txt(o.playlistHeaderRenderer.title); if (!title && o.pageHeaderViewModel && o.pageHeaderViewModel.title) title = txt(o.pageHeaderViewModel.title.dynamicTextViewModel ? o.pageHeaderViewModel.title.dynamicTextViewModel.text : o.pageHeaderViewModel.title); });
  if (!title && data.metadata) title = txt(data.metadata.title);
  ytItems(data, list, seen, out);
  let tok = contToken(data), pages = 0;
  while (tok && out.length < MAX && pages++ < 15) { const d = await yti("browse", { continuation: tok }); const n = out.length; ytItems(d, list, seen, out); tok = contToken(d); if (out.length === n) break; }
  if (!out.length) { let alert = ""; walk(data, (o) => { if (o.alertRenderer) alert = txt(o.alertRenderer.text); }); if (alert) return { error: "private", title }; }
  return { title, items: out.slice(0, MAX) };
}
async function ytVideo(v) {
  let det = null;
  try { const p = await yti("player", { videoId: v }); det = p.videoDetails; } catch (_e) { /* fall back to the page */ }
  if (!det || !det.lengthSeconds) {
    const h = await (await fetch("https://www.youtube.com/watch?v=" + v + "&hl=en", { headers: { "User-Agent": UA, "Accept-Language": "en", "Cookie": "CONSENT=YES+1" } })).text();
    const m = h.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*;\s*(?:var|<\/script)/s); if (m) { try { det = JSON.parse(m[1]).videoDetails; } catch (_e) { /* ignore */ } }
  }
  if (!det) return { items: [] };
  const total = +det.lengthSeconds || 0, base = "https://www.youtube.com/watch?v=" + v, cs = chapters(det.shortDescription, total);
  if (cs) return { title: det.title, items: cs.map((c) => ({ ...c, u: base })) };
  return { title: det.title, items: [{ t: det.title, s: total, u: base }] };
}
async function ytApi(key, ids) {
  const g = async (p) => { const r = await fetch("https://www.googleapis.com/youtube/v3/" + p + "&key=" + key); const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || "api"); return j; };
  if (ids.list) {
    const pl = await g("playlists?part=snippet&id=" + ids.list); const title = pl.items && pl.items[0] ? pl.items[0].snippet.title : "";
    const vids = []; let page = "";
    do { const j = await g("playlistItems?part=snippet&maxResults=50&playlistId=" + ids.list + (page ? "&pageToken=" + page : "")); for (const it of j.items || []) { const id = it.snippet.resourceId.videoId; if (!/^(Private|Deleted) video$/.test(it.snippet.title)) vids.push({ id, t: it.snippet.title }); } page = j.nextPageToken || ""; } while (page && vids.length < MAX);
    const dur = {}; for (let i = 0; i < vids.length; i += 50) { const j = await g("videos?part=contentDetails&id=" + vids.slice(i, i + 50).map((x) => x.id).join(",")); for (const it of j.items || []) dur[it.id] = isoDur(it.contentDetails.duration); }
    if (!vids.length && !pl.items?.length) return { error: "private" };
    return { title, items: vids.slice(0, MAX).map((x) => ({ t: x.t, s: dur[x.id] || 0, u: "https://www.youtube.com/watch?v=" + x.id + "&list=" + ids.list })) };
  }
  const j = await g("videos?part=snippet,contentDetails&id=" + ids.v); const it = j.items && j.items[0]; if (!it) return { error: "private" };
  const total = isoDur(it.contentDetails.duration), base = "https://www.youtube.com/watch?v=" + ids.v, cs = chapters(it.snippet.description, total);
  return { title: it.snippet.title, items: cs ? cs.map((c) => ({ ...c, u: base })) : [{ t: it.snippet.title, s: total, u: base }] };
}
async function youtube(u) {
  const ids = ytIds(u), key = Deno.env.get("YOUTUBE_API_KEY");
  if (!ids.list && !ids.v) return { error: "bad" };
  if (key) { try { const r = await ytApi(key, ids); if (r.items && r.items.length) return r; } catch (_e) { /* fall back to the keyless way */ } }
  return ids.list ? await ytPlaylist(ids.list) : await ytVideo(ids.v);
}

// ---------- any other site ----------
function blocked(host) { return /^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host) || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/.test(host); }
function fromLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let j; try { j = JSON.parse(m[1].trim()); } catch (_e) { continue; }
    walk(j, (o) => { const ty = [].concat(o["@type"] || []).join(" "); const name = o.name || o.headline; const d = o.duration || o.timeRequired;
      if (name && d && /Video|Lesson|Syllabus|LearningResource|CreativeWork|Episode|Chapter/i.test(ty)) { const s = isoDur(d) || hms(d); if (s) out.push({ t: clean(name), s }); return false; } });
  }
  return out;
}
function fromJson(html) {
  // Next.js / Nuxt style page data: any objects with a title and a duration, in page order
  const out = [];
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
    let body = m[1].trim(); if (body.length < 200) continue; const i = body.indexOf("{"); if (i < 0) continue; if (!/__NEXT_DATA__|__NUXT|application\/json/.test(m[0]) && i > 40) continue;
    let j; try { j = JSON.parse(body.slice(i).replace(/;\s*$/, "")); } catch (_e) { continue; }
    walk(j, (o) => { if (Array.isArray(o)) return; const name = o.title || o.name; if (typeof name !== "string" || name.length > 200) return;
      const k = Object.keys(o).find((k) => /^(duration|length|time|video_?duration|lesson_?duration|duration_?(sec|seconds|min|minutes)?)$/i.test(k)); if (!k) return; const v = o[k];
      let s = typeof v === "number" ? v : /^\d+(:\d\d)+$/.test(String(v)) ? hms(v) : /^PT/.test(String(v)) ? isoDur(v) : /^\d+$/.test(String(v)) ? +v : 0;
      if (s > 0) out.push({ t: clean(name), s, k: /min/i.test(k) ? "m" : typeof v === "number" || /^\d+$/.test(String(v)) ? "n" : "s" }); });
    if (out.length >= 2) break;
  }
  const nums = out.filter((x) => x.k === "n").map((x) => x.s).sort((a, b) => a - b), med = nums.length ? nums[nums.length >> 1] : 0;
  return out.map((x) => ({ t: x.t, s: x.k === "m" || (x.k === "n" && med < 120) ? x.s * 60 : x.s }));
}
function toText(html) {
  return html.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ").replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/a|li|tr|h\d)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(+n))
    .split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n");
}
async function anySite(u) {
  const x = new URL(u); if (blocked(x.hostname)) return { error: "bad" };
  const r = await fetch(u, { headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "fa,en;q=0.8" }, redirect: "follow" });
  if (!r.ok) return { error: "empty" };
  const html = (await r.text()).slice(0, 4_000_000);
  const title = clean((html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || html.match(/<title[^>]*>([^<]+)/i) || [])[1] || "");
  for (const f of [fromLd, fromJson, (h) => parseText(toText(h))]) { const items = f(html).filter((x) => x.s > 0 && x.s < 12 * 3600); if (items.length >= 2) return { title, items: items.slice(0, MAX) }; }
  return { title, items: [] };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "bad" }, 405);
  let url = ""; try { url = String((await req.json()).url || "").trim(); } catch (_e) { return json({ error: "bad" }, 400); }
  let u; try { u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url); } catch (_e) { return json({ error: "bad" }, 400); }
  if (!/^https?:$/.test(u.protocol)) return json({ error: "bad" }, 400);
  try {
    const yt = /(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(u.hostname);
    const r = yt ? await youtube(u.href) : await anySite(u.href);
    const items = (r.items || []).map((x) => ({ t: String(x.t || "").slice(0, 200), s: Math.max(0, Math.round(+x.s || 0)), ...(x.u ? { u: x.u } : {}), ...(x.at ? { at: x.at } : {}) }));
    return json({ title: r.title || "", where: yt ? "YouTube" : u.hostname.replace(/^www\./, ""), items, ...(r.error && !items.length ? { error: r.error } : {}) });
  } catch (e) {
    return json({ error: "empty", detail: String(e && e.message || e).slice(0, 200), items: [] });
  }
});
