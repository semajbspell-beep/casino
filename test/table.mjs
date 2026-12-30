// Run `npm run dev` with INVITE_CODE=test, then: node test/table.mjs
const B = "http://localhost:8787";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { console.log((ok ? "ok   " : "FAIL ") + what); if (!ok) process.exitCode = 1; };

async function player(name) {
  const res = await fetch(B + "/api/signup", { method: "POST", headers: { Origin: B, "Content-Type": "application/json" },
    body: JSON.stringify({ name, pin: "1234", invite: "test" }) });
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const p = { name, cookie, state: null, errors: [] };
  p.join = async (table) => {
    p.ws = new WebSocket(`ws://localhost:8787/api/table/${table}`, { headers: { Origin: B, Cookie: cookie } });
    p.ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === "error") p.errors.push(m.message); else p.state = m; };
    await new Promise((ok, bad) => { p.ws.onopen = ok; p.ws.onerror = bad; });
    await sleep(100);
  };
  p.send = async (m) => { p.ws.send(JSON.stringify(m)); await sleep(150); };
  p.get = async (path) => (await fetch(B + path, { headers: { Cookie: cookie } })).json();
  return p;
}

const tag = String(Math.floor(Math.random() * 1e5));
const players = [await player("a" + tag), await player("b" + tag)];
const [a, b] = players;
await a.join("blackjack"); await b.join("blackjack");
await a.send({ t: "sit", seat: 0, stake: "low" });
await b.send({ t: "sit", seat: 0, stake: "high" });
check(b.errors.includes("That seat is taken."), "a taken seat is refused");
await b.send({ t: "sit", seat: 1, stake: "high" });
check(a.state.phase === "betting", "betting opens");
await a.send({ t: "bet", amount: 5 });
check(a.errors.some((e) => e.startsWith("Bet ")), "bet below minimum refused");
await a.send({ t: "bet", amount: 100 });
check(a.state.bankroll === 9900, "bet leaves the bankroll at once");
check((await a.get("/api/leaderboard")).players.find((p) => p.name === a.name).profit === 0, "chips in play are not a loss");

const house = async () => (await a.get("/api/leaderboard")).players.find((p) => p.name === "House").profit;
const houseBefore = await house();
const seen = new Set();
for (let hand = 0, steps = 0; hand < 20 && steps < 900; steps++) {
  const s = a.state;
  if (s.phase === "betting") {
    for (const [i, p] of players.entries()) {
      if (p.state.seats[p.state.you] && !p.state.seats[p.state.you].bet) await p.send({ t: "bet", amount: i ? 500 : 25 });
    }
    await sleep(100);
  } else if (s.phase === "insurance") {
    seen.add("insurance");
    for (const p of players) await p.send({ t: "insurance", take: hand % 2 === 0 });
  } else if (s.phase === "turns") {
    const p = players.find((x) => x.state.you === x.state.turn?.seat);
    if (!p) { await sleep(100); continue; }
    check(p.state.dealer[1].c === null || (console.log(p.state.dealer), false), "hole card hidden during turns");
    const h = p.state.seats[p.state.you].hands[p.state.turn.hand];
    const v = (card) => Math.min((card.c % 13) + 1, 10);
    let action = "stand";
    if (h.cards.length === 2 && v(h.cards[0]) === v(h.cards[1]) && p.state.seats[p.state.you].hands.length < 4) action = "split";
    else if (h.cards.length === 2 && !seen.has("double")) action = "double";
    else if (h.cards.reduce((n, c) => n + v(c), 0) < 12) action = "hit";
    seen.add(action);
    await p.send({ t: "action", a: action });
  } else if (s.phase === "payout") {
    hand++;
    const board = (await a.get("/api/leaderboard")).players;
    const total = board.filter((x) => [a.name, b.name, "House"].includes(x.name)).reduce((n, x) => n + x.profit, 0) - houseBefore;
    if (total !== 0) check(false, "house plus players balance to zero, got " + total);
    for (const p of players) check(p.state.bankroll - 10000 === board.find((x) => x.name === p.name).profit || false, "bankroll matches leaderboard");
    while (a.state.phase === "payout") await sleep(250);
  } else await sleep(100);
}
console.log("actions seen:", [...seen].join(", "), "| errors:", [...new Set([...a.errors, ...b.errors])].join(" / "));
const lobby = await a.get("/api/lobby");
check(lobby.tables.find((t) => t.id === "blackjack").players === 2, "lobby counts 2 seated");
check(!lobby.tables.some((t) => t.id === "vip"), "VIP hidden under 75,000");
let refused = false;
await a.join("vip").catch(() => { refused = true; });
check(refused, "VIP connection refused under 75,000");
process.exit();
