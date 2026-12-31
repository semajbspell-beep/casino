// Drives the table with stacked cards to check the rare cases. node test/rules.mjs
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
const dir = new URL("./.tmp/", import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL("table.mjs", dir), readFileSync(new URL("../src/table.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }")
  .replace('"./blackjack.js"', '"../../src/blackjack.js"')
  .replace('"./strategy.js"', '"../../src/strategy.js"'));
const { Table } = await import(new URL("table.mjs", dir));
const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) process.exitCode = 1; };

async function make(names, stake = "low", start = 10000) {
  const money = Object.fromEntries(names.map((n) => [n, start]));
  const accounts = {
    account: (n) => ({ bankroll: money[n] }),
    bet: (n, x) => (money[n] < x ? { ok: false, bankroll: money[n] } : { ok: true, bankroll: (money[n] -= x), week: 1 }),
    settle: (n, _stake, back) => ({ bankroll: (money[n] += back) }),
    setCount() {},
  };
  const ctx = { blockConcurrencyWhile: (f) => f(), getWebSockets: () => [],
    storage: { get: async () => null, put: async () => {}, setAlarm: async () => {}, deleteAlarm: async () => {} } };
  const t = new Table(ctx, { ACCOUNTS: { idFromName: () => 0, get: () => accounts } });
  await null;
  t.id = "blackjack";
  const act = (n, m) => t.run(async () => { const e = await t.handle(n, m); if (e) t.lastError = e; });
  for (const [i, n] of names.entries()) await act(n, { t: "sit", seat: i, stake });
  const timeout = () => { t.s.deadline = Date.now() - 1; return t.alarm(); };
  // Cards in the order they will be dealt: A=0, 2=1 ... 10=9, K=12.
  const stack = (...ranks) => { t.s.shoe = [...Array(100).fill(1), ...ranks.map((r) => r - 1).reverse()]; };
  return { t, act, money, timeout, stack };
}

{ // dealer blackjack under an ace, one player insures
  const { t, act, money, stack } = await make(["x", "y"]);
  stack(10, 9, 1, 9, 8, 13);
  await act("x", { t: "bet", amount: 100 }); await act("y", { t: "bet", amount: 100 });
  check(t.s.phase === "insurance", "insurance offered on an ace");
  await act("x", { t: "insurance", take: true }); await act("y", { t: "insurance", take: false });
  check(t.s.peek.blackjack && t.s.phase === "payout", "dealer checks and finds blackjack");
  check(money.x === 10000 && money.y === 9900, "insurance pays 2 to 1");
}
{ // no blackjack under a ten
  const { t, act, stack } = await make(["x"]);
  stack(10, 13, 9, 7);
  await act("x", { t: "bet", amount: 100 });
  check(t.s.peek.up === "ten" && !t.s.peek.blackjack && t.s.phase === "turns", "dealer checks under a ten");
  check(t.view("x").dealer[1].c === null, "hole card is not sent");
}
{ // player blackjack pays 3:2
  const { act, money, stack } = await make(["x"]);
  stack(1, 9, 13, 8);
  await act("x", { t: "bet", amount: 25 });
  check(money.x === 10037.5, "blackjack pays 3 to 2");
}
{ // dealer stands on soft 17
  const { t, act, stack } = await make(["x"]);
  stack(10, 1, 9, 6, 5);
  await act("x", { t: "bet", amount: 100 });
  await act("x", { t: "insurance", take: false });
  await act("x", { t: "action", a: "stand" });
  check(t.s.dealer.length === 2, "dealer stands on soft 17");
}
{ // split aces get one card each; double after split
  const { t, act, money, stack } = await make(["x"]);
  stack(1, 6, 1, 10, 13, 9, 10);
  await act("x", { t: "bet", amount: 100 }); await act("x", { t: "action", a: "split" });
  check(t.s.phase === "payout" && t.s.seats[0].hands.every((h) => h.cards.length === 2), "split aces get one card each");
  check(money.x === 10200, "split 21 pays 1 to 1");
  const two = await make(["x"]);
  two.stack(8, 6, 8, 10, 3, 10, 2, 10);
  await two.act("x", { t: "bet", amount: 100 }); await two.act("x", { t: "action", a: "split" });
  await two.act("x", { t: "action", a: "double" });
  check(two.t.s.seats[0].hands[0].bet === 200 && !two.t.lastError, "double after split allowed");
}
{ // three timeouts in a row remove the player
  const { t, timeout } = await make(["x"]);
  await timeout(); await timeout();
  check(t.count() === 1, "still seated after two timeouts");
  await timeout();
  check(t.count() === 0 && t.s.phase === "idle" && !t.s.deadline, "removed after three, table sleeps");
}
{ // turn timeout stands the hand
  const { t, act, timeout, stack } = await make(["x"]);
  stack(10, 9, 6, 8);
  await act("x", { t: "bet", amount: 100 }); await timeout();
  check(t.s.phase === "payout" && t.s.seats[0].hands[0].cards.length === 2, "timeout auto-stands");
}
{ // leaving
  const a = await make(["x", "y"]);
  await a.act("x", { t: "bet", amount: 100 }); await a.act("x", { t: "leave" });
  check(a.money.x === 10000 && a.t.count() === 1, "leaving before the deal returns the bet");
  const b = await make(["x", "y"]);
  b.stack(10, 10, 9, 9, 6, 8);
  await b.act("x", { t: "bet", amount: 100 }); await b.act("y", { t: "bet", amount: 100 });
  await b.act("x", { t: "leave" });
  check(b.t.s.turn.seat === 1, "leaving mid-hand stands and moves on");
  await b.act("y", { t: "action", a: "stand" }); await b.timeout();
  check(b.t.count() === 1 && b.money.x === 10100, "leaver is paid and the seat frees");
}
{ // going broke
  const { t, act, stack, timeout } = await make(["x"], "low", 100);
  stack(10, 9, 6, 9);
  await act("x", { t: "bet", amount: 100 }); await act("x", { t: "action", a: "stand" }); await timeout();
  check(t.count() === 0, "a broke player is stood up");
}
rmSync(dir, { recursive: true, force: true });
