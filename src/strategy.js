// Basic strategy for this table: 6 decks, dealer stands on all 17s, double after split,
// no surrender. "Book" moves only; insurance is handled by the table.
import { total, cardValue } from "./blackjack.js";

// Pair card value (1 = ace) -> dealer up cards (11 = ace) to split against.
const SPLITS = {
  1: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 2: [2, 3, 4, 5, 6, 7], 3: [2, 3, 4, 5, 6, 7], 4: [5, 6],
  6: [2, 3, 4, 5, 6], 7: [2, 3, 4, 5, 6, 7], 8: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 9: [2, 3, 4, 5, 6, 8, 9],
};

// Returns "hit", "stand", "double" or "split". canDouble and canSplit say what the player may do now.
export function bookMove(cards, upCard, { canDouble, canSplit }) {
  const up = cardValue(upCard) === 1 ? 11 : cardValue(upCard);
  const between = (low, high) => up >= low && up <= high;
  if (canSplit && SPLITS[cardValue(cards[0])]?.includes(up)) return "split";
  const { value, soft } = total(cards);
  const double = (otherwise) => (canDouble ? "double" : otherwise);
  if (soft) {
    if (value >= 19) return "stand";
    if (value === 18) return between(3, 6) ? double("stand") : up <= 8 ? "stand" : "hit";
    if (value === 17) return between(3, 6) ? double("hit") : "hit";
    if (value >= 15) return between(4, 6) ? double("hit") : "hit";
    if (value >= 13) return between(5, 6) ? double("hit") : "hit";
    return "hit";
  }
  if (value >= 17) return "stand";
  if (value >= 13) return up <= 6 ? "stand" : "hit";
  if (value === 12) return between(4, 6) ? "stand" : "hit";
  if (value === 11) return up <= 10 ? double("hit") : "hit";
  if (value === 10) return up <= 9 ? double("hit") : "hit";
  if (value === 9) return between(3, 6) ? double("hit") : "hit";
  return "hit";
}
