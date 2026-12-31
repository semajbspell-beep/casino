// Checks bookMove against the full chart, cell by cell (dealer stands on soft 17).
import { bookMove } from "../src/strategy.js";

const card = (v) => (v === 11 || v === 1 ? 0 : v - 1); // value -> card number
const UPS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const LETTER = { hit: "H", stand: "S", double: "D", split: "P" };
let bad = 0;
const row = (label, cards, expected, options = { canDouble: true, canSplit: false }) => {
  const got = UPS.map((up) => LETTER[bookMove(cards.map(card), card(up), options)]).join("");
  if (got !== expected) { bad++; console.log(`FAIL ${label}: ${got} expected ${expected}`); }
};
//               23456789TA
row("hard 8",  [5, 3],     "HHHHHHHHHH");
row("hard 9",  [5, 4],     "HDDDDHHHHH");
row("hard 10", [6, 4],     "DDDDDDDDHH");
row("hard 11", [6, 5],     "DDDDDDDDDH");
row("hard 12", [10, 2],    "HHSSSHHHHH");
for (const v of [13, 14, 15, 16]) row(`hard ${v}`, [10, v - 10], "SSSSSHHHHH");
row("hard 17", [10, 7],    "SSSSSSSSSS");
row("A,2", [1, 2],         "HHHDDHHHHH");
row("A,3", [1, 3],         "HHHDDHHHHH");
row("A,4", [1, 4],         "HHDDDHHHHH");
row("A,5", [1, 5],         "HHDDDHHHHH");
row("A,6", [1, 6],         "HDDDDHHHHH");
row("A,7", [1, 7],         "SDDDDSSHHH");
row("A,8", [1, 8],         "SSSSSSSSSS");
row("A,9", [1, 9],         "SSSSSSSSSS");
const pair = { canDouble: true, canSplit: true };
row("A,A", [1, 1],   "PPPPPPPPPP", pair);
row("T,T", [10, 10], "SSSSSSSSSS", pair);
row("9,9", [9, 9],   "PPPPPSPPSS", pair);
row("8,8", [8, 8],   "PPPPPPPPPP", pair);
row("7,7", [7, 7],   "PPPPPPHHHH", pair);
row("6,6", [6, 6],   "PPPPPHHHHH", pair);
row("5,5", [5, 5],   "DDDDDDDDHH", pair);
row("4,4", [4, 4],   "HHHPPHHHHH", pair);
row("3,3", [3, 3],   "PPPPPPHHHH", pair);
row("2,2", [2, 2],   "PPPPPPHHHH", pair);
// When doubling is not allowed: hit, or stand on soft 18.
row("11 no double",  [6, 5], "HHHHHHHHHH", { canDouble: false, canSplit: false });
row("A,7 no double", [1, 7], "SSSSSSSHHH", { canDouble: false, canSplit: false });
console.log(bad ? `${bad} FAIL` : "ok   strategy matches the chart");
process.exitCode = bad ? 1 : 0;
