import { DurableObject } from "cloudflare:workers";
import * as bj from "./blackjack.js";
import { bookMove } from "./strategy.js";

export const SEATS = 5;
export const VIP_ENTRY = 75000;
export const STAKES = {
  low: { min: 25, max: 1000, label: "Low" },
  high: { min: 500, max: 10000, label: "High" },
  vip: { min: 5000, max: 100000, label: "VIP" },
};

const BET_MS = 20000;
const TURN_MS = 30000;
const INSURANCE_MS = 15000;
const MAX_MISSES = 3; // timeouts in a row before a player is removed
// Time the phones need to animate, added on top of the player's clock.
const CARD_MS = 350;
const DEALER_CARD_MS = 720;
const PEEK_MS = 2000;

const empty = () => ({
  shoe: [], seats: Array(SEATS).fill(null), phase: "idle", deadline: 0,
  dealer: [], holeUp: false, turn: null, peek: null, round: 0, week: 0, nextId: 1, shuffles: 0,
});

export class Table extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.queue = Promise.resolve();
    this.ctx.blockConcurrencyWhile(async () => {
      this.s = (await ctx.storage.get("state")) || empty();
      this.id = (await ctx.storage.get("id")) || null;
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
      if (this.count() !== before) await this.accounts.setCount(this.id, this.count());
      this.broadcast();
    });
    this.queue = next.catch((error) => console.error(error));
    return next;
  }

  count() {
    return this.s.seats.filter(Boolean).length;
  }

  async fetch(request) {
    const name = request.headers.get("X-Player");
    const id = request.headers.get("X-Table");
    if (request.headers.get("Upgrade") !== "websocket" || !name) return new Response("Not found", { status: 404 });
    if (!this.id) { this.id = id; await this.ctx.storage.put("id", id); }
    const { bankroll } = await this.accounts.account(name);
    if (this.id === "vip" && bankroll < VIP_ENTRY && this.seatOf(name) < 0) return new Response("Not found", { status: 404 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ name, bankroll });
    this.send(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  view(you, bankroll) {
    const s = this.s;
    const seat = s.seats.findIndex((p) => p?.name === you);
    return {
      t: "state", table: this.id, you: seat, bankroll: seat >= 0 ? s.seats[seat].bankroll : bankroll,
      stakes: STAKES, phase: s.phase, msLeft: s.deadline ? Math.max(0, s.deadline - Date.now()) : 0,
      round: s.round, turn: s.turn, peek: s.peek, shuffles: s.shuffles,
      // The hole card is never sent until it is turned over.
      dealer: s.dealer.map((card, i) => (i === 1 && !s.holeUp ? { id: card.id, c: null } : card)),
      seats: s.seats.map((p) => p && {
        name: p.name, stake: p.stake, bet: p.bet, hands: p.hands, insurance: p.insurance, leaving: p.leaving,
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

  tell(name, message) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.deserializeAttachment().name !== name) continue;
      try { ws.send(JSON.stringify({ t: "error", message })); } catch { /* closed */ }
    }
  }

  // Tells only this player how their decision compares with basic strategy.
  coach(name, ok, text) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.deserializeAttachment().name !== name) continue;
      try { ws.send(JSON.stringify({ t: "book", ok, text })); } catch { /* closed */ }
    }
  }

  isSeated(name) {
    return this.seatOf(name) >= 0;
  }

  seatOf(name) {
    return this.s.seats.findIndex((p) => p?.name === name);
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

  webSocketClose(ws) {
    // The seat is kept; the turn clock handles players who do not come back.
    try { ws.close(1000); } catch { /* already closed */ }
  }

  async handle(name, m) {
    const s = this.s;
    const at = this.seatOf(name);
    const seat = s.seats[at];

    if (m.t === "sit") {
      if (seat) return;
      if (!Number.isInteger(m.seat) || m.seat < 0 || m.seat >= SEATS || s.seats[m.seat]) return "That seat is taken.";
      const stake = this.id === "vip" ? "vip" : m.stake;
      if (!Object.hasOwn(STAKES, stake) || (this.id !== "vip" && stake === "vip")) return "Pick your stakes.";
      const { bankroll } = await this.accounts.account(name);
      if (this.id === "vip" && bankroll < VIP_ENTRY) return "VIP needs a 75,000 bankroll.";
      if (bankroll < STAKES[stake].min) return `You need at least ${STAKES[stake].min.toLocaleString("en-US")} for these stakes.`;
      s.seats[m.seat] = { name, stake, bankroll, bet: 0, hands: [], insurance: null, misses: 0, leaving: false };
      if (s.phase === "idle") this.openBetting();
      return;
    }
    if (!seat) return;

    if (m.t === "leave") return this.leave(at);

    if (m.t === "bet") {
      if (s.phase !== "betting" || seat.bet) return "Wait for the next hand.";
      const { min, max } = STAKES[seat.stake];
      if (!Number.isInteger(m.amount) || m.amount < min || m.amount > max) {
        return `Bet ${min.toLocaleString("en-US")}/${max.toLocaleString("en-US")}.`;
      }
      if (!(await this.take(seat, m.amount))) return "Not enough chips.";
      seat.bet = m.amount;
      seat.misses = 0;
      if (s.seats.every((p) => !p || p.bet)) await this.deal();
      return;
    }

    if (m.t === "insurance") {
      if (s.phase !== "insurance" || !seat.bet || seat.insurance !== null) return;
      if (m.take && !(await this.take(seat, seat.bet / 2))) return "Not enough chips.";
      seat.insurance = m.take ? seat.bet / 2 : 0;
      seat.misses = 0;
      this.coach(name, !m.take, m.take ? "Incorrect: What are you thinking??" : "Correct");
      if (this.insuranceAnswered()) await this.peek(0);
      return;
    }

    if (m.t === "action") {
      if (s.phase !== "turns" || s.turn.seat !== at) return "It is not your turn.";
      const hand = seat.hands[s.turn.hand];
      let cards = 1;
      // Worked out before the hand changes. A move the player cannot afford is not expected.
      const affordable = seat.bankroll >= hand.bet;
      const book = bookMove(this.plain(hand).cards, s.dealer[0].c, {
        canDouble: affordable && bj.canDouble(this.plain(hand)),
        canSplit: affordable && bj.canSplit(this.plain(hand), seat.hands.length),
      });
      if (m.a === "hit") {
        hand.cards.push(this.draw());
        if (this.value(hand) >= 21) hand.done = true;
      } else if (m.a === "stand") {
        hand.done = true;
        cards = 0;
      } else if (m.a === "double") {
        if (!bj.canDouble(this.plain(hand))) return "You cannot double now.";
        if (!(await this.take(seat, hand.bet))) return "Not enough chips to double.";
        hand.bet *= 2;
        hand.doubled = true;
        hand.cards.push(this.draw());
        hand.done = true;
      } else if (m.a === "split") {
        if (!bj.canSplit(this.plain(hand), seat.hands.length)) return "You cannot split now.";
        if (!(await this.take(seat, hand.bet))) return "Not enough chips to split.";
        const moved = hand.cards.pop();
        seat.hands.splice(s.turn.hand + 1, 0, { cards: [moved], bet: hand.bet, done: false, split: true });
        hand.split = true;
      } else return;
      seat.misses = 0;
      const right = m.a === book;
      this.coach(name, right, right ? "Correct" : `Incorrect: Book says ${book[0].toUpperCase()}${book.slice(1)}`);
      await this.advance(cards);
    }
  }

  async alarm() {
    await this.run(async () => {
      const s = this.s;
      if (!s.deadline) return;
      if (Date.now() < s.deadline) return; // run() sets the alarm again
      if (s.phase === "betting") {
        for (const [i, p] of s.seats.entries()) {
          if (p && !p.bet && ++p.misses >= MAX_MISSES) this.remove(i, "Removed after 3 timeouts.");
        }
        if (s.seats.some((p) => p?.bet)) await this.deal();
        else this.openBetting();
      } else if (s.phase === "insurance") {
        for (const p of s.seats) {
          if (p?.bet && p.insurance === null) { p.insurance = 0; this.miss(p); }
        }
        await this.peek(0);
      } else if (s.phase === "turns") {
        const p = s.seats[s.turn.seat];
        p.hands[s.turn.hand].done = true;
        this.miss(p);
        await this.advance(0);
      } else if (s.phase === "payout") {
        this.openBetting();
      }
    });
  }

  miss(p) {
    if (++p.misses >= MAX_MISSES && !p.leaving) {
      p.leaving = true;
      this.tell(p.name, "Removed after 3 timeouts.");
    }
  }

  remove(i, why) {
    const p = this.s.seats[i];
    if (why) this.tell(p.name, why);
    this.s.seats[i] = null;
  }

  async leave(at) {
    const s = this.s;
    const p = s.seats[at];
    if (s.phase === "betting" && p.bet) {
      // Cards are not out yet, so the bet is returned.
      p.bankroll = (await this.accounts.settle(p.name, p.bet, p.bet, s.week, false)).bankroll;
      this.tell(p.name, "Bet returned.");
      p.bet = 0;
    }
    if (!p.bet) {
      this.remove(at);
      if (s.phase === "betting") {
        if (!this.count()) this.close();
        else if (s.seats.every((q) => !q || q.bet)) await this.deal();
      }
      return;
    }
    // Mid-hand: stand on everything and free the seat after payout.
    p.leaving = true;
    if (s.phase === "insurance" && p.insurance === null) {
      p.insurance = 0;
      if (this.insuranceAnswered()) await this.peek(0);
    } else if (s.phase === "turns" && s.turn.seat === at) {
      await this.advance(0);
    }
  }

  async take(seat, amount) {
    const result = await this.accounts.bet(seat.name, amount);
    seat.bankroll = result.bankroll;
    if (!result.ok) return false;
    // All bets in a round belong to the same week.
    this.s.week = result.week;
    return true;
  }

  close() {
    Object.assign(this.s, { phase: "idle", deadline: 0, dealer: [], turn: null, peek: null, holeUp: false });
  }

  openBetting() {
    const s = this.s;
    for (const [i, p] of s.seats.entries()) {
      if (!p) continue;
      if (p.leaving) { this.remove(i); continue; }
      Object.assign(p, { bet: 0, hands: [], insurance: null });
    }
    if (!this.count()) return this.close();
    Object.assign(s, { phase: "betting", deadline: Date.now() + BET_MS, dealer: [], turn: null, peek: null, holeUp: false });
  }

  draw() {
    if (!this.s.shoe.length) this.shuffle();
    return { id: this.s.nextId++, c: this.s.shoe.pop() };
  }

  shuffle() {
    this.s.shoe = bj.newShoe();
    this.s.shuffles++;
  }

  plain(hand) {
    return { ...hand, cards: hand.cards.map((card) => card.c) };
  }

  value(hand) {
    return bj.total(hand.cards.map((card) => card.c)).value;
  }

  async deal() {
    const s = this.s;
    if (s.shoe.length < bj.RESHUFFLE_AT) this.shuffle();
    s.round++;
    s.dealer = [];
    s.holeUp = false;
    s.peek = null;
    const playing = s.seats.filter((p) => p?.bet);
    for (const p of playing) p.hands = [{ cards: [this.draw()], bet: p.bet, done: false, split: false }];
    s.dealer.push(this.draw());
    for (const p of playing) p.hands[0].cards.push(this.draw());
    s.dealer.push(this.draw());
    for (const p of playing) if (bj.isNatural(this.plain(p.hands[0]))) p.hands[0].done = true;

    const animation = (playing.length * 2 + 2) * CARD_MS;
    const up = s.dealer[0].c;
    if (bj.isAce(up)) {
      // Players who cannot afford insurance are not asked.
      for (const p of playing) p.insurance = p.bankroll >= p.bet / 2 && !p.leaving ? null : 0;
      s.phase = "insurance";
      s.turn = null;
      s.deadline = Date.now() + INSURANCE_MS + animation;
      if (this.insuranceAnswered()) await this.peek(animation);
    } else if (bj.cardValue(up) === 10) {
      await this.peek(animation);
    } else {
      await this.startTurns(animation);
    }
  }

  insuranceAnswered() {
    return this.s.seats.every((p) => !p?.bet || p.insurance !== null);
  }

  // Dealer checks for blackjack under an ace or a ten.
  async peek(animation) {
    const s = this.s;
    const blackjack = bj.total(s.dealer.map((card) => card.c)).value === 21;
    s.peek = { id: s.round, up: bj.isAce(s.dealer[0].c) ? "ace" : "ten", blackjack };
    if (blackjack) {
      s.holeUp = true;
      await this.settle(animation + PEEK_MS);
    } else {
      await this.startTurns(animation + PEEK_MS);
    }
  }

  async startTurns(animation) {
    this.s.phase = "turns";
    this.s.turn = { seat: 0, hand: 0 };
    await this.advance(0, animation);
  }

  // Move to the next hand that still needs a decision.
  async advance(newCards, animation = 0) {
    const s = this.s;
    let cards = newCards;
    for (let i = s.turn.seat; i < SEATS; i++) {
      const p = s.seats[i];
      if (!p?.bet) continue;
      for (let h = i === s.turn.seat ? s.turn.hand : 0; h < p.hands.length; h++) {
        const hand = p.hands[h];
        if (hand.cards.length === 1) { // second card of a split hand
          hand.cards.push(this.draw());
          cards++;
          if (bj.isAce(hand.cards[0].c)) hand.done = true;
        }
        if (this.value(hand) >= 21 || p.leaving) hand.done = true;
        if (!hand.done) {
          s.turn = { seat: i, hand: h };
          s.deadline = Date.now() + TURN_MS + animation + cards * CARD_MS;
          return;
        }
      }
    }
    await this.dealerPlays(animation + cards * CARD_MS);
  }

  async dealerPlays(animation) {
    const s = this.s;
    s.holeUp = true;
    const live = s.seats.some((p) => p?.bet && p.hands.some((h) => this.value(h) <= 21 && !bj.isNatural(this.plain(h))));
    let drawn = 1; // turning over the hole card
    while (live && bj.dealerShouldHit(s.dealer.map((card) => card.c))) {
      s.dealer.push(this.draw());
      drawn++;
    }
    await this.settle(animation + drawn * DEALER_CARD_MS);
  }

  async settle(animation) {
    const s = this.s;
    const dealer = s.dealer.map((card) => card.c);
    const dealerBlackjack = dealer.length === 2 && bj.total(dealer).value === 21;
    for (const p of s.seats) {
      if (!p?.bet) continue;
      let stake = p.insurance || 0;
      let back = dealerBlackjack ? stake * 3 : 0;
      for (const hand of p.hands) {
        const paid = bj.payout(this.plain(hand), dealer);
        hand.done = true;
        hand.paid = paid;
        hand.result = paid > hand.bet ? (bj.isNatural(this.plain(hand)) ? "Blackjack" : "Win") : paid ? "Push" : "Lose";
        stake += hand.bet;
        back += paid;
      }
      p.bankroll = (await this.accounts.settle(p.name, stake, back, s.week, true)).bankroll;
      // Stand up anyone who can no longer cover the minimum.
      if (p.bankroll < STAKES[p.stake].min && !p.leaving) {
        p.leaving = true;
        this.tell(p.name, "Not enough chips for this table's minimum.");
      }
    }
    Object.assign(s, { phase: "payout", turn: null, deadline: Date.now() + 4000 + animation });
  }
}
