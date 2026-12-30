// Pure blackjack rules: 6 decks, dealer stands on all 17s, blackjack pays 3:2,
// double any two cards (also after a split), split up to 4 hands, split aces
// get one card each, insurance pays 2:1, dealer peeks, no surrender.
export const DECKS = 6;
export const RESHUFFLE_AT = Math.floor(52 * DECKS * 0.25); // cut card at 75%
export const MAX_HANDS = 4;

// Cards are 0..51: rank = card % 13 (0 = ace), suit = floor(card / 13).
export const cardValue = (card) => Math.min((card % 13) + 1, 10);
export const isAce = (card) => card % 13 === 0;

export function total(cards) {
  let sum = 0, ace = false;
  for (const c of cards) { sum += cardValue(c); if (isAce(c)) ace = true; }
  const soft = ace && sum <= 11;
  return { value: soft ? sum + 10 : sum, soft };
}

function randomBelow(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % n;
}

export function newShoe(random = randomBelow) {
  const shoe = [];
  for (let d = 0; d < DECKS; d++) for (let c = 0; c < 52; c++) shoe.push(c);
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

export const isNatural = (hand) => !hand.split && hand.cards.length === 2 && total(hand.cards).value === 21;

export const canDouble = (hand) => !hand.done && hand.cards.length === 2;

export const canSplit = (hand, handCount) =>
  !hand.done && hand.cards.length === 2 && handCount < MAX_HANDS && cardValue(hand.cards[0]) === cardValue(hand.cards[1]);

export const dealerShouldHit = (cards) => total(cards).value < 17;

// Total returned to the player for one hand, including the stake.
export function payout(hand, dealer) {
  const dealerNatural = dealer.length === 2 && total(dealer).value === 21;
  const mine = total(hand.cards).value;
  const theirs = total(dealer).value;
  if (isNatural(hand)) return dealerNatural ? hand.bet : hand.bet * 2.5;
  if (dealerNatural || mine > 21) return 0;
  if (theirs > 21 || mine > theirs) return hand.bet * 2;
  return mine === theirs ? hand.bet : 0;
}
