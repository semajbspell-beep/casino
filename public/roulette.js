// Roulette screen. The server takes the bets and picks the number; this file only draws.
import { BETS, RED, NUMBERS_LEFT, COLUMN } from "/roulette-bets.js";

const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString("en-US");
const short = (n) => (n >= 1000 ? `${+(n / 1000).toFixed(2)}k` : String(n));
const CHIPS = [25, 50, 100, 500, 1000];
const WHEEL = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7,
  28, 12, 35, 3, 26];
const POCKET = 360 / WHEEL.length;
const SPIN_MS = 7500;
const ROWS = 14;
const COLORS = ["#4aa8ff", "#ff7ad9", "#9dff6e", "#ffffff", "#ff9d45"]; // one per seat

let socket = null, state = null, generation = 0, chip = 25, spinning = false, seenRound = null, turn = 0, before = {};

window.openRoulette = () => {
  reset();
  window.showView("table");
  document.body.classList.add("compact");
  $("table").innerHTML = '<div class="message">Joining table...</div>';
  connect();
};

function reset() {
  generation++;
  state = null; spinning = false; seenRound = null; before = {};
}

function connect() {
  const mine = generation;
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/table/roulette`);
  let opened = false;
  socket = ws;
  ws.onopen = () => { opened = true; };
  ws.onmessage = (event) => {
    if (mine !== generation) return;
    const message = JSON.parse(event.data);
    if (message.t === "error") return toast(message.message);
    if (message.t === "kick") { toast(message.message); return exit(); }
    message.at = performance.now();
    draw(message);
  };
  ws.onclose = () => {
    if (mine !== generation || socket !== ws) return;
    if (!opened) return exit();
    setTimeout(() => { if (mine === generation && socket === ws) connect(); }, 1500);
  };
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  else toast("Reconnecting, try again.");
}

function exit() {
  $("history")?.remove();
  const ws = socket;
  socket = null;
  reset();
  ws?.close();
  window.loadLobby();
}

function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $("toast").hidden = true; }, 3000);
}

const tone = (n) => (n === 0 ? "zero" : RED.includes(n) ? "red" : "black");

function wheelSvg() {
  const point = (angle, r) => [Math.sin(angle * Math.PI / 180) * r, -Math.cos(angle * Math.PI / 180) * r].map((v) => v.toFixed(2)).join(" ");
  const fill = { zero: "#12813f", red: "#c4222b", black: "#161616" };
  return `<svg viewBox="-100 -100 200 200" aria-label="Roulette wheel">
    <circle r="99" fill="#4a2a18"/><circle r="92" fill="#2a1710" stroke="#c9974f" stroke-width="1.5"/>
    <g id="rotor">${WHEEL.map((n, i) => `<path d="M${point((i - 0.5) * POCKET, 82)}A82 82 0 0 1 ${point((i + 0.5) * POCKET, 82)}
      L${point((i + 0.5) * POCKET, 52)}A52 52 0 0 0 ${point((i - 0.5) * POCKET, 52)}Z" fill="${fill[tone(n)]}" stroke="#c9974f" stroke-width=".6"/>
      <text transform="rotate(${i * POCKET}) translate(0 -72)" text-anchor="middle" font-size="8" font-weight="700" fill="#fff">${n}</text>`).join("")}
      <circle r="52" fill="#5a3520" stroke="#c9974f" stroke-width="2"/><circle r="12" fill="#c9974f"/>
      <path d="M-34 0H34M0-34V34" stroke="#c9974f" stroke-width="4" stroke-linecap="round"/></g>
    <g id="orbit" visibility="hidden"><circle id="ball" cy="-59" r="4.5" fill="#fff" stroke="#999" stroke-width=".8"/></g></svg>`;
}

function cell(id, x, y, w, h, text, extra = "") {
  return `<div class="cell ${extra}" data-cell="${id}" style="left:${x * 100}%;top:${(y / ROWS) * 100}%;width:${w * 100}%;height:${(h / ROWS) * 100}%">${text}</div>`;
}

function boardHtml() {
  let html = cell("0", NUMBERS_LEFT, 0, 1 - NUMBERS_LEFT, 1, "0", "zero");
  for (let n = 1; n <= 36; n++) {
    html += cell(n, NUMBERS_LEFT + COLUMN * ((n - 1) % 3), Math.ceil(n / 3), COLUMN, 1, `<b class="${tone(n)}">${n}</b>`);
  }
  ["1 to 18", "Even", '<i class="diamond red"></i>', '<i class="diamond black"></i>', "Odd", "19 to 36"].forEach((text, i) => {
    html += cell(["low", "even", "red", "black", "odd", "high"][i], 0, 1 + i * 2, 0.15, 2, text, "outer");
  });
  ["1st 12", "2nd 12", "3rd 12"].forEach((text, d) => { html += cell(`d${d + 1}`, 0.15, 1 + d * 4, 0.15, 4, `<span>${text}</span>`, "outer tall"); });
  for (let c = 0; c < 3; c++) html += cell(`c${c + 1}`, NUMBERS_LEFT + COLUMN * c, 13, COLUMN, 1, "2 to 1");
  return html + '<div id="chips"></div><div id="hint" hidden></div>';
}

function build() {
  $("table").innerHTML = `
    <div class="rl-top">
      <button id="back" class="rl-leave">Leave</button>
      <div class="rl-players" id="left"></div>
      <div class="wheel" id="wheel">${wheelSvg()}</div>
      <div class="rl-players" id="right"></div>
    </div>
    <div class="rl-status"><span id="message"></span><span id="clock"></span></div>
    <div class="timer" id="timer"><i></i></div>
    <div class="board" id="boardgrid">${boardHtml()}</div>
    <div class="tray" id="tray">${CHIPS.map((d) =>
      `<button class="stack" data-chip="${d}"><span class="pile"></span><span class="chip c${d}">${short(d)}</span><small></small></button>`).join("")}</div>
    <div class="row-buttons rl-actions">
      <button class="quiet" id="undo">Undo</button><button class="quiet" id="redo">Redo</button><button class="quiet" id="clear">Clear</button><button id="accept">Accept</button></div>
    <button class="rl-history" id="open-history">History</button>`;
  $("back").onclick = () => { send({ t: "leave" }); exit(); };
  for (const action of ["undo", "redo", "clear", "accept"]) $(action).onclick = () => send({ t: action });
  $("tray").querySelectorAll("[data-chip]").forEach((button) => {
    button.onclick = () => { chip = Number(button.dataset.chip); tray(); };
  });
  $("open-history").onclick = openHistory;
  listen($("boardgrid"));
}

function openHistory() {
  if (!state || $("history")) return;
  const el = document.createElement("div");
  el.id = "history";
  el.className = "sheet";
  el.innerHTML = `<div class="sheet-box" role="dialog" aria-label="History">
    <div class="sheet-head"><b>History</b><button id="close-history" aria-label="Close">\u00d7</button></div>
    <div class="sheet-total">Your session <span id="session-total"></span></div>
    <div class="sheet-scroll"><div class="numbers" id="numbers"></div></div></div>`;
  document.body.append(el);
  el.onclick = (e) => { if (e.target === el) el.remove(); };
  $("close-history").onclick = () => el.remove();
  history();
}

// Newest first. The spin in progress is left out until the wheel stops.
function history() {
  if (!$("history") || !state) return;
  const mine = state.seats[state.you];
  const numbers = spinning ? state.numbers.slice(0, -1) : state.numbers;
  const total = state.total - (spinning ? mine?.net ?? 0 : 0);
  $("session-total").textContent = `${total < 0 ? "-" : "+"}${fmt(Math.abs(total))}`;
  $("session-total").className = total > 0 ? "up" : total < 0 ? "down" : "";
  $("numbers").innerHTML = numbers.length
    ? [...numbers].reverse().map((n) => `<span class="${tone(n)}">${n}</span>`).join("")
    : "<p>No spins yet.</p>";
}

// The bet under a finger: number lines give splits, streets, corners and six lines.
function locate(px, py, width, height) {
  const row = height / ROWS, u = py / row, left = NUMBERS_LEFT * width, col = COLUMN * width;
  if (px < 0 || px > width || u < 0 || u >= ROWS) return null;
  if (u >= 13) return px >= left ? `c${Math.min(3, Math.floor((px - left) / col) + 1)}` : null;
  if (px < left - 9) {
    if (u < 1) return null;
    return px < width * 0.15 ? ["low", "even", "red", "black", "odd", "high"][Math.floor((u - 1) / 2)] : `d${Math.floor((u - 1) / 4) + 1}`;
  }
  const x = (px - left) / col, r = u - 1;
  const c = Math.max(0, Math.min(2, Math.floor(x))), k = Math.max(0, Math.min(11, Math.floor(r)));
  const lx = Math.round(x), ly = Math.round(r);
  const nearX = lx <= 2 && Math.abs(x - lx) * col <= (lx === 0 ? 11 : 13);
  const nearY = ly >= 0 && ly <= 11 && Math.abs(r - ly) * row <= row * 0.27;
  if (nearY && ly === 0) {
    if (nearX) return ["0-1-2-3", "0-1-2", "0-2-3"][lx];
    return `0-${c + 1}`;
  }
  if (r < 0) return "0";
  const rows = nearY ? [ly - 1, ly] : [k];
  const cols = !nearX ? [c] : lx === 0 ? [0, 1, 2] : [lx - 1, lx];
  return rows.flatMap((a) => cols.map((b) => a * 3 + b + 1)).join("-");
}

// Lights up what a bet covers.
function light(ids, name) {
  $("boardgrid").querySelectorAll(`.${name}`).forEach((el) => el.classList.remove(name));
  for (const id of ids) $("boardgrid").querySelector(`[data-cell="${id}"]`)?.classList.add(name);
}

function listen(board) {
  let held = null;
  const spotAt = (e) => {
    const box = board.getBoundingClientRect();
    return locate(e.clientX - box.left, e.clientY - box.top, box.width, box.height);
  };
  const show = (e) => {
    held = spotAt(e);
    const bet = held && BETS.get(held);
    const outside = bet && !/^\d/.test(bet.id);
    light(bet ? (outside ? [bet.id, ...bet.numbers] : bet.numbers) : [], "held");
    const hint = $("hint");
    hint.hidden = !bet;
    if (!bet) return;
    hint.textContent = `${bet.label}, pays ${36 / bet.numbers.length - 1} to 1`;
    const y = (bet.y / ROWS) * 100;
    hint.style.top = `calc(${y}% ${y < 15 ? "+ 34px" : "- 44px"})`;
  };
  const drop = () => { held = null; light([], "held"); $("hint").hidden = true; };
  board.addEventListener("pointerdown", (e) => {
    if (!state || spinning || state.phase === "spinning" || state.you < 0) return;
    e.preventDefault();
    board.setPointerCapture(e.pointerId);
    show(e);
  });
  board.addEventListener("pointermove", (e) => { if (held !== null) show(e); });
  board.addEventListener("pointercancel", drop);
  board.addEventListener("pointerup", () => {
    if (held) send({ t: "chip", spot: held, amount: chip });
    drop();
  });
}

// Splits a bankroll into stacks, keeping some of every chip.
function stacks(bankroll) {
  let rest = Math.floor(bankroll / 25) * 25;
  const count = {};
  for (const [d, most] of [[25, 8], [50, 6], [100, 10], [500, 6]]) {
    count[d] = Math.min(most, Math.floor(rest / d));
    rest -= count[d] * d;
  }
  count[1000] = Math.floor(rest / 1000);
  rest %= 1000;
  for (const d of [500, 100, 50, 25]) { count[d] += Math.floor(rest / d); rest %= d; }
  return count;
}

function tray() {
  const count = stacks(shown().bankroll);
  if (!count[chip]) chip = [...CHIPS].reverse().find((d) => d <= chip && count[d]) ?? 25;
  $("tray").querySelectorAll("[data-chip]").forEach((button) => {
    const d = Number(button.dataset.chip);
    button.classList.toggle("on", d === chip);
    button.disabled = !count[d];
    button.querySelector("small").textContent = `x${count[d]}`;
    button.querySelector(".pile").style.height = `${Math.min(10, Math.max(0, count[d] - 1)) * 2}px`;
    button.querySelector(".pile").className = `pile c${d}`;
  });
}

// While the wheel turns, keep showing the money as it was before the spin.
function shown() {
  if (!spinning) return { bankroll: state.bankroll, seats: state.seats };
  return {
    bankroll: before.you ?? state.bankroll,
    seats: state.seats.map((p) => p && { ...p, bankroll: before[p.name] ?? p.bankroll }),
  };
}

const owed = (p) => Object.values(p.bets).reduce((sum, n) => sum + n, 0);

function players() {
  const s = state, money = shown();
  window.showBankroll(money.bankroll);
  const others = money.seats.map((p, i) => [p, i]).filter(([, i]) => i !== s.you);
  const box = ([p, i]) => {
    const el = document.createElement("div");
    el.className = `rl-player${p ? "" : " vacant"}`;
    el.dataset.seat = i;
    el.style.setProperty("--seat", COLORS[i]);
    if (p?.accepted && s.phase === "betting") el.classList.add("ready");
    el.innerHTML = p ? "<b></b><span></span>" : "<span>Open</span>";
    if (p) { el.firstElementChild.textContent = p.name; el.lastElementChild.textContent = fmt(Math.floor(p.bankroll)); }
    return el;
  };
  // Four places around the wheel for the other players.
  const around = others.slice(0, 4);
  $("left").replaceChildren(...around.slice(0, 2).map(box));
  $("right").replaceChildren(...around.slice(2).map(box));
}

// Where a bet's chip sits, in board pixels.
const spotPoint = (bet) => ({ x: bet.x * $("boardgrid").clientWidth, y: (bet.y / ROWS) * $("boardgrid").clientHeight });

function chips(previous) {
  const s = state, layer = $("chips");
  layer.replaceChildren();
  s.seats.forEach((p, i) => {
    if (!p) return;
    const mine = i === s.you;
    for (const [spot, amount] of Object.entries(p.bets)) {
      const bet = BETS.get(spot), { x, y } = spotPoint(bet);
      const el = document.createElement("span");
      const color = [...CHIPS].reverse().find((d) => d <= amount) ?? 25;
      el.className = mine ? `chip placed c${color}` : "chip placed other";
      el.textContent = short(amount);
      // Other players' chips sit a little to the side so every one can be seen.
      const offset = mine ? [0, 0] : [[-11, -6], [11, -6], [11, 7], [-11, 7], [0, -9]][i];
      el.style.left = `${x + offset[0]}px`;
      el.style.top = `${y + offset[1]}px`;
      el.style.setProperty("--seat", COLORS[i]);
      if (s.phase === "spinning" && !spinning) el.classList.add(bet.numbers.includes(s.number) ? "won" : "lost");
      layer.append(el);
      // New chips fly from the hand (yours) or from that player's place.
      if (previous && amount > (previous.seats[i]?.bets[spot] ?? 0)) {
        const source = mine ? $("tray").querySelector(`[data-chip="${chip}"] .chip`) : $("table").querySelector(`[data-seat="${i}"]`);
        if (!source) continue;
        const from = source.getBoundingClientRect(), to = el.getBoundingClientRect();
        const dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.top + from.height / 2 - (to.top + to.height / 2);
        el.animate([
          { transform: `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(1.5)` },
          { transform: `translate(-50%, -50%) translate(${dx / 2}px, ${dy / 2 - 30}px) scale(1.7)`, offset: 0.5 },
          { transform: "translate(-50%, -50%) scale(1)" },
        ], { duration: 340, easing: "ease-in-out" });
      }
    }
  });
}

// Turns the wheel one way and the ball the other, ending on the server's number.
function spin(number, instant) {
  const rotor = $("rotor"), orbit = $("orbit"), ball = $("ball"), wheel = $("wheel");
  const from = turn % 360, to = from + 360 * 4 + Math.random() * 360;
  const end = to + WHEEL.indexOf(number) * POCKET;
  turn = to;
  orbit.setAttribute("visibility", "visible");
  rotor.style.transform = `rotate(${to}deg)`;
  orbit.style.transform = `rotate(${end}deg)`;
  ball.style.transform = "none"; // resting in the pocket
  ball.setAttribute("cy", "-59");
  if (instant) return;
  rotor.animate([{ transform: `rotate(${from}deg)` }, { transform: `rotate(${to}deg)` }],
    { duration: SPIN_MS, easing: "cubic-bezier(.2,.5,.3,1)" });
  orbit.animate([{ transform: `rotate(${end + 360 * 9}deg)` }, { transform: `rotate(${end}deg)` }],
    { duration: SPIN_MS - 500, easing: "cubic-bezier(.25,.55,.35,1)" });
  // The ball rides the rim, drops, and rattles into a pocket. (-28 is the rim.)
  ball.animate([0, 0.6, 0.72, 0.79, 0.86, 0.91, 1].map((offset, i) =>
    ({ offset, transform: `translateY(${[-28, -28, -2, -14, 0, -5, 0][i]}px)` })), { duration: SPIN_MS - 500 });
  // The wheel grows over the board while it spins.
  // As wide as the screen allows, up to 3.75 times, and centered on it.
  const box = wheel.getBoundingClientRect();
  const size = Math.min(3.75, (window.innerWidth - 6) / box.width);
  const grow = `translateY(${window.innerHeight / 2 - (box.top + box.height / 2)}px) scale(${size})`;
  wheel.animate([{ transform: "none" }, { transform: grow, offset: 0.08 }, { transform: grow, offset: 0.93 }, { transform: "none" }],
    { duration: SPIN_MS, easing: "ease-in-out" });
}

function pop(anchor, net) {
  if (!anchor) return;
  const box = anchor.getBoundingClientRect();
  const el = document.createElement("div");
  el.className = `pop ${net > 0 ? "up" : net < 0 ? "down" : ""}`;
  el.textContent = `${net < 0 ? "-" : "+"}${fmt(Math.abs(net))}`;
  el.style.left = `${box.left + box.width / 2}px`;
  el.style.top = `${box.bottom + window.scrollY}px`;
  document.body.append(el);
  el.animate([
    { opacity: 0, transform: "translate(-50%, 8px) scale(.7)" },
    { opacity: 1, transform: "translate(-50%, -2px) scale(1.15)", offset: 0.15 },
    { opacity: 1, transform: "translate(-50%, -8px) scale(1)", offset: 0.75 },
    { opacity: 0, transform: "translate(-50%, -26px) scale(1)" },
  ], { duration: 2600 }).onfinish = () => el.remove();
}

function landed() {
  spinning = false;
  const s = state;
  if (!s) return;
  players();
  chips(null);
  tray();
  words();
  history();
  if (s.phase !== "spinning") return;
  light([String(s.number), ...[...BETS.values()].filter((b) => !/^\d/.test(b.id) && b.numbers.includes(s.number)).map((b) => b.id)], "hit");
  s.seats.forEach((p, i) => {
    if (p && p.net !== null) pop(i === s.you ? $("bankroll") : $("table").querySelector(`[data-seat="${i}"]`), p.net);
  });
}

function words() {
  const s = state, mine = s.seats[s.you];
  let text = "Tap a chip, then the board";
  if (s.you < 0) text = "Table is full. You are watching.";
  else if (spinning) text = "No more bets";
  else if (s.phase === "spinning") text = `${s.number} ${s.number === 0 ? "" : tone(s.number)}`;
  else if (s.phase === "betting") text = mine && owed(mine) ? `Your bet ${fmt(owed(mine))} of ${fmt(s.max)}` : "Place your bets";
  $("message").textContent = text;
  $("message").className = !spinning && s.phase === "spinning" ? `number ${tone(s.number)}` : "";
  const open = !spinning && s.phase !== "spinning" && Boolean(mine);
  $("undo").disabled = $("clear").disabled = !(open && owed(mine));
  $("redo").disabled = !(open && s.redo);
  const betting = open && s.phase === "betting";
  const waiting = s.seats.filter((p) => p && !p.accepted).length;
  $("accept").disabled = !betting || mine.accepted;
  $("accept").textContent = betting && mine.accepted ? `Waiting ${waiting}` : "Accept";
}

function draw(update) {
  const first = !state;
  if (first) build();
  const previous = state;
  state = update;
  const s = state;
  const newSpin = s.phase === "spinning" && s.round !== seenRound;
  if (newSpin) {
    seenRound = s.round;
    before = { you: previous?.bankroll };
    for (const p of previous?.seats ?? []) if (p) before[p.name] = p.bankroll;
    if (first) spin(s.number, true);
    else {
      spinning = true;
      spin(s.number, false);
      const mine = generation;
      setTimeout(() => { if (mine === generation) landed(); }, SPIN_MS);
    }
  }
  if (s.phase !== "spinning") {
    spinning = false;
    light([], "hit");
    $("orbit").setAttribute("visibility", "hidden");
  }
  players();
  chips(previous && !newSpin ? previous : null);
  tray();
  words();
  history();
  if (first && s.phase === "spinning") landed();
}

(function frame() {
  const bar = $("timer"), clock = $("clock");
  if (socket && state && bar && clock) {
    const left = state.phase === "betting" ? Math.max(0, state.msLeft - (performance.now() - state.at)) : 0;
    bar.firstElementChild.style.width = `${(left / 30000) * 100}%`;
    bar.classList.toggle("urgent", left > 0 && left <= 5000);
    clock.textContent = left ? `${Math.ceil(left / 1000)}s` : "";
  }
  requestAnimationFrame(frame);
})();

// iPhones drop connections in the background, so rejoin on return.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && socket && socket.readyState > WebSocket.OPEN) connect();
});
