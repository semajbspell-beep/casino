// Single-zero roulette. The server takes every chip and picks the number before the wheel moves.
import { DurableObject } from "cloudflare:workers";
import { BETS, returns } from "../public/roulette-bets.js";

export const ROULETTE_SEATS = 5;
export const CHIPS = [25, 50, 100, 500, 1000];
export const MAX_SPIN = 2500; // per player

const BET_MS = 30000; // starts with the first chip
const SPIN_MS = 7500; // how long the phones animate the wheel
const SHOW_MS = 4500;
const MAX_IDLE = 2; // spins without a bet before a player is removed
const MAX_HISTORY = 500;

function pickNumber() {
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte); while (byte[0] >= 222); // 222 = 37 * 6, so every number is equally likely
  return byte[0] % 37;
}

const total = (p) => p.history.reduce((sum, [, amount]) => sum + amount, 0);
const empty = () => ({ seats: Array(ROULETTE_SEATS).fill(null), phase: "waiting", deadline: 0, week: 0, round: 0, number: null, numbers: [], totals: {} });

export class RouletteTable extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.queue = Promise.resolve();
    this.ctx.blockConcurrencyWhile(async () => {
      this.s = (await ctx.storage.get("state")) || empty();
    });
  }

  get accounts() {
    return this.env.ACCOUNTS.get(this.env.ACCOUNTS.idFromName("main"));
  }

  // Run one change at a time, then save and tell everyone.
  run(work) {
    const next = this.queue.then(async () => {
      const before = this.count();
      await work();
      await this.ctx.storage.put("state", this.s);
      if (this.s.deadline) await this.ctx.storage.setAlarm(this.s.deadline);
      else await this.ctx.storage.deleteAlarm();
      if (this.count() !== before) await this.accounts.setCount("roulette", this.count());
      this.broadcast();
    });
    this.queue = next.catch((error) => console.error(error));
    return next;
  }

  count() {
    return this.s.seats.filter(Boolean).length;
  }

  seatOf(name) {
    return this.s.seats.findIndex((p) => p?.name === name);
  }

  isSeated(name) {
    return this.seatOf(name) >= 0;
  }

  // Drops a deleted player's session total, so a reused name starts clean.
  forget(name) {
    return this.run(() => { delete this.s.totals?.[name]; });
  }

  // Nobody picks a seat: you get the first free one.
  async join(name) {
    if (this.seatOf(name) >= 0) {
      this.s.seats[this.seatOf(name)].leaving = false;
      return;
    }
    const free = this.s.seats.indexOf(null);
    if (free < 0) return;
    const { bankroll } = await this.accounts.account(name);
    // A new session starts when someone sits down at an empty table.
    if (!this.count()) Object.assign(this.s, { numbers: [], totals: {} });
    // Someone arriving while bets are open is not counted as idle for that spin.
    this.s.seats[free] = { name, bankroll, history: [], last: [], net: null, leaving: false,
      accepted: false, idle: 0, fresh: this.s.phase !== "waiting" };
  }

  async fetch(request) {
    const name = request.headers.get("X-Player");
    if (request.headers.get("Upgrade") !== "websocket" || !name) return new Response("Not found", { status: 404 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    const { bankroll } = await this.accounts.account(name);
    server.serializeAttachment({ name, bankroll });
    await this.run(() => this.join(name));
    return new Response(null, { status: 101, webSocket: client });
  }

  view(you, bankroll) {
    const s = this.s;
    const seat = this.seatOf(you);
    return {
      t: "state", you: seat, bankroll: seat >= 0 ? s.seats[seat].bankroll : bankroll,
      phase: s.phase, msLeft: s.deadline ? Math.max(0, s.deadline - Date.now()) : 0, round: s.round, number: s.number, max: MAX_SPIN,
      numbers: s.numbers || [], total: s.totals?.[you] ?? 0,
      redo: seat >= 0 && !s.seats[seat].history.length && s.seats[seat].last.length > 0,
      seats: s.seats.map((p) => {
        if (!p) return null;
        const bets = {};
        for (const [spot, amount] of p.history) bets[spot] = (bets[spot] || 0) + amount;
        return { name: p.name, bankroll: p.bankroll, bets, net: p.net, accepted: p.accepted };
      }),
    };
  }

  send(ws) {
    const { name, bankroll } = ws.deserializeAttachment();
    try { ws.send(JSON.stringify(this.view(name, bankroll))); } catch { /* closed */ }
  }

  broadcast() {
    for (const ws of this.ctx.getWebSockets()) this.send(ws);
  }

  tell(name, message, t = "error") {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.deserializeAttachment().name !== name) continue;
      try { ws.send(JSON.stringify({ t, message })); } catch { /* closed */ }
    }
  }

  async webSocketMessage(ws, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const { name } = ws.deserializeAttachment();
    await this.run(async () => {
      const error = await this.handle(name, message);
      if (error) this.tell(name, error);
      const seat = this.seatOf(name);
      if (seat >= 0) ws.serializeAttachment({ name, bankroll: this.s.seats[seat].bankroll });
    });
  }

  async webSocketClose(ws) {
    const { name } = ws.deserializeAttachment();
    try { ws.close(1000); } catch { /* already closed */ }
    const elsewhere = this.ctx.getWebSockets().some((o) => o !== ws && o.deserializeAttachment().name === name);
    if (!elsewhere) await this.run(() => this.leave(name));
  }

  // Everyone seated has pressed Accept. Players who have left are not waited for.
  agreed() {
    return this.s.phase === "betting" && this.s.seats.every((p) => !p || p.leaving || p.accepted);
  }

  // A player with chips down keeps the seat until the spin is paid.
  async leave(name) {
    const at = this.seatOf(name);
    if (at < 0) return;
    if (this.s.seats[at].history.length && this.s.phase === "betting") this.s.seats[at].leaving = true;
    else this.s.seats[at] = null;
    if (this.agreed()) await this.spin();
  }

  async handle(name, m) {
    const s = this.s;
    if (m.t === "leave") return this.leave(name);
    const seat = s.seats[this.seatOf(name)];
    if (!seat) return "The table is full.";
    if (!["chip", "undo", "clear", "redo", "accept"].includes(m.t)) return;
    if (s.phase === "spinning") return "No more bets.";

    if (m.t === "accept") {
      if (s.phase !== "betting") return;
      seat.accepted = true;
      if (this.agreed()) await this.spin();
      return;
    }
    if (m.t === "chip") {
      if (!BETS.has(m.spot) || !CHIPS.includes(m.amount)) return "That bet is not on the table.";
      return this.place(seat, [[m.spot, m.amount]]);
    }
    if (m.t === "redo") {
      if (seat.history.length || !seat.last.length) return;
      return this.place(seat, seat.last);
    }
    const back = m.t === "undo" ? seat.history.splice(-1) : seat.history.splice(0);
    const amount = back.reduce((sum, [, chip]) => sum + chip, 0);
    if (!amount) return;
    seat.accepted = false; // changing your chips takes back your Accept
    seat.bankroll = (await this.accounts.settle(name, amount, amount, s.week, false)).bankroll;
    // With no chips left anywhere, the table goes back to waiting.
    if (!s.seats.some((p) => p?.history.length)) {
      for (const p of s.seats) if (p) p.accepted = false;
      Object.assign(s, { phase: "waiting", deadline: 0 });
    }
  }

  async place(seat, chips) {
    const s = this.s;
    const amount = chips.reduce((sum, [, chip]) => sum + chip, 0);
    if (total(seat) + amount > MAX_SPIN) return `${MAX_SPIN.toLocaleString("en-US")} is the most per spin.`;
    const result = await this.accounts.bet(seat.name, amount);
    seat.bankroll = result.bankroll;
    if (!result.ok) return "Not enough chips.";
    s.week = result.week;
    seat.history.push(...chips.map(([spot, chip]) => [spot, chip]));
    seat.accepted = false;
    if (s.phase === "waiting") {
      for (const p of s.seats) if (p) p.net = null;
      Object.assign(s, { phase: "betting", number: null, deadline: Date.now() + BET_MS });
    }
  }

  spinNumber() {
    return pickNumber();
  }

  async spin() {
    const s = this.s;
    const number = this.spinNumber();
    s.numbers = [...(s.numbers || []), number].slice(-MAX_HISTORY);
    s.totals ||= {};
    for (const p of s.seats) {
      if (!p) continue;
      if (p.history.length) p.idle = 0;
      else if (!p.fresh) p.idle++;
      p.fresh = false;
      if (!p.history.length) continue;
      const stake = total(p);
      const back = p.history.reduce((sum, [spot, amount]) => sum + returns(spot, amount, number), 0);
      p.bankroll = (await this.accounts.settle(p.name, stake, back, s.week, true)).bankroll;
      p.net = back - stake;
      s.totals[p.name] = (s.totals[p.name] || 0) + p.net; // kept if they leave and come back
    }
    Object.assign(s, { phase: "spinning", number, round: s.round + 1, deadline: Date.now() + SPIN_MS + SHOW_MS });
  }

  async alarm() {
    await this.run(async () => {
      const s = this.s;
      if (!s.deadline || Date.now() < s.deadline) return; // run() sets the alarm again
      if (s.phase === "betting") return this.spin();
      for (const [i, p] of s.seats.entries()) {
        if (!p) continue;
        if (p.history.length) p.last = p.history;
        p.history = [];
        p.net = null;
        p.accepted = false;
        p.fresh = false;
        if (p.idle >= MAX_IDLE && !p.leaving) this.tell(p.name, "Removed after 2 spins without a bet.", "kick");
        if (p.leaving || p.idle >= MAX_IDLE) s.seats[i] = null;
      }
      Object.assign(s, { phase: "waiting", deadline: 0 });
    });
  }
}
