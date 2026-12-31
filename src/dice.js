// Two-player dice. Up to five sit; the holder of the dice offers a bet to the player on their right.
import { DurableObject } from "cloudflare:workers";

export const DICE_SEATS = 5;
export const MIN_BET = 25;
export const MAX_BET = 1000;

const ROLL_MS = 30000; // then the dice roll themselves
const PROPOSE_MS = 30000;
const OFFER_MS = 15000; // an ignored offer counts as declined
const MAX_MISSES = 3; // timeouts in a row before a player is removed
const MAX_DECLINES = 5; // with only two players, both are removed
const ANIMATION_MS = 3800; // time the phones need to show a roll
const RESULT_MS = 3000;
const LEFT_MS = 1500; // dice roll quickly for a player who has left

export const outcome = ([a, b]) => {
  const roll = [a, b].sort().join("");
  if (["33", "55", "56", "66"].includes(roll)) return "win";
  if (["11", "22", "12", "44"].includes(roll)) return "lose";
  return "pass";
};

function die() {
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte); while (byte[0] >= 252); // keeps all six faces equally likely
  return (byte[0] % 6) + 1;
}

const empty = () => ({
  seats: Array(DICE_SEATS).fill(null), phase: "idle", deadline: 0,
  holder: null, target: null, roller: null, bet: 0, week: 0, declines: 0, roll: null, rolls: 0, joins: 0, note: "",
});

export class DiceTable extends DurableObject {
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
      if (this.count() !== before) await this.accounts.setCount("dice", this.count());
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

  // The next taken seat to the right.
  rightOf(from, skip = () => false) {
    for (let step = 1; step <= DICE_SEATS; step++) {
      const i = (from + step) % DICE_SEATS;
      const p = this.s.seats[i];
      if (p && !p.leaving && !skip(i, p)) return i;
    }
    return null;
  }

  async fetch(request) {
    const name = request.headers.get("X-Player");
    if (request.headers.get("Upgrade") !== "websocket" || !name) return new Response("Not found", { status: 404 });
    const { bankroll } = await this.accounts.account(name);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ name, bankroll });
    this.send(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  view(you, bankroll) {
    const s = this.s;
    const seat = this.seatOf(you);
    return {
      t: "state", you: seat, bankroll: seat >= 0 ? s.seats[seat].bankroll : bankroll,
      min: MIN_BET, max: MAX_BET, phase: s.phase, msLeft: s.deadline ? Math.max(0, s.deadline - Date.now()) : 0,
      holder: s.holder, target: s.target, roller: s.roller, bet: s.bet, roll: s.roll, note: s.note,
      seats: s.seats.map((p) => p && { name: p.name }),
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
      // Remember the latest bankroll for people who are only watching.
      const seat = this.seatOf(name);
      if (seat >= 0) ws.serializeAttachment({ name, bankroll: this.s.seats[seat].bankroll });
    });
  }

  async webSocketClose(ws) {
    const { name } = ws.deserializeAttachment();
    try { ws.close(1000); } catch { /* already closed */ }
    // While nothing is being played, a closed app gives up its seat.
    await this.run(async () => {
      const at = this.seatOf(name);
      const elsewhere = this.ctx.getWebSockets().some((o) => o !== ws && o.deserializeAttachment().name === name);
      if (this.s.phase === "idle" && at >= 0 && !elsewhere) this.s.seats[at] = null;
    });
  }

  async handle(name, m) {
    const s = this.s;
    const at = this.seatOf(name);
    const seat = s.seats[at];

    if (m.t === "sit") {
      if (seat) return;
      if (!Number.isInteger(m.seat) || m.seat < 0 || m.seat >= DICE_SEATS || s.seats[m.seat]) return "That seat is taken.";
      const { bankroll } = await this.accounts.account(name);
      if (bankroll < MIN_BET) return `You need at least ${MIN_BET} to play.`;
      s.seats[m.seat] = { name, bankroll, misses: 0, leaving: false, since: ++s.joins };
      s.declines = 0;
      if (s.phase === "idle") this.start();
      return;
    }
    if (!seat) return;

    if (m.t === "leave") return this.leave(at);

    if (m.t === "offer") {
      if (s.phase !== "propose" || s.holder !== at) return "It is not your offer.";
      if (!Number.isInteger(m.amount) || m.amount < MIN_BET || m.amount > MAX_BET) {
        return `Bet ${MIN_BET}/${MAX_BET.toLocaleString("en-US")}.`;
      }
      await this.refresh();
      if (seat.bankroll < m.amount) return "Not enough chips.";
      const target = this.rightOf(at, (i, p) => i === at || p.bankroll < m.amount);
      if (target === null) return "Nobody can cover that bet.";
      seat.misses = 0;
      Object.assign(s, { phase: "offer", bet: m.amount, target, note: "", deadline: Date.now() + OFFER_MS });
      return;
    }

    if (m.t === "answer") {
      if (s.phase !== "offer" || s.target !== at) return;
      seat.misses = 0;
      if (!m.accept) return this.declined();
      if (!(await this.take(seat, s.bet))) return "Not enough chips.";
      const holder = s.seats[s.holder];
      if (!(await this.take(holder, s.bet))) {
        seat.bankroll = (await this.accounts.settle(name, s.bet, s.bet, s.week, false)).bankroll;
        return this.propose(s.holder, `${holder.name} cannot cover that bet.`);
      }
      s.declines = 0;
      Object.assign(s, { phase: "roll", roller: s.holder, note: "", deadline: Date.now() + ROLL_MS });
      return;
    }

    if (m.t === "roll") {
      if (s.phase !== "roll" || s.roller !== at) return "It is not your roll.";
      seat.misses = 0;
      const power = Number.isFinite(m.power) ? Math.min(1, Math.max(0, m.power)) : 0.5;
      return this.throwDice(power);
    }
  }

  async alarm() {
    await this.run(async () => {
      const s = this.s;
      if (!s.deadline || Date.now() < s.deadline) return; // run() sets the alarm again
      if (s.phase === "propose") {
        const holder = s.seats[s.holder];
        const next = this.rightOf(s.holder);
        if (++holder.misses >= MAX_MISSES) this.kick(s.holder, "Removed after 3 timeouts.");
        this.propose(next, `${holder.name} passed the dice.`);
      } else if (s.phase === "offer") {
        const p = s.seats[s.target];
        const from = s.target;
        if (++p.misses >= MAX_MISSES) this.kick(from, "Removed after 3 timeouts.");
        await this.declined(p.name, from);
      } else if (s.phase === "roll") {
        const p = s.seats[s.roller];
        if (!p.leaving && ++p.misses >= MAX_MISSES) {
          p.leaving = true;
          this.tell(p.name, "Removed after 3 timeouts.", "kick");
        }
        await this.throwDice(0.5);
      } else if (s.phase === "result") {
        for (const [i, p] of s.seats.entries()) if (p?.leaving) s.seats[i] = null;
        await this.refresh();
        for (const [i, p] of s.seats.entries()) {
          if (p && p.bankroll < MIN_BET) this.kick(i, "Not enough chips to keep playing.");
        }
        this.propose(s.holder, "");
      }
    });
  }

  async refresh() {
    for (const p of this.s.seats) if (p) p.bankroll = (await this.accounts.account(p.name)).bankroll;
  }

  kick(i, why) {
    this.tell(this.s.seats[i].name, why, "kick");
    this.s.seats[i] = null;
    this.s.declines = 0;
  }

  // Give the dice to whoever sat down first.
  start() {
    const waiting = this.s.seats.map((p, i) => [p, i]).filter(([p]) => p).sort((a, b) => a[0].since - b[0].since);
    if (waiting.length >= 2) this.propose(waiting[0][1], "");
  }

  propose(holder, note) {
    const s = this.s;
    if (this.count() < 2) return this.idle();
    if (holder === null || !s.seats[holder]) holder = this.rightOf(holder ?? -1);
    Object.assign(s, { phase: "propose", holder, target: null, roller: null, bet: 0, note, deadline: Date.now() + PROPOSE_MS });
  }

  idle() {
    Object.assign(this.s, { phase: "idle", deadline: 0, holder: null, target: null, roller: null, bet: 0, note: "", declines: 0 });
  }

  // With three or more the offer moves right. With two, the holder may offer again, five times.
  async declined(name = this.s.seats[this.s.target].name, from = this.s.target) {
    const s = this.s;
    const note = `${name} declined.`;
    if (this.count() === 2 && s.seats[from]) {
      if (++s.declines >= MAX_DECLINES) {
        for (const [i, p] of s.seats.entries()) if (p) this.kick(i, "No agreement after 5 offers.");
        return this.idle();
      }
      return this.propose(s.holder, note);
    }
    await this.refresh();
    // Stop once the offer has gone all the way around to the holder.
    for (let i = (from + 1) % DICE_SEATS; i !== s.holder; i = (i + 1) % DICE_SEATS) {
      const p = s.seats[i];
      if (!p || p.leaving || p.bankroll < s.bet) continue;
      Object.assign(s, { phase: "offer", target: i, note, deadline: Date.now() + OFFER_MS });
      return;
    }
    this.propose(s.holder, note);
  }

  async leave(at) {
    const s = this.s;
    const playing = (s.phase === "roll") && (at === s.holder || at === s.target);
    if (playing) { // the bet is on: the dice finish without them
      s.seats[at].leaving = true;
      if (s.roller === at) s.deadline = Date.now() + LEFT_MS;
      return;
    }
    const name = s.seats[at].name;
    const next = this.rightOf(at);
    s.seats[at] = null;
    s.declines = 0;
    if (this.count() < 2) {
      if (s.phase !== "result") this.idle();
      return;
    }
    if (s.phase === "offer" && s.target === at) return this.declined(name, at);
    if ((s.phase === "propose" || s.phase === "offer") && s.holder === at) return this.propose(next, `${name} left.`);
    if (s.phase === "result" && s.holder === at) s.holder = next;
  }

  async take(seat, amount) {
    const result = await this.accounts.bet(seat.name, amount);
    seat.bankroll = result.bankroll;
    if (!result.ok) return false;
    this.s.week = result.week;
    return true;
  }

  rollDice() {
    return [die(), die()];
  }

  async throwDice(power) {
    const s = this.s;
    const dice = this.rollDice();
    const result = outcome(dice);
    const roller = s.roller;
    const other = roller === s.holder ? s.target : s.holder;
    s.roll = { id: ++s.rolls, seat: roller, name: s.seats[roller].name, dice, power, result, bet: s.bet };
    if (result === "pass") {
      s.roller = other;
      s.deadline = Date.now() + ANIMATION_MS + (s.seats[other].leaving ? LEFT_MS : ROLL_MS);
      return;
    }
    const winner = result === "win" ? roller : other;
    for (const i of [roller, other]) {
      const p = s.seats[i];
      p.bankroll = (await this.accounts.settle(p.name, s.bet, i === winner ? s.bet * 2 : 0, s.week, false)).bankroll;
    }
    s.roll.winner = s.seats[winner].name;
    // The winner keeps the dice. If they have left, the dice move to their right.
    const holder = s.seats[winner].leaving ? this.rightOf(winner) : winner;
    Object.assign(s, { phase: "result", holder, target: null, roller: null, deadline: Date.now() + ANIMATION_MS + RESULT_MS });
  }
}
