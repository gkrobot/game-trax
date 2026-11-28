import { hashPassword, hmacHex, timingSafeEqual, verifyPassword } from "./crypto";
import {
  createGame,
  createPlayer,
  createResult,
  deleteGame,
  deletePlayer,
  deleteResult,
  getStats,
  listGames,
  listPlayers,
  listResults,
  updateResult,
  type Json,
  type Result,
} from "./data";
import { base32Decode, base32Encode, totpUri, verifyTotp } from "./totp";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  SETUP_TOKEN: string; // secret: typed once per person on the setup page
  SESSION_SECRET: string; // secret: signs cookies
}

const SESSION_COOKIE = "gt_session";
const PENDING_COOKIE = "gt_pending";
const SESSION_TTL = 60 * 60 * 12;
const PENDING_TTL = 300;
const SETUP_TTL = 600;
const MAX_CODE_ATTEMPTS = 3;
const USERNAME_RE = /^[a-z0-9]{2,32}$/;
const enc = new TextEncoder();

type Account = { username: string; password_hash: string; totp_secret: string; last_counter: number };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return withSecurityHeaders(await env.ASSETS.fetch(request));
    }
    try {
      return withSecurityHeaders(await handleApi(request, env, url));
    } catch (err) {
      console.error(err);
      return json({ error: "server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method;

  // Setup and login: public.
  if (pathname === "/api/setup/start" && method === "POST") return setupStart(request, env, url);
  if (pathname === "/api/setup/confirm" && method === "POST") return setupConfirm(request, env, url);
  if (pathname === "/api/login/password" && method === "POST") return loginPassword(request, env, url);
  if (pathname === "/api/login/code" && method === "POST") return loginCode(request, env, url);
  if (pathname === "/api/logout" && method === "POST") return logout(request, url);

  const username = await sessionUser(request, env);
  if (pathname === "/api/session" && method === "GET") return json({ authenticated: username !== null, username });
  if (!username) return json({ error: "unauthorized" }, 401);

  // Writes need a same-origin request.
  if (method !== "GET" && !sameOrigin(request, url)) return json({ error: "forbidden" }, 403);

  const body = method === "POST" || method === "PUT" ? await readJson(request) : null;
  if ((method === "POST" || method === "PUT") && !body) return json({ error: "invalid request" }, 400);

  const route = pathname.match(/^\/api\/(players|games|results)(?:\/([^/]+))?$/);
  if (route) {
    const [, kind, id] = route;
    const rid = id ? decodeURIComponent(id) : null;
    return send(await dispatch(kind, method, rid, body, env, url));
  }
  if (pathname === "/api/stats" && method === "GET") return send(await getStats(env.DB));
  return json({ error: "not found" }, 404);
}

async function dispatch(
  kind: string,
  method: string,
  id: string | null,
  body: Json | null,
  env: Env,
  url: URL,
): Promise<Result> {
  const db = env.DB;
  if (kind === "players") {
    if (method === "GET" && !id) return listPlayers(db);
    if (method === "POST" && !id) return createPlayer(db, body ?? {});
    if (method === "DELETE" && id) return deletePlayer(db, id);
  }
  if (kind === "games") {
    if (method === "GET" && !id) return listGames(db);
    if (method === "POST" && !id) return createGame(db, body ?? {});
    if (method === "DELETE" && id) return deleteGame(db, id);
  }
  if (kind === "results") {
    if (method === "GET" && !id) return listResults(db, url);
    if (method === "POST" && !id) return createResult(db, body ?? {});
    if (method === "PUT" && id) return updateResult(db, id, body ?? {});
    if (method === "DELETE" && id) return deleteResult(db, id);
  }
  return { status: 405, body: { error: "method not allowed" } };
}

// Usernames allowed to set up an account are listed in the allowed_usernames table.
async function isAllowed(env: Env, username: string): Promise<boolean> {
  if (!USERNAME_RE.test(username)) return false;
  const row = await env.DB.prepare("SELECT username FROM allowed_usernames WHERE username = ?")
    .bind(username)
    .first();
  return row !== null;
}

async function getAccount(env: Env, username: string): Promise<Account | null> {
  return env.DB.prepare(
    "SELECT username, password_hash, totp_secret, last_counter FROM accounts WHERE username = ?",
  )
    .bind(username)
    .first<Account>();
}

// Setup, step 1: check the setup token and username, then generate the authenticator key.
// Nothing is saved as an account until the code is confirmed.
async function setupStart(request: Request, env: Env, url: URL): Promise<Response> {
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const body = await readJson(request);
  if (!body || typeof body.username !== "string" || typeof body.password !== "string" || typeof body.setupToken !== "string") {
    return json({ error: "invalid request" }, 400);
  }
  const username = body.username.trim().toLowerCase();

  // Check every condition before answering, so the response doesn't reveal which one failed.
  const tokenOk = timingSafeEqual(enc.encode(body.setupToken), enc.encode(env.SETUP_TOKEN ?? ""));
  const nameOk = (await isAllowed(env, username)) && (await getAccount(env, username)) === null;
  if (!tokenOk || !nameOk) return json({ error: "setup details not accepted" }, 401);
  if (body.password.length < 12) return json({ error: "password must be at least 12 characters" }, 400);

  const totpSecret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
  const passwordHash = await hashPassword(body.password);
  const expiresAt = Math.floor(Date.now() / 1000) + SETUP_TTL;

  await env.DB.prepare(
    `INSERT INTO setup_pending (username, password_hash, totp_secret, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash,
       totp_secret = excluded.totp_secret, expires_at = excluded.expires_at`,
  )
    .bind(username, passwordHash, totpSecret, expiresAt)
    .run();

  return json({ key: totpSecret, uri: totpUri(totpSecret, username, "game-trax") });
}

// Setup, step 2: the person enters a code from their new entry. Only then is the account saved.
async function setupConfirm(request: Request, env: Env, url: URL): Promise<Response> {
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const body = await readJson(request);
  if (!body || typeof body.username !== "string" || typeof body.code !== "string") {
    return json({ error: "invalid request" }, 400);
  }
  const username = body.username.trim().toLowerCase();
  if ((await getAccount(env, username)) !== null) return json({ error: "not found" }, 404);

  const pending = await env.DB.prepare(
    "SELECT password_hash, totp_secret, expires_at FROM setup_pending WHERE username = ?",
  )
    .bind(username)
    .first<{ password_hash: string; totp_secret: string; expires_at: number }>();
  if (!pending || pending.expires_at * 1000 < Date.now()) {
    return json({ error: "setup expired; start again" }, 400);
  }

  const counter = await verifyTotp(base32Decode(pending.totp_secret), body.code, -1);
  if (counter === null) return json({ error: "invalid code" }, 401);

  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO accounts (username, password_hash, totp_secret, last_counter, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(username, pending.password_hash, pending.totp_secret, counter, new Date().toISOString())
    .run();
  await env.DB.prepare("DELETE FROM setup_pending WHERE username = ?").bind(username).run();

  if (result.meta.changes === 0) return json({ error: "not found" }, 404);
  return json({ ok: true });
}

// Login, step 1: username and password. Issues a short-lived signed "pending" cookie.
async function loginPassword(request: Request, env: Env, url: URL): Promise<Response> {
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const body = await readJson(request);
  if (!body || typeof body.username !== "string" || typeof body.password !== "string") {
    return json({ error: "invalid request" }, 400);
  }
  const username = body.username.trim().toLowerCase();
  const account = await getAccount(env, username);

  // Check both before deciding, so the response doesn't reveal which one was wrong.
  const passwordOk = account ? await verifyPassword(body.password, account.password_hash) : false;
  if (!account || !passwordOk) return json({ error: "invalid credentials" }, 401);

  const exp = Math.floor(Date.now() / 1000) + PENDING_TTL;
  const token = await signedToken(env, `pending:${exp}:${username}:0`, `${exp}.${username}.0`);
  return json({ ok: true, next: "code" }, 200, { "Set-Cookie": cookie(PENDING_COOKIE, token, PENDING_TTL, "/api/login") });
}

// Login, step 2: authenticator code, against the account named in the pending cookie.
async function loginCode(request: Request, env: Env, url: URL): Promise<Response> {
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const pending = await readPending(request, env);
  if (!pending) {
    return json({ error: "sign in with your password first" }, 401, { "Set-Cookie": cookie(PENDING_COOKIE, "", 0, "/api/login") });
  }
  const account = await getAccount(env, pending.username);
  if (!account) return json({ error: "sign in with your password first" }, 401);

  const body = await readJson(request);
  if (!body || typeof body.code !== "string") return json({ error: "invalid request" }, 400);

  const counter = await verifyTotp(base32Decode(account.totp_secret), body.code, account.last_counter);

  // Conditional update: if a concurrent request already used this step, changes = 0.
  let accepted = false;
  if (counter !== null) {
    const result = await env.DB.prepare("UPDATE accounts SET last_counter = ? WHERE username = ? AND last_counter < ?")
      .bind(counter, account.username, counter)
      .run();
    accepted = result.meta.changes > 0;
  }

  if (!accepted) {
    const attempts = pending.attempts + 1;
    if (attempts >= MAX_CODE_ATTEMPTS) {
      return json({ error: "too many attempts; sign in again" }, 401, { "Set-Cookie": cookie(PENDING_COOKIE, "", 0, "/api/login") });
    }
    const remaining = pending.exp - Math.floor(Date.now() / 1000);
    const token = await signedToken(
      env,
      `pending:${pending.exp}:${pending.username}:${attempts}`,
      `${pending.exp}.${pending.username}.${attempts}`,
    );
    return json({ error: "invalid code" }, 401, { "Set-Cookie": cookie(PENDING_COOKIE, token, remaining, "/api/login") });
  }

  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
  const token = await signedToken(env, `session:${exp}:${account.username}`, `${exp}.${account.username}`);
  const res = json({ ok: true, username: account.username }, 200, {
    "Set-Cookie": cookie(SESSION_COOKIE, token, SESSION_TTL, "/"),
  });
  res.headers.append("Set-Cookie", cookie(PENDING_COOKIE, "", 0, "/api/login"));
  return res;
}

function logout(request: Request, url: URL): Response {
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(SESSION_COOKIE, "", 0, "/") });
}

// Session cookie: "<exp>.<username>.<hmac>". Returns the signed-in username, or null.
async function sessionUser(request: Request, env: Env): Promise<string | null> {
  const raw = readCookie(request, SESSION_COOKIE);
  if (!raw) return null;
  const [expStr, username, sig] = raw.split(".");
  const exp = Number(expStr);
  if (!username || !sig || !Number.isInteger(exp) || exp * 1000 < Date.now()) return null;
  const expected = await hmacHex(env.SESSION_SECRET, `session:${expStr}:${username}`);
  if (!timingSafeEqual(enc.encode(sig), enc.encode(expected))) return null;
  return (await getAccount(env, username)) ? username : null;
}

// Pending cookie: "<exp>.<username>.<attempts>.<hmac>".
async function readPending(request: Request, env: Env): Promise<{ exp: number; username: string; attempts: number } | null> {
  const raw = readCookie(request, PENDING_COOKIE);
  if (!raw) return null;
  const [expStr, username, attStr, sig] = raw.split(".");
  const exp = Number(expStr);
  const attempts = Number(attStr);
  if (!username || !sig || !Number.isInteger(exp) || !Number.isInteger(attempts)) return null;
  if (exp * 1000 < Date.now() || attempts >= MAX_CODE_ATTEMPTS) return null;
  const expected = await hmacHex(env.SESSION_SECRET, `pending:${expStr}:${username}:${attStr}`);
  return timingSafeEqual(enc.encode(sig), enc.encode(expected)) ? { exp, username, attempts } : null;
}

// Returns "<payload>.<hmac>" where the HMAC covers `message`. `prefix` is the cookie value without the signature.
async function signedToken(env: Env, message: string, prefix: string): Promise<string> {
  return `${prefix}.${await hmacHex(env.SESSION_SECRET, message)}`;
}

async function readJson(request: Request): Promise<Json | null> {
  const data = await request.json().catch(() => null);
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Json) : null;
}

function send(r: Result): Response {
  return json(r.body, r.status);
}

// Blocks cross-site requests. SameSite=Strict on the cookies is the main defense.
function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  return origin === null || origin === url.origin;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function cookie(name: string, value: string, maxAge: number, path: string): string {
  return `${name}=${value}; Path=${path}; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
      "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(res.body, { status: res.status, headers });
}

