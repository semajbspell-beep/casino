// Drives the roulette table with chosen numbers. node test/roulette.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { BETS, returns } from "../public/roulette-bets.js";
const dir = new URL("./.tmp/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("roulette.mjs", dir), readFileSync(new URL("../src/roulette.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }")
  .replace('"../public/roulette-bets.js"', '"../../public/roulette-bets.js"'));
const { RouletteTable } = await import(new URL("roulette.mjs", dir));
const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) process.exitCode = 1; };

const sizes = {};
for (const bet of BETS.values()) sizes[bet.numbers.length] = (sizes[bet.numbers.length] || 0) + 1;
check(sizes[1] === 37 && sizes[2] === 60 && sizes[3] === 14 && sizes[4] === 23 && sizes[6] === 11 && sizes[12] === 6 && sizes[18] === 6,
  "single-zero layout has every bet");
// Every bet must have the same house edge: 1 number in 37.
check([...BETS.keys()].every((id) => {
  let back = 0;
  for (let n = 0; n <= 36; n++) back += returns(id, 1, n);
  return Math.abs(back - 36) < 1e-9;
}), "every bet returns 36 of 37");

async function make(names, start = 10000) {
  const money = Object.fromEntries(names.map((n) => [n, start]));
  let house = 0;
  const accounts = {
    account: (n) => ({ bankroll: money[n] }),
    bet: (n, x) => (money[n] < x ? { ok: false, bankroll: money[n] } : { ok: true, bankroll: (money[n] -= x), week: 1 }),
    settle: (n, stake, back, week, played) => { if (played) house += stake - back; return { bankroll: (money[n] += back) }; },
    setCount() {},
  };
  const ctx = { blockConcurrencyWhile: (f) => f(), getWebSockets: () => [],
    storage: { get: async () => null, put: async () => {}, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const t = new RouletteTable(ctx, { ACCOUNTS: { idFromName: () => 0, get: () => accounts } });
  await null;
  const act = (n, m) => t.run(async () => { t.lastError = await t.handle(n, m); });
  for (const n of names) await t.run(() => t.join(n));
  const timeout = () => { t.s.deadline = Date.now() - 1; return t.alarm(); };
  return { t, act, money, timeout, house: () => house };
}

{
  const { t, act, money, timeout, house } = await make(["x", "y"]);
  check(t.s.phase === "waiting" && !t.s.deadline, "table waits for a first bet");
  await act("x", { t: "chip", spot: "17", amount: 100 });
  check(t.s.phase === "betting" && t.s.deadline && money.x === 9900, "first chip starts the clock and leaves the bankroll");
  await act("x", { t: "chip", spot: "red", amount: 500 });
  await act("x", { t: "undo" });
  check(money.x === 9900, "undo returns the last chip");
  await act("x", { t: "clear" });
  check(money.x === 10000 && t.s.phase === "waiting" && !t.s.deadline, "clearing everything stops the clock");
  for (const m of [["17", 100], ["17-20", 50], ["black", 25]]) await act("x", { t: "chip", spot: m[0], amount: m[1] });
  await act("x", { t: "chip", spot: "1", amount: 1000 }); await act("x", { t: "chip", spot: "2", amount: 1000 });
  await act("x", { t: "chip", spot: "3", amount: 500 });
  check(t.lastError === "2,500 is the most per spin.", "2,500 limit");
  await act("x", { t: "chip", spot: "17-99", amount: 25 });
  check(t.lastError === "That bet is not on the table.", "unknown bet refused");
  await act("x", { t: "undo" }); await act("x", { t: "undo" });
  await act("y", { t: "chip", spot: "0", amount: 25 });
  t.spinNumber = () => 17;
  await timeout();
  check(money.x === 10000 - 175 + 3600 + 900 + 50 && money.y === 9975, "straight, split and black pay correctly");
  check(t.s.seats[0].net === 4375 && t.s.seats[1].net === -25 && house() === -4350, "win and loss amounts recorded");
  await act("x", { t: "chip", spot: "1", amount: 25 });
  check(t.lastError === "No more bets.", "no bets while spinning");
  await timeout();
  check(t.s.phase === "waiting" && !t.s.seats[0].history.length, "board clears after the spin");
  const before = money.x;
  await act("x", { t: "redo" });
  check(money.x === before - 175 && t.s.seats[0].history.length === 3, "redo places last spin's chips");
  await act("x", { t: "redo" });
  check(money.x === before - 175, "redo cannot double up");
  await act("x", { t: "leave" });
  check(t.count() === 2 && t.s.phase === "betting", "a leaver keeps the seat until the spin");
  await timeout(); await timeout();
  check(t.count() === 1 && t.seatOf("x") < 0, "then the leaver is freed; one idle spin does not remove the other");
}
{
  const { t } = await make(["a", "b", "c", "d", "e", "f"]);
  check(t.count() === 5 && t.seatOf("f") < 0, "five seats; a sixth player watches");
}
{
  const { t, act, timeout } = await make(["x", "y"]);
  await act("y", { t: "accept" });
  check(t.s.phase === "waiting", "accept does nothing before a bet");
  await act("x", { t: "chip", spot: "red", amount: 25 });
  await act("x", { t: "accept" });
  check(t.s.phase === "betting", "waits for the player without a bet too");
  await act("x", { t: "chip", spot: "red", amount: 25 });
  await act("y", { t: "accept" });
  check(t.s.phase === "betting", "a new chip takes back your accept");
  await act("x", { t: "accept" });
  check(t.s.phase === "spinning", "spins as soon as everyone accepts");
  await timeout();
  check(t.count() === 2 && !t.s.seats[0].accepted, "one spin without a bet is allowed");
  await act("x", { t: "chip", spot: "red", amount: 25 });
  await timeout();
  check(t.s.phase === "spinning", "the clock still spins without accepts");
  await timeout();
  check(t.count() === 1 && t.seatOf("y") < 0, "removed after two spins without a bet");
}
{
  const { t, act, timeout } = await make(["x", "y"]);
  const spin = async (n) => { t.spinNumber = () => n; await act("x", { t: "chip", spot: "red", amount: 25 }); await act("y", { t: "chip", spot: "black", amount: 25 }); await timeout(); await timeout(); };
  await spin(1); await spin(2); await spin(3);
  check(t.view("x").numbers.join() === "1,2,3" && t.view("x").total === 25 && t.view("y").total === -25, "history and session totals");
  await act("x", { t: "leave" });
  await t.run(() => t.join("z"));
  check(t.view("z").numbers.length === 3 && t.view("z").total === 0, "later players see the session history");
  await t.run(() => t.join("x"));
  check(t.view("x").total === 25, "a returning player keeps their total");
  for (const n of ["x", "y", "z"]) await act(n, { t: "leave" });
  await t.run(() => t.join("z"));
  check(t.view("z").numbers.length === 0 && t.view("x").total === 0, "an emptied table starts a new session");
}
rmSync(dir, { recursive: true, force: true });
