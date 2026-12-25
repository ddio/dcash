import { createRemoteJWKSet, jwtVerify } from "jose";

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ALLOWED_EMAIL: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  SYNC_CLIENT_ID: string;
  DEV_IDENTITY?: string;
}

type Role = "user" | "sync";

// 錯誤訊息一律是代碼，由網頁依語言顯示
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

const GUID = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK_KEY = /^\d{4}(\.\d{1,3})?$/;
const MAX_PENDING = 500;
const KEEP_SYNCED_DAYS = 30;

// ---- 認證 ---------------------------------------------------------------
// Cloudflare Access 已經擋在前面；這裡再驗一次它簽發的 JWT，
// 這樣即使 Access 被誤關或設定錯誤，Worker 也不會放行。
const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

async function authenticate(req: Request, env: Env): Promise<Role> {
  const url = new URL(req.url);
  if (env.DEV_IDENTITY && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) {
    return req.headers.get("x-dev-role") === "sync" ? "sync" : "user";
  }
  const team = env.ACCESS_TEAM_DOMAIN;
  if (!team || !env.ACCESS_AUD || !env.ALLOWED_EMAIL) {
    throw new HttpError(503, "not_configured");
  }
  const token = req.headers.get("cf-access-jwt-assertion");
  if (!token) throw new HttpError(401, "unauthenticated");
  let keys = jwks.get(team);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwks.set(team, keys);
  }
  let payload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer: `https://${team}`,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
    }));
  } catch {
    throw new HttpError(401, "bad_token");
  }
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  if (email && email === env.ALLOWED_EMAIL.toLowerCase()) return "user";
  if (!email && env.SYNC_CLIENT_ID && payload.common_name === env.SYNC_CLIENT_ID) return "sync";
  throw new HttpError(403, "forbidden");
}

// ---- 小工具 -------------------------------------------------------------
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const now = () => new Date().toISOString();

async function readJson(req: Request, maxBytes: number): Promise<any> {
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "too_large");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "bad_json");
  }
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  return !!origin && origin === new URL(req.url).origin;
}

interface Split {
  account: string;
  amount: number;
  memo: string;
}

function parseEntry(body: any) {
  const bad = (msg: string) => new HttpError(400, msg);
  if (!body || typeof body !== "object") throw bad("bad_format");
  const { date, description, pay_account } = body;
  const note = body.note ?? "";
  if (typeof date !== "string" || !DATE.test(date) || Number.isNaN(Date.parse(date))) throw bad("bad_date");
  if (typeof description !== "string" || !description.trim() || description.length > 200) throw bad("bad_desc");
  if (typeof note !== "string" || note.length > 500) throw bad("bad_note");
  if (typeof pay_account !== "string" || !GUID.test(pay_account)) throw bad("bad_pay");
  if (!Array.isArray(body.splits) || body.splits.length < 1 || body.splits.length > 30) throw bad("bad_splits");
  let total = 0;
  const splits: Split[] = body.splits.map((s: any) => {
    const memo = s?.memo ?? "";
    if (typeof s?.account !== "string" || !GUID.test(s.account)) throw bad("bad_account");
    if (!Number.isInteger(s.amount) || s.amount === 0 || Math.abs(s.amount) > 10_000_000) throw bad("bad_amount");
    if (typeof memo !== "string" || memo.length > 200) throw bad("bad_memo");
    total += s.amount;
    return { account: s.account, amount: s.amount, memo };
  });
  if (total <= 0) throw bad("nonpositive_total");
  // 分開付款：其他付款來源各付多少，其餘由 pay_account 付，所以加起來要小於合計
  const extra = body.pay_extra ?? [];
  if (!Array.isArray(extra) || extra.length > 5) throw bad("bad_pay_extra");
  const seen = new Set([pay_account]);
  let paid = 0;
  const pay_extra = extra.map((p: any) => {
    if (typeof p?.account !== "string" || !GUID.test(p.account) || seen.has(p.account)) throw bad("bad_pay_extra");
    if (!Number.isInteger(p.amount) || p.amount <= 0) throw bad("bad_pay_extra");
    seen.add(p.account);
    paid += p.amount;
    return { account: p.account as string, amount: p.amount as number };
  });
  if (paid >= total) throw bad("bad_pay_extra");
  const kind = body.kind ?? "expense";
  if (!["expense", "income", "transfer"].includes(kind)) throw bad("bad_kind");
  // 轉帳（領錢、存錢）：從 pay_account 轉到 splits 裡唯一的那個科目
  if (kind === "transfer" && (splits.length !== 1 || pay_extra.length || splits[0].account === pay_account)) {
    throw bad("bad_transfer");
  }
  return { date, description: description.trim(), note: note.trim(), pay_account, splits, pay_extra, kind: kind as string };
}

const entryOut = (r: any) => ({ ...r, splits: JSON.parse(r.splits), pay_extra: JSON.parse(r.pay_extra || "[]") });

// ---- 網頁端 API（只有登入的使用者）--------------------------------------
async function handleApi(req: Request, env: Env, path: string): Promise<Response> {
  const db = env.DB;
  const method = req.method;
  if (method !== "GET" && !sameOrigin(req)) throw new HttpError(403, "bad_origin");

  if (path === "/api/bootstrap" && method === "GET") {
    const cutoff = new Date(Date.now() - KEEP_SYNCED_DAYS * 86400e3).toISOString();
    const [kv, chunks, entries] = await db.batch([
      db.prepare("SELECT key, hash, value FROM kv WHERE key = 'status' UNION ALL SELECT key, hash, '' FROM kv WHERE key = 'meta'"),
      db.prepare("SELECT key, hash FROM chunks"),
      db.prepare("SELECT * FROM entries WHERE status != 'synced' OR synced_at > ? ORDER BY created_at DESC LIMIT 600").bind(cutoff),
    ]);
    const rows = kv.results as any[];
    const status = rows.find((r) => r.key === "status");
    return json({
      email: env.ALLOWED_EMAIL,
      now: now(),
      status: status ? JSON.parse(status.value) : null,
      meta_hash: rows.find((r) => r.key === "meta")?.hash ?? null,
      chunks: Object.fromEntries((chunks.results as any[]).map((r) => [r.key, r.hash])),
      entries: (entries.results as any[]).map(entryOut),
    });
  }

  if (path === "/api/meta" && method === "GET") {
    const row = await db.prepare("SELECT value FROM kv WHERE key = 'meta'").first<{ value: string }>();
    if (!row) throw new HttpError(404, "no_meta");
    return new Response(row.value, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }

  let m = path.match(/^\/api\/chunk\/([\d.]+)$/);
  if (m && method === "GET") {
    const row = await db.prepare("SELECT body FROM chunks WHERE key = ?").bind(m[1]).first<{ body: string }>();
    if (!row) throw new HttpError(404, "no_chunk");
    return new Response(row.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  }

  m = path.match(/^\/api\/entries\/([0-9a-f-]{36})$/);
  if (m && UUID.test(m[1])) {
    const id = m[1];
    if (method === "PUT") {
      const e = parseEntry(await readJson(req, 20_000));
      const existing = await db.prepare("SELECT status FROM entries WHERE id = ?").bind(id).first<{ status: string }>();
      if (!existing) {
        const count = await db.prepare("SELECT count(*) AS n FROM entries WHERE status IN ('pending','syncing')").first<{ n: number }>();
        if ((count?.n ?? 0) >= MAX_PENDING) throw new HttpError(429, "too_many_pending");
      }
      const ts = now();
      const res = await db
        .prepare(
          `INSERT INTO entries (id, status, date, description, note, pay_account, splits, created_at, updated_at, pay_extra, kind)
           VALUES (?1, 'pending', ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?8, ?9)
           ON CONFLICT(id) DO UPDATE SET status = 'pending', error = NULL, date = ?2, description = ?3,
             note = ?4, pay_account = ?5, splits = ?6, updated_at = ?7, pay_extra = ?8, kind = ?9
           WHERE entries.status IN ('pending', 'rejected')`,
        )
        .bind(id, e.date, e.description, e.note, e.pay_account, JSON.stringify(e.splits), ts, JSON.stringify(e.pay_extra), e.kind)
        .run();
      if (!res.meta.changes) throw new HttpError(409, "already_synced");
      const row = await db.prepare("SELECT * FROM entries WHERE id = ?").bind(id).first();
      return json(entryOut(row));
    }
    if (method === "DELETE") {
      const res = await db.prepare("DELETE FROM entries WHERE id = ? AND status IN ('pending', 'rejected')").bind(id).run();
      if (!res.meta.changes) {
        const row = await db.prepare("SELECT status FROM entries WHERE id = ?").bind(id).first();
        if (row) throw new HttpError(409, "already_synced");
      }
      return json({ ok: true });
    }
  }
  throw new HttpError(404, "not_found");
}

// ---- 同步端 API（只有桌機的 service token）------------------------------
async function handleSync(req: Request, env: Env, path: string): Promise<Response> {
  const db = env.DB;
  const method = req.method;

  if (path === "/sync/manifest" && method === "GET") {
    const [chunks, meta, pending] = await db.batch([
      db.prepare("SELECT key, hash FROM chunks"),
      db.prepare("SELECT hash FROM kv WHERE key = 'meta'"),
      db.prepare("SELECT count(*) AS n FROM entries WHERE status IN ('pending', 'syncing')"),
    ]);
    return json({
      chunks: Object.fromEntries((chunks.results as any[]).map((r) => [r.key, r.hash])),
      meta_hash: (meta.results[0] as any)?.hash ?? null,
      pending: (pending.results[0] as any).n,
    });
  }

  const m = path.match(/^\/sync\/chunk\/([\d.]+)$/);
  if (m && CHUNK_KEY.test(m[1])) {
    if (method === "PUT") {
      const body = await readJson(req, 1_900_000);
      if (typeof body.hash !== "string" || body.hash.length > 64 || typeof body.body !== "string" || !body.body.startsWith("[")) {
        throw new HttpError(400, "bad_format");
      }
      await db
        .prepare("INSERT INTO chunks (key, hash, body, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET hash = ?2, body = ?3, updated_at = ?4")
        .bind(m[1], body.hash, body.body, now())
        .run();
      return json({ ok: true });
    }
    if (method === "DELETE") {
      await db.prepare("DELETE FROM chunks WHERE key = ?").bind(m[1]).run();
      return json({ ok: true });
    }
  }

  if (path === "/sync/meta" && method === "PUT") {
    const body = await readJson(req, 500_000);
    if (typeof body.hash !== "string" || !body.meta || !Array.isArray(body.meta.expense) || !Array.isArray(body.meta.pay)) {
      throw new HttpError(400, "bad_format");
    }
    await putKv(db, "meta", body.hash.slice(0, 64), JSON.stringify(body.meta));
    return json({ ok: true });
  }

  if (path === "/sync/claim" && method === "POST") {
    // 先標成 syncing 再交給桌機：入帳過程中網頁端就不能再改這幾筆
    const [, rows] = await db.batch([
      db.prepare("UPDATE entries SET status = 'syncing' WHERE status = 'pending'"),
      db.prepare("SELECT * FROM entries WHERE status = 'syncing' ORDER BY date, created_at"),
    ]);
    return json({ entries: (rows.results as any[]).map(entryOut) });
  }

  if (path === "/sync/ack" && method === "POST") {
    const body = await readJson(req, 500_000);
    if (!Array.isArray(body.results)) throw new HttpError(400, "bad_format");
    const ts = now();
    const stmts = [];
    for (const r of body.results) {
      if (typeof r?.id !== "string" || !UUID.test(r.id)) continue;
      if (r.ok === true && typeof r.tx_guid === "string" && GUID.test(r.tx_guid)) {
        stmts.push(db.prepare("UPDATE entries SET status = 'synced', tx_guid = ?, synced_at = ?, error = NULL WHERE id = ? AND status = 'syncing'").bind(r.tx_guid, ts, r.id));
      } else {
        stmts.push(db.prepare("UPDATE entries SET status = 'rejected', error = ? WHERE id = ? AND status = 'syncing'").bind(String(r.error ?? "rejected").slice(0, 300), r.id));
      }
    }
    const cutoff = new Date(Date.now() - KEEP_SYNCED_DAYS * 86400e3).toISOString();
    stmts.push(db.prepare("DELETE FROM entries WHERE status = 'synced' AND synced_at < ?").bind(cutoff));
    await db.batch(stmts);
    return json({ ok: true });
  }

  if (path === "/sync/status" && method === "POST") {
    const body = await readJson(req, 8_000);
    await putKv(db, "status", "", JSON.stringify({ ...body, received_at: now() }));
    return json({ ok: true });
  }
  throw new HttpError(404, "not_found");
}

function putKv(db: D1Database, key: string, hash: string, value: string) {
  return db
    .prepare("INSERT INTO kv (key, hash, value, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET hash = ?2, value = ?3, updated_at = ?4")
    .bind(key, hash, value, now())
    .run();
}

// ---- 入口 ---------------------------------------------------------------
async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const role = await authenticate(req, env);

  if (path.startsWith("/sync/")) {
    if (role !== "sync") throw new HttpError(403, "forbidden");
    return handleSync(req, env, path);
  }
  if (role !== "user") throw new HttpError(403, "forbidden");
  if (path.startsWith("/api/")) return handleApi(req, env, path);
  // 登入過期時前端把整頁導到 /login，讓 Access 重新驗證後再回首頁
  if (path === "/login") return Response.redirect(url.origin + "/", 302);
  if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method_not_allowed");
  if (path === "/manifest.webmanifest") return manifest(req, env, url);
  return env.ASSETS.fetch(req);
}

// manifest 要用絕對網址指回自己，瀏覽器才能回答「這個 app 是否已經安裝」；
// 每個人部署的網址不同，所以在這裡補上，不寫死在靜態檔裡。
async function manifest(req: Request, env: Env, url: URL): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (!res.ok) return res;
  const data = (await res.json()) as Record<string, unknown>;
  data.related_applications = [{ platform: "webapp", url: url.origin + "/manifest.webmanifest" }];
  return new Response(JSON.stringify(data), {
    headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache" },
  });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    let res: Response;
    try {
      res = await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) {
        res = json({ error: e.message }, e.status);
      } else {
        console.error(e);
        res = json({ error: "server_error" }, 500);
      }
    }
    res = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
    return res;
  },
} satisfies ExportedHandler<Env>;
