// Plays basic strategy against the rules module and prints the house edge.
import * as bj from "../src/blackjack.js";

let seed = 12345;
const random = (n) => { // fast seeded generator, for simulation only
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
};

function choose(hand, up, count) {
  const { value, soft } = bj.total(hand.cards);
  const u = bj.isAce(up) ? 11 : bj.cardValue(up);
  const dbl = bj.canDouble(hand);
  if (bj.canSplit(hand, count)) {
    const p = bj.cardValue(hand.cards[0]);
    if (p === 1 || p === 8 || (p === 9 && u !== 7 && u < 10) || (p === 7 && u <= 7) || (p === 6 && u <= 6) ||
        (p === 4 && (u === 5 || u === 6)) || ((p === 2 || p === 3) && u <= 7)) return "split";
  }
  if (soft) {
    if (value >= 19) return value === 19 && u === 6 && dbl ? "double" : "stand";
    if (value === 18) return u <= 6 && dbl ? "double" : u <= 8 ? "stand" : "hit";
    const low = value === 17 ? 3 : value >= 15 ? 4 : 5;
    // S17: double soft 18 against 3-6 only.
    return u >= low && u <= 6 && dbl ? "double" : "hit";
  }
  if (value >= 17) return "stand";
  if (value >= 13) return u <= 6 ? "stand" : "hit";
  if (value === 12) return u >= 4 && u <= 6 ? "stand" : "hit";
  if (value === 11) return dbl && u <= 10 ? "double" : "hit"; // S17: hit 11 v ace
  if (value === 10) return dbl && u <= 9 ? "double" : "hit";
  if (value === 9) return dbl && u >= 3 && u <= 6 ? "double" : "hit";
  return "hit";
}
// Basic strategy correction: soft 18 does not double against a 2 with S17.
function play(hand, up, count) {
  if (bj.total(hand.cards).soft && bj.total(hand.cards).value === 18 && bj.cardValue(up) === 2) return "stand";
  return choose(hand, up, count);
}

const rounds = Number(process.argv[2] || 20e6);
let shoe = bj.newShoe(random), net = 0, sq = 0;
const draw = () => shoe.pop();
for (let r = 0; r < rounds; r++) {
  if (shoe.length < bj.RESHUFFLE_AT) shoe = bj.newShoe(random);
  const first = draw(), up = draw(), second = draw(), hole = draw();
  const hands = [{ cards: [first, second], bet: 1 }];
  const dealer = [up, hole];
  const dealerNatural = bj.total(dealer).value === 21;
  if (!dealerNatural && !bj.isNatural(hands[0])) {
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      if (h.cards.length === 1) { h.cards.push(draw()); if (bj.isAce(h.cards[0])) h.done = true; }
      while (!h.done && bj.total(h.cards).value < 21) {
        const a = play(h, up, hands.length);
        if (a === "stand") h.done = true;
        else if (a === "hit") h.cards.push(draw());
        else if (a === "double") { h.bet *= 2; h.cards.push(draw()); h.done = true; }
        else {
          const moved = h.cards.pop();
          hands.splice(i + 1, 0, { cards: [moved], bet: 1, split: true });
          h.split = true;
          h.cards.push(draw());
          if (bj.isAce(h.cards[0])) h.done = true;
        }
      }
    }
    if (hands.some((h) => bj.total(h.cards).value <= 21)) while (bj.dealerShouldHit(dealer)) dealer.push(draw());
  }
  const result = hands.reduce((sum, h) => sum + bj.payout(h, dealer) - h.bet, 0);
  net += result; sq += result * result;
}
const edge = -net / rounds, se = Math.sqrt(sq / rounds - edge * edge) / Math.sqrt(rounds);
console.log(`rounds ${rounds}  house edge ${(edge * 100).toFixed(3)}% +/- ${(1.96 * se * 100).toFixed(3)}%`);
