import { DurableObject } from "cloudflare:workers";
import { SEATS, VIP_ENTRY } from "./table.js";
export { Table } from "./table.js";
import { DICE_SEATS } from "./dice.js";
export { DiceTable } from "./dice.js";
import { ROULETTE_SEATS } from "./roulette.js";
export { RouletteTable } from "./roulette.js";

const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const START_BANKROLL = 10000;
const OWNER = "semaj"; // the only account that can see and change bankrolls
const MAX_BANKROLL = 1000000000;

// Weeks roll over Monday 12:00am MST (fixed, 07:00 UTC). 1970-01-05 was a Monday.
const WEEK_ZERO = Date.UTC(1970, 0, 5, 7);
const weekNumber = (now = Date.now()) => Math.floor((now - WEEK_ZERO) / (7 * 86400000));

// The app launched in the week of Monday 2026-12-28. The Weekly Wins board stays
// hidden until the 4th reset after that: Monday 2027-01-25, 12:00am MST.
const LAUNCH_WEEK = weekNumber(Date.UTC(2026, 11, 28, 7));
const WINS_BOARD_RESETS = 4;
const BANKROLL_BOARD_SIZE = 15;
const WINS_BOARD_SIZE = 3;

const TABLES = [
  { id: "blackjack", name: "Blackjack", game: "blackjack", seats: SEATS, open: true },
  { id: "dice", name: "Dice", game: "dice", seats: DICE_SEATS, open: true },
  { id: "roulette", name: "Roulette", game: "roulette", seats: ROULETTE_SEATS, open: true },
  { id: "vip", name: "Blackjack VIP", game: "blackjack", seats: SEATS, open: true },
  { id: "holdem", name: "Texas Hold'em", game: "holdem" },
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
      CREATE TABLE IF NOT EXISTS house (week INTEGER PRIMARY KEY, profit REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS counts (id TEXT PRIMARY KEY, players INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS weekly_wins (
        week INTEGER NOT NULL, name_key TEXT NOT NULL, profit REAL NOT NULL,
        PRIMARY KEY (week, name_key));
    `);
    // Add newer columns to accounts that already exist.
    const columns = this.sql.exec("PRAGMA table_info(users)").toArray().map((c) => c.name);
    const add = (name, fallback) => {
      if (!columns.includes(name)) this.sql.exec(`ALTER TABLE users ADD COLUMN ${name} INTEGER NOT NULL DEFAULT ${fallback}`);
    };
    add("bankroll", START_BANKROLL);
    add("in_play", 0); // chips currently bet; already taken out of bankroll
    add("week", 0);
    add("played", 0); // 1 once the player finishes a bet this week
  }

  // Runs on the first request of a new week. Games must call this before changing a bankroll.
  resetIfNewWeek() {
    const week = weekNumber();
    // Save who won the finished week before bankrolls are wiped: the top real player,
    // even if the house finished above them or they are down on the week. The house never wins.
    // Accounts that did not play are skipped. Players tied for first each get the win.
    this.sql.exec(`
      INSERT OR IGNORE INTO weekly_wins (week, name_key, profit)
      SELECT week, name_key, profit FROM (
        SELECT week, name_key, bankroll + in_play - ? AS profit,
          MAX(bankroll + in_play - ?) OVER (PARTITION BY week) AS best
        FROM users WHERE week != ? AND week != 0 AND name_key != 'house'
          AND (played = 1 OR bankroll + in_play != ?))
      WHERE profit = best`, START_BANKROLL, START_BANKROLL, week, START_BANKROLL);
    this.sql.exec("UPDATE users SET bankroll = ?, in_play = 0, played = 0, week = ? WHERE week != ?", START_BANKROLL, week, week);
  }

  account(name) {
    this.resetIfNewWeek();
    return this.find(name.toLowerCase());
  }

  // Takes chips out of the bankroll the moment they are bet.
  bet(name, amount) {
    const user = this.account(name);
    if (!(amount > 0) || user.bankroll < amount) return { ok: false, bankroll: user.bankroll };
    this.sql.exec("UPDATE users SET bankroll = bankroll - ?, in_play = in_play + ? WHERE name_key = ?",
      amount, amount, user.name_key);
    return { ok: true, bankroll: user.bankroll - amount, week: weekNumber() };
  }

  // Ends a bet: "back" is everything returned to the player.
  settle(name, stake, back, week, played) {
    const user = this.account(name);
    // A hand that started before the Monday reset no longer counts.
    if (week !== weekNumber()) return { bankroll: user.bankroll };
    this.sql.exec("UPDATE users SET bankroll = bankroll + ?, in_play = in_play - ? WHERE name_key = ?",
      back, stake, user.name_key);
    // A returned bet is not play. Dice bets have no house side, so they show up as a win or loss.
    if (played || back !== stake) this.sql.exec("UPDATE users SET played = 1 WHERE name_key = ?", user.name_key);
    if (played) {
      this.sql.exec("INSERT INTO house VALUES (?, ?) ON CONFLICT(week) DO UPDATE SET profit = profit + excluded.profit",
        week, stake - back);
    }
    return { bankroll: user.bankroll + back };
  }

  setCount(id, players) {
    this.sql.exec("INSERT INTO counts VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET players = excluded.players", id, players);
  }

  counts() {
    return Object.fromEntries(this.sql.exec("SELECT * FROM counts").toArray().map((r) => [r.id, r.players]));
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
    // Reserved: the leaderboard's House row, and the owner account that already exists.
    if (key === "house" || key === OWNER) return { error: "That username is taken." };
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
    this.resetIfNewWeek();
    const row = this.sql.exec(
      "SELECT users.name, users.bankroll FROM sessions JOIN users USING (name_key) WHERE token = ? AND expires > ?",
      token, Date.now(),
    ).toArray()[0];
    return row || null;
  }

  // The house is listed too; its profit is what players lose in house games.
  leaderboard() {
    this.resetIfNewWeek();
    // Chips still on a table count toward profit until the hand is decided.
    const players = this.sql.exec("SELECT name, bankroll, in_play FROM users WHERE name_key != 'house' ORDER BY name_key")
      .toArray()
      .map((u) => ({ name: u.name, profit: u.bankroll + u.in_play - START_BANKROLL }));
    const house = this.sql.exec("SELECT profit FROM house WHERE week = ?", weekNumber()).toArray()[0];
    const ranked = [...players, { name: "House", profit: house?.profit ?? 0 }].sort((a, b) => b.profit - a.profit);
    // Equal profits share a position. The house is extra and does not use up a player's spot.
    let shown = 0;
    return ranked
      .map((p) => ({ ...p, position: ranked.findIndex((q) => q.profit === p.profit) + 1 }))
      .filter((p) => p.name === "House" || ++shown <= BANKROLL_BOARD_SIZE);
  }

  // Null until the 4th reset. Equal wins are split by total profit from the winning weeks.
  winsBoard() {
    this.resetIfNewWeek();
    if (weekNumber() - LAUNCH_WEEK < WINS_BOARD_RESETS) return null;
    return this.sql.exec(`
      SELECT users.name, COUNT(*) AS wins FROM weekly_wins JOIN users USING (name_key)
      GROUP BY name_key ORDER BY wins DESC, SUM(weekly_wins.profit) DESC, name_key LIMIT ?`, WINS_BOARD_SIZE)
      .toArray()
      .map((w, i) => ({ ...w, position: i + 1 }));
  }

  // Owner page. The caller must check who is asking.
  allAccounts() {
    this.resetIfNewWeek();
    return this.sql.exec("SELECT name, bankroll, in_play FROM users WHERE name_key != 'house' ORDER BY name_key").toArray();
  }

  setBankroll(name, amount) {
    this.resetIfNewWeek();
    const key = name.toLowerCase();
    if (!this.find(key)) return { error: "No such account." };
    this.sql.exec("UPDATE users SET bankroll = ? WHERE name_key = ?", amount, key);
    return { ok: true };
  }

  // Removes the login, sessions, bankroll and weekly wins. The House total is one
  // weekly sum, not kept per player, so it does not change.
  deleteAccount(name) {
    const key = name.toLowerCase();
    if (key === "house" || key === OWNER) return { error: "That account cannot be deleted." };
    if (!this.find(key)) return { error: "No such account." };
    this.sql.exec("DELETE FROM sessions WHERE name_key = ?", key);
    this.sql.exec("DELETE FROM weekly_wins WHERE name_key = ?", key);
    this.sql.exec("DELETE FROM users WHERE name_key = ?", key);
    return { ok: true };
  }

  logout(token) {
    this.sql.exec("DELETE FROM sessions WHERE token = ?", token);
  }
}

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

const cookie = (token, maxAge) => `session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
const isOwner = (user) => user?.name.toLowerCase() === OWNER;
const readToken = (request) => (request.headers.get("Cookie") || "").match(/(?:^|;\s*)session=([a-f0-9]{64})/)?.[1];

export default {
  async fetch(request, env) {
    const { pathname, origin } = new URL(request.url);
    const accounts = env.ACCOUNTS.get(env.ACCOUNTS.idFromName("main"));
    const token = readToken(request);

    // Link previews need the full address of the picture, whatever domain the app is on.
    if (pathname === "/") {
      const page = await env.ASSETS.fetch(request);
      return new HTMLRewriter()
        .on('meta[property="og:image"]', { element: (el) => el.setAttribute("content", origin + "/preview.png") })
        .transform(page);
    }

    if (request.method === "GET" && pathname === "/api/lobby") {
      const user = token && (await accounts.whoami(token));
      if (!user) return json({ error: "Not logged in." }, 401);
      const counts = await accounts.counts();
      // VIP shows only at 75,000, or while you are still seated there.
      const seated = user.bankroll < VIP_ENTRY && counts.vip
        ? await env.TABLES.get(env.TABLES.idFromName("vip")).isSeated(user.name) : false;
      const tables = TABLES.filter((t) => t.id !== "vip" || user.bankroll >= VIP_ENTRY || seated)
        .map((t) => ({ ...t, players: counts[t.id] ?? 0 }));
      return json({ ...user, tables });
    }

    const socket = pathname.match(/^\/api\/table\/(blackjack|vip|dice|roulette)$/);
    if (request.method === "GET" && socket) {
      if (request.headers.get("Origin") !== origin) return json({ error: "Blocked." }, 403);
      const user = token && (await accounts.whoami(token));
      if (!user) return json({ error: "Not logged in." }, 401);
      const headers = new Headers(request.headers);
      headers.set("X-Player", user.name);
      headers.set("X-Table", socket[1]);
      const tables = socket[1] === "dice" ? env.DICE : socket[1] === "roulette" ? env.ROULETTE : env.TABLES;
      return tables.get(tables.idFromName(socket[1])).fetch(new Request(request, { headers }));
    }

    if (request.method === "GET" && pathname === "/api/leaderboard") {
      const user = token && (await accounts.whoami(token));
      if (!user) return json({ error: "Not logged in." }, 401);
      return json({ ...user, owner: isOwner(user), players: await accounts.leaderboard(), winners: await accounts.winsBoard() });
    }

    // Everyone else gets the same answer as for a page that does not exist.
    if (request.method === "GET" && pathname === "/api/admin") {
      const user = token && (await accounts.whoami(token));
      if (!isOwner(user)) return json({ error: "Not found." }, 404);
      return json({ ...user, accounts: await accounts.allAccounts() });
    }

    if (request.method !== "POST") return json({ error: "Not found." }, 404);
    if (request.headers.get("Origin") !== origin) return json({ error: "Blocked." }, 403);

    if (pathname === "/api/logout") {
      if (token) await accounts.logout(token);
      return json({ ok: true }, 200, { "Set-Cookie": cookie("", 0) });
    }

    if (pathname === "/api/admin/bankroll") {
      const user = token && (await accounts.whoami(token));
      if (!isOwner(user)) return json({ error: "Not found." }, 404);
      const change = await request.json().catch(() => null);
      const amount = change?.bankroll;
      if (!Number.isInteger(amount) || amount < 0 || amount > MAX_BANKROLL) return json({ error: "Enter a whole number." }, 400);
      const result = await accounts.setBankroll(String(change.name), amount);
      return result.error ? json({ error: result.error }, 404) : json(result);
    }

    if (pathname === "/api/admin/delete") {
      const user = token && (await accounts.whoami(token));
      if (!isOwner(user)) return json({ error: "Not found." }, 404);
      const name = String((await request.json().catch(() => null))?.name ?? "");
      const at = (binding, id) => binding.get(binding.idFromName(id));
      const roulette = at(env.ROULETTE, "roulette");
      // A seated player may have chips in a hand that is still being played.
      const tables = [at(env.TABLES, "blackjack"), at(env.TABLES, "vip"), at(env.DICE, "dice"), roulette];
      const seated = await Promise.all(tables.map((table) => table.isSeated(name)));
      if (seated.includes(true)) return json({ error: `${name} is at a table. Try again after they leave.` }, 409);
      const result = await accounts.deleteAccount(name);
      if (result.error) return json({ error: result.error }, 404);
      await roulette.forget(name);
      return json(result);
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
      // Longer names would not fit in the header. Older accounts can still log in.
      if (name.length > 10) return json({ error: "Username: 10 characters at most." }, 400);
      result = await accounts.signup(name, pin);
    } else {
      result = await accounts.login(name, pin);
    }
    if (result.error) return json({ error: result.error }, 401);
    return json({ name: result.name }, 200, { "Set-Cookie": cookie(result.token, SESSION_DAYS * 86400) });
  },
};
