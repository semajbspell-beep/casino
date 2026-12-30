import { DurableObject } from "cloudflare:workers";

const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

// Player counts stay at 0 until the live tables are built.
const TABLES = [
  { id: "blackjack", name: "Blackjack" },
  { id: "holdem", name: "Texas Hold'em" },
  { id: "crash", name: "Rocket Crash" },
  { id: "dice", name: "Dice" },
];

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 },
    key,
    256,
  );
  return hex(bits);
}

export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS users (
        name_key TEXT PRIMARY KEY, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
        fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY, name_key TEXT NOT NULL, expires INTEGER NOT NULL);
    `);
  }

  find(key) {
    return this.sql.exec("SELECT * FROM users WHERE name_key = ?", key).toArray()[0];
  }

  startSession(key) {
    const token = randomHex(32);
    this.sql.exec("DELETE FROM sessions WHERE expires < ?", Date.now());
    this.sql.exec("INSERT INTO sessions VALUES (?, ?, ?)", token, key, Date.now() + SESSION_DAYS * 86400000);
    return token;
  }

  async signup(name, pin) {
    const key = name.toLowerCase();
    if (key === "house") return { error: "That username is taken." };
    const salt = randomHex(16);
    const hash = await hashPin(pin, salt);
    // Check after hashing so two signups cannot both claim a name.
    if (this.find(key)) return { error: "That username is taken." };
    this.sql.exec("INSERT INTO users (name_key, name, salt, hash) VALUES (?, ?, ?, ?)", key, name, salt, hash);
    return { token: this.startSession(key), name };
  }

  async login(name, pin) {
    const key = name.toLowerCase();
    const bad = { error: "Wrong username or PIN." };
    const user = this.find(key);
    if (!user) return bad;
    if (user.locked_until > Date.now()) return { error: "Too many tries. Wait 15 minutes." };
    // Count the attempt before hashing so parallel guesses cannot skip the lock.
    const fails = user.fails + 1;
    const lock = fails >= MAX_FAILS ? Date.now() + LOCK_MINUTES * 60000 : 0;
    this.sql.exec("UPDATE users SET fails = ?, locked_until = ? WHERE name_key = ?", lock ? 0 : fails, lock, key);
    if ((await hashPin(pin, user.salt)) !== user.hash) return bad;
    this.sql.exec("UPDATE users SET fails = 0, locked_until = 0 WHERE name_key = ?", key);
    return { token: this.startSession(key), name: user.name };
  }

  whoami(token) {
    const row = this.sql.exec(
      "SELECT users.name FROM sessions JOIN users USING (name_key) WHERE token = ? AND expires > ?",
      token, Date.now(),
    ).toArray()[0];
    return row ? row.name : null;
  }

  // Weekly profit stays 0 until games can change it.
  // The house is listed too; its profit is what players lose in house games.
  leaderboard() {
    const players = this.sql.exec("SELECT name FROM users WHERE name_key != 'house' ORDER BY name_key").toArray()
      .map((u) => ({ name: u.name, profit: 0 }));
    return [...players, { name: "House", profit: 0 }];
  }

  logout(token) {
    this.sql.exec("DELETE FROM sessions WHERE token = ?", token);
  }
}

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

const cookie = (token, maxAge) => `session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
const readToken = (request) => (request.headers.get("Cookie") || "").match(/(?:^|;\s*)session=([a-f0-9]{64})/)?.[1];

export default {
  async fetch(request, env) {
    const { pathname, origin } = new URL(request.url);
    const accounts = env.ACCOUNTS.get(env.ACCOUNTS.idFromName("main"));
    const token = readToken(request);

    if (request.method === "GET" && pathname === "/api/lobby") {
      const name = token && (await accounts.whoami(token));
      if (!name) return json({ error: "Not logged in." }, 401);
      return json({ name, tables: TABLES.map((t) => ({ ...t, players: 0 })) });
    }

    if (request.method === "GET" && pathname === "/api/leaderboard") {
      const name = token && (await accounts.whoami(token));
      if (!name) return json({ error: "Not logged in." }, 401);
      return json({ name, players: await accounts.leaderboard() });
    }

    if (request.method !== "POST") return json({ error: "Not found." }, 404);
    if (request.headers.get("Origin") !== origin) return json({ error: "Blocked." }, 403);

    if (pathname === "/api/logout") {
      if (token) await accounts.logout(token);
      return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
    }

    if (pathname !== "/api/login" && pathname !== "/api/signup") return json({ error: "Not found." }, 404);

    const body = await request.json().catch(() => null);
    const name = String(body?.name ?? "").trim();
    const pin = String(body?.pin ?? "");
    if (!/^[A-Za-z0-9_]{2,16}$/.test(name)) return json({ error: "Username: 2 to 16 letters, numbers or _." }, 400);
    if (!/^\d{4,6}$/.test(pin)) return json({ error: "PIN: 4 to 6 digits." }, 400);

    let result;
    if (pathname === "/api/signup") {
      if (!env.INVITE_CODE) return json({ error: "Signups are off until INVITE_CODE is set." }, 503);
      if (body.invite !== env.INVITE_CODE) return json({ error: "Wrong invite code." }, 403);
      result = await accounts.signup(name, pin);
    } else {
      result = await accounts.login(name, pin);
    }
    if (result.error) return json({ error: result.error }, 401);
    return json({ name: result.name }, 200, { "Set-Cookie": cookie(result.token, SESSION_DAYS * 86400) });
  },
};
