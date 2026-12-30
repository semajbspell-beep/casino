// Every bet on a single-zero table. Used by both the server and the screen.
// x is a fraction of the board width; y is measured in board rows (0 is the top).
export const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
export const NUMBERS_LEFT = 0.3; // the two outside-bet columns sit left of the numbers
export const COLUMN = (1 - NUMBERS_LEFT) / 3;

export const BETS = new Map();
const add = (id, numbers, x, y, label) => BETS.set(id, { id, numbers, x, y, label });
const inside = (numbers, x, y) => {
  const id = numbers.join("-");
  const kind = { 1: "", 2: "Split ", 3: "Three ", 4: "Corner ", 6: "Six line " }[numbers.length];
  add(id, numbers, x, y, numbers.length === 6 ? `${kind}${numbers[0]} to ${numbers[5]}` : kind + id);
};
const colX = (c) => NUMBERS_LEFT + COLUMN * (c + 0.5);
const at = (row, c) => row * 3 + c + 1;

inside([0], colX(1), 0.5);
for (let r = 0; r < 12; r++) {
  for (let c = 0; c < 3; c++) {
    inside([at(r, c)], colX(c), r + 1.5);
    if (c < 2) inside([at(r, c), at(r, c + 1)], NUMBERS_LEFT + COLUMN * (c + 1), r + 1.5);
    if (r < 11) inside([at(r, c), at(r + 1, c)], colX(c), r + 2);
    if (r < 11 && c < 2) inside([at(r, c), at(r, c + 1), at(r + 1, c), at(r + 1, c + 1)], NUMBERS_LEFT + COLUMN * (c + 1), r + 2);
  }
  inside([at(r, 0), at(r, 1), at(r, 2)], NUMBERS_LEFT, r + 1.5);
  if (r < 11) inside([0, 1, 2, 3, 4, 5].map((i) => at(r, 0) + i), NUMBERS_LEFT, r + 2);
}
for (let c = 0; c < 3; c++) inside([0, c + 1], colX(c), 1);
inside([0, 1, 2], NUMBERS_LEFT + COLUMN, 1);
inside([0, 2, 3], NUMBERS_LEFT + COLUMN * 2, 1);
add("0-1-2-3", [0, 1, 2, 3], NUMBERS_LEFT, 1, "First four");

const where = (test) => Array.from({ length: 36 }, (_, i) => i + 1).filter(test);
[["low", "1 to 18", (n) => n <= 18], ["even", "Even", (n) => n % 2 === 0], ["red", "Red", (n) => RED.includes(n)],
  ["black", "Black", (n) => !RED.includes(n)], ["odd", "Odd", (n) => n % 2 === 1], ["high", "19 to 36", (n) => n > 18]]
  .forEach(([id, label, test], i) => add(id, where(test), 0.075, i * 2 + 2, label));
for (let d = 0; d < 3; d++) {
  add(`d${d + 1}`, where((n) => Math.ceil(n / 12) === d + 1), 0.225, d * 4 + 3, ["1st 12", "2nd 12", "3rd 12"][d]);
  add(`c${d + 1}`, where((n) => (n - 1) % 3 === d), colX(d), 13.5, "Column 2 to 1");
}

// A winning bet gets back 36 divided by the numbers it covers, stake included.
export const returns = (id, amount, number) =>
  BETS.get(id).numbers.includes(number) ? (amount * 36) / BETS.get(id).numbers.length : 0;
