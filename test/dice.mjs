// Drives the dice table with chosen rolls. node test/dice.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
const dir = new URL("./.tmp/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("dice.mjs", dir), readFileSync(new URL("../src/dice.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }"));
const { DiceTable, outcome } = await import(new URL("dice.mjs", dir));
const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) process.exitCode = 1; };

const tally = { win: 0, lose: 0, pass: 0 };
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) tally[outcome([a, b])]++;
check(tally.win === 5 && tally.lose === 5 && tally.pass === 26, "5 winning, 5 losing, 26 passing rolls of 36");

async function make(names, start = 10000) {
  const money = Object.fromEntries(names.map((n) => [n, start]));
  const accounts = {
    account: (n) => ({ bankroll: money[n] }),
    bet: (n, x) => (money[n] < x ? { ok: false, bankroll: money[n] } : { ok: true, bankroll: (money[n] -= x), week: 1 }),
    settle: (n, _stake, back) => ({ bankroll: (money[n] += back) }),
    setCount() {},
  };
  const ctx = { blockConcurrencyWhile: (f) => f(), getWebSockets: () => [],
    storage: { get: async () => null, put: async () => {}, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const t = new DiceTable(ctx, { ACCOUNTS: { idFromName: () => 0, get: () => accounts } });
  await null;
  const act = (n, m) => t.run(async () => { const e = await t.handle(n, m); if (e) t.lastError = e; });
  for (const [i, n] of names.entries()) await act(n, { t: "sit", seat: i });
  const timeout = () => { t.s.deadline = Date.now() - 1; return t.alarm(); };
  const next = (...dice) => { t.rollDice = () => dice; };
  return { t, act, money, timeout, next };
}

{ // pass, pass back, then a win
  const { t, act, money, timeout, next } = await make(["x", "y"]);
  check(t.s.phase === "propose" && t.s.holder === 0, "first to sit gets the dice");
  await act("x", { t: "offer", amount: 1001 });
  check(t.lastError === "Bet 25/1,000." && t.s.phase === "propose", "over 1,000 refused");
  await act("x", { t: "offer", amount: 500 });
  await act("y", { t: "answer", accept: true });
  check(money.x === 9500 && money.y === 9500 && t.s.roller === 0, "both bets taken, holder rolls first");
  await act("y", { t: "roll", power: 1 });
  check(t.s.roll === null, "the other player cannot roll out of turn");
  next(2, 3); await act("x", { t: "roll", power: 0.9 });
  check(t.s.roller === 1, "no decision passes the dice");
  next(1, 4); await act("y", { t: "roll", power: 0.1 });
  check(t.s.roller === 0, "dice return to the original roller");
  next(1, 4); await act("x", { t: "roll" });
  next(5, 6); await act("y", { t: "roll" });
  check(money.y === 10500 && money.x === 9500 && t.s.holder === 1, "winner is paid and keeps the dice");
  await timeout();
  await act("y", { t: "offer", amount: 25 });
  check(t.s.target === 0, "winner offers to the player on their right");
  await act("x", { t: "answer", accept: true });
  next(1, 2); await act("y", { t: "roll" });
  check(money.x === 9525 && money.y === 10475 && t.s.holder === 0, "a losing roll pays the other player");
}
{ // two players cannot agree
  const { t, act } = await make(["x", "y"]);
  for (let i = 0; i < 4; i++) { await act("x", { t: "offer", amount: 100 }); await act("y", { t: "answer", accept: false }); }
  check(t.count() === 2 && t.s.holder === 0 && t.s.phase === "propose", "holder keeps the dice after four declines");
  await act("x", { t: "offer", amount: 100 }); await act("y", { t: "answer", accept: false });
  check(t.count() === 0 && t.s.phase === "idle" && !t.s.deadline, "fifth decline removes both");
}
{ // three players: a declined offer moves right
  const { t, act, timeout } = await make(["x", "y", "z"]);
  // x got the dice when y sat down.
  await act("x", { t: "offer", amount: 100 });
  await act("y", { t: "answer", accept: false });
  check(t.s.phase === "offer" && t.s.target === 2, "offer moves to the next player");
  await timeout();
  check(t.s.phase === "propose" && t.s.holder === 0 && t.count() === 3, "all declined: holder offers again");
}
{ // timeouts and leaving
  const { t, act, money, timeout, next } = await make(["x", "y"]);
  await act("x", { t: "offer", amount: 100 }); await act("y", { t: "answer", accept: true });
  next(2, 3); await timeout();
  check(t.s.roll.dice.join() === "2,3" && t.s.roller === 1, "dice roll themselves after the clock");
  await act("y", { t: "leave" });
  next(6, 6); await timeout();
  check(money.y === 10100 && money.x === 9900, "a bet still finishes after a player leaves");
  await timeout();
  check(t.count() === 1 && t.s.phase === "idle", "table waits for a second player");
}
rmSync(dir, { recursive: true, force: true });
