import { hmacHex, timingSafeEqual, verifyPassword } from "./crypto";
import {
  createGame,
  createPlayer,
  createResult,
  deleteGame,
  deletePlayer,
  deleteResult,
  exportData,
  getStats,
  importData,
  listGames,
  listPlayers,
  listResults,
  updateResult,
  type Json,
  type Result,
} from "./data";
import { base32Decode, verifyTotp } from "./totp";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  SESSION_SECRET: string; // secret: signs cookies
}

const SESSION_COOKIE = "gt_session";
const PENDING_COOKIE = "gt_pending";
const SESSION_IDLE_SECONDS = 60 * 60 * 36; // signed out after 36 hours without activity
const SESSION_MAX_SECONDS = 60 * 60 * 24 * 30; // hard limit: 30 days from sign-in
const PENDING_TTL = 300;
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
      const res = await handleApi(request, env, url);
      return withSecurityHeaders(await withRefreshedSession(request, env, url, res));
    } catch (err) {
      console.error(err);
      return json({ error: "server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method;

  // Login: public.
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
  if (pathname === "/api/export" && method === "GET") return send(await exportData(env.DB));
  if (pathname === "/api/import" && method === "POST") return send(await importData(env.DB, body ?? {}));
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

async function getAccount(env: Env, username: string): Promise<Account | null> {
  return env.DB.prepare(
    "SELECT username, password_hash, totp_secret, last_counter FROM accounts WHERE username = ?",
  )
    .bind(username)
    .first<Account>();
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

  const res = json({ ok: true, username: account.username }, 200, {
    "Set-Cookie": await issueSessionCookie(env, account.username, Math.floor(Date.now() / 1000)),
  });
  res.headers.append("Set-Cookie", cookie(PENDING_COOKIE, "", 0, "/api/login"));
  return res;
}

function logout(request: Request, url: URL): Response {
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(SESSION_COOKIE, "", 0, "/") });
}

// Session cookie: "<exp>.<iat>.<username>.<hmac>". iat = sign-in time (Unix seconds).
// Returns the session if the signature and both limits hold, else null.
async function readSession(request: Request, env: Env): Promise<{ username: string; iat: number } | null> {
  const raw = readCookie(request, SESSION_COOKIE);
  if (!raw) return null;
  const [expStr, iatStr, username, sig] = raw.split(".");
  const exp = Number(expStr);
  const iat = Number(iatStr);
  const now = Math.floor(Date.now() / 1000);
  if (!username || !sig || !Number.isInteger(exp) || !Number.isInteger(iat)) return null;
  if (exp <= now || iat + SESSION_MAX_SECONDS <= now) return null;
  const expected = await hmacHex(env.SESSION_SECRET, `session:${expStr}:${iatStr}:${username}`);
  return timingSafeEqual(enc.encode(sig), enc.encode(expected)) ? { username, iat } : null;
}

// Expiry slides forward on each request (idle timeout), but never past sign-in + 30 days.
async function issueSessionCookie(env: Env, username: string, iat: number): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + SESSION_IDLE_SECONDS, iat + SESSION_MAX_SECONDS);
  const token = await signedToken(env, `session:${exp}:${iat}:${username}`, `${exp}.${iat}.${username}`);
  return cookie(SESSION_COOKIE, token, exp - now, "/");
}

// Re-issues the session cookie on every signed-in API call, which resets the idle timeout.
async function withRefreshedSession(request: Request, env: Env, url: URL, res: Response): Promise<Response> {
  const { pathname } = url;
  if (!pathname.startsWith("/api/") || pathname.startsWith("/api/login") || pathname === "/api/logout") return res;
  const session = await readSession(request, env);
  if (session) res.headers.append("Set-Cookie", await issueSessionCookie(env, session.username, session.iat));
  return res;
}

// Returns the signed-in username, or null.
async function sessionUser(request: Request, env: Env): Promise<string | null> {
  const session = await readSession(request, env);
  if (!session) return null;
  return (await getAccount(env, session.username)) ? session.username : null;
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

