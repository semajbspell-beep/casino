// Dice screen. The server rolls the dice; this file only draws them.
(() => {
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString("en-US");
  const DURATION = { propose: 30000, offer: 15000, roll: 30000 };
  const CHIPS = [25, 100, 250, 500];
  // Where each seat sits, starting with yours and going to your right (percent of the felt).
  const SPOTS = [[50, 90], [85, 68], [80, 13], [20, 13], [15, 68]];
  const SIZE = 40; // one die, before it grows
  // Turns that bring each face to the front.
  const FACES = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };
  const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

  let socket = null, state = null, queue = [], busy = false, generation = 0;
  let amount = 0, seenRoll = null, thrown = false;

  window.openDice = () => {
    reset();
    window.showView("table");
    $("table").innerHTML = '<div class="message">Joining table...</div>';
    connect();
  };

  function reset() {
    generation++;
    state = null; queue = []; busy = false; amount = 0; seenRoll = null; thrown = false;
  }

  function connect() {
    const mine = generation;
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/table/dice`);
    let opened = false;
    socket = ws;
    ws.onopen = () => { opened = true; };
    ws.onmessage = (event) => {
      if (mine !== generation) return;
      const message = JSON.parse(event.data);
      if (message.t === "error") { thrown = false; return toast(message.message); }
      if (message.t === "kick") { toast(message.message); return exit(); }
      message.at = performance.now();
      queue.push(message);
      next();
    };
    ws.onclose = () => {
      if (mine !== generation || socket !== ws) return;
      if (!opened) return exit();
      setTimeout(() => { if (mine === generation && socket === ws) connect(); }, 1500);
    };
  }

  function send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    else { thrown = false; toast("Reconnecting, try again."); }
  }

  function exit() {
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

  // Show one server update at a time so each roll can finish.
  function next() {
    if (busy || !queue.length) return;
    busy = true;
    const mine = generation;
    const wait = draw(queue.shift(), queue.length > 3);
    setTimeout(() => {
      if (mine !== generation) return;
      busy = false;
      settleView();
      next();
    }, wait);
  }

  const face = (n) => `<div class="side s${n}">${Array.from({ length: 9 }, (_, i) => `<i${PIPS[n].includes(i) ? ' class="pip"' : ""}></i>`).join("")}</div>`;
  const cube = `<div class="die"><div class="cube">${[1, 2, 3, 4, 5, 6].map(face).join("")}</div></div>`;

  function build() {
    $("table").innerHTML = `
      <div class="felt dice-felt" id="felt">
        <button id="back"></button>
        <div class="dice-text"><div id="message"></div><div id="detail"></div></div>
        <div id="spots"></div>
        <div id="dice">${cube}${cube}</div>
      </div>
      <div class="timer" id="timer"><i></i></div><div class="clock" id="clock"></div>
      <div id="controls"></div>`;
    $("back").onclick = () => { if (state.you >= 0) send({ t: "leave" }); exit(); };
    listenForSwipes($("felt"));
  }

  // Seat i as seen from your chair.
  const spotOf = (i) => SPOTS[(i - Math.max(0, state.you) + 5) % 5];
  const canRoll = () => state && !busy && !thrown && state.phase === "roll" && state.roller === state.you;

  // Position of the dice, measured from the middle of the felt.
  function place(x, y, scale) {
    const felt = $("felt");
    return `translate(${(x / 100 - 0.5) * felt.clientWidth}px, ${(y / 100 - 0.5) * felt.clientHeight}px) scale(${scale})`;
  }

  const beside = (x, y) => [x + (50 - x) * 0.35, y + (52 - y) * 0.26];

  const turns = ([x, y]) => `rotateX(${x}deg) rotateY(${y}deg)`;

  function showFaces(values) {
    $("dice").querySelectorAll(".cube").forEach((el, i) => { el.style.transform = turns(FACES[values[i]]); });
  }

  // Dice wait beside the roller. On the roller's own screen they come up large.
  function rest() {
    const s = state, dice = $("dice");
    let seat = s.phase === "roll" ? s.roller : s.phase === "idle" || s.phase === "result" ? null : s.holder;
    if (s.phase === "result") return; // leave the final numbers where they landed
    dice.hidden = seat === null;
    $("felt").classList.toggle("swipe", s.phase === "roll" && s.roller === s.you);
    if (seat === null) return;
    const [x, y] = spotOf(seat);
    if (s.phase === "roll" && seat === s.you) dice.style.transform = place(50, 62, 1.9);
    else dice.style.transform = place(...beside(x, y), 0.75);
  }

  // Tumbles the dice to the server's numbers. A harder swipe flies higher and spins longer.
  function animate(roll) {
    const dice = $("dice"), mineRoll = roll.seat === state.you, power = roll.power;
    const [sx, sy] = spotOf(roll.seat);
    const scale = mineRoll ? 1.9 : 1;
    const duration = 1100 + power * 1500;
    dice.hidden = false;
    const start = mineRoll ? place(50, 62, 1.9) : place(...beside(sx, sy), 0.75);
    const end = place(50, 58, scale);
    dice.style.transform = end;
    dice.animate([
      { transform: start, easing: "ease-out" },
      { transform: place(50, 50 - power * 18, scale * (1 + power * 0.25)), offset: 0.35, easing: "ease-in" },
      { transform: place(50, 60, scale), offset: 0.7, easing: "ease-out" },
      { transform: place(50, 58 - power * 7, scale), offset: 0.84, easing: "ease-in" },
      { transform: end },
    ], { duration });
    showFaces(roll.dice);
    dice.querySelectorAll(".cube").forEach((el, i) => {
      const [x, y] = FACES[roll.dice[i]];
      const spins = 1 + Math.round(power * 4) + i;
      el.animate([{ transform: turns([x - 360 * spins, y - 360 * (spins - i + 1)]) }, { transform: turns([x, y]) }],
        { duration, easing: "cubic-bezier(.15,.6,.3,1)" });
    });
    return duration;
  }

  function draw(update, hurry) {
    const first = !state;
    if (first) build();
    state = update;
    thrown = false;
    const s = state, roll = s.roll;
    const isNew = roll && roll.id !== seenRoll;
    seenRoll = roll?.id ?? null;

    $("back").textContent = s.you >= 0 ? "Leave" : "Lobby";
    $("spots").replaceChildren(...s.seats.map((p, i) => {
      const [x, y] = spotOf(i);
      const el = document.createElement(p || s.you >= 0 ? "span" : "button");
      el.style.left = x + "%";
      el.style.top = y + "%";
      if (p) {
        const active = i === (s.phase === "roll" ? s.roller : s.phase === "offer" ? s.target : s.holder);
        el.className = `dice-spot plate${i === s.you ? " me" : ""}${active ? " active" : ""}`;
        el.textContent = p.name;
      } else {
        el.className = "dice-spot open";
        el.textContent = s.you >= 0 ? "Open" : "Sit";
        if (s.you < 0) el.onclick = () => send({ t: "sit", seat: i });
      }
      return el;
    }));

    $("controls").replaceChildren();
    if (isNew && !first && !hurry) {
      $("message").textContent = `${roll.name} rolls`;
      $("detail").textContent = "";
      $("felt").classList.remove("swipe");
      // Hold on the final numbers before moving on.
      return animate(roll) + 1100;
    }
    if (roll && s.phase === "result") {
      showFaces(roll.dice);
      $("dice").hidden = false;
      $("dice").style.transform = place(50, 58, roll.seat === s.you ? 1.9 : 1);
    }
    return 0;
  }

  // Text and buttons update once the dice have landed.
  function settleView() {
    if (!state) return;
    window.showBankroll(state.bankroll);
    const s = state, roll = s.roll;
    const name = (i) => (i === s.you ? "You" : s.seats[i]?.name ?? "");
    let text = "", detail = s.note;
    if (s.phase === "idle") {
      const seated = s.seats.filter(Boolean).length;
      text = seated ? "Waiting for 1 more player" : "Take a seat";
      detail = `${seated}/2 to start`;
    } else if (s.phase === "propose") {
      text = s.holder === s.you ? "You have the dice" : `${name(s.holder)} is choosing a bet`;
    } else if (s.phase === "offer") {
      text = s.target === s.you ? `${s.seats[s.holder].name} offers ${fmt(s.bet)}` : `Offering ${fmt(s.bet)} to ${name(s.target)}`;
    } else if (s.phase === "roll") {
      text = s.roller === s.you ? "Swipe to roll" : `${name(s.roller)} to roll`;
      detail = `Bet ${fmt(s.bet)}`;
      if (roll?.result === "pass") detail = `${roll.dice.join(" and ")}: no decision. ${detail}`;
    } else if (s.phase === "result") {
      const won = roll.result === "win" ? roll.name : roll.winner;
      text = `${roll.dice.join(" and ")}: ${won} wins ${fmt(roll.bet)}`;
      detail = "";
    }
    $("message").textContent = text;
    $("detail").textContent = detail;
    rest();
    controls();
    tick();
  }

  function button(label, onClick, quiet) {
    const el = document.createElement("button");
    el.textContent = label;
    if (quiet) el.className = "quiet";
    el.onclick = onClick;
    return el;
  }

  function group(className, ...children) {
    const el = document.createElement("div");
    el.className = className;
    el.append(...children);
    return el;
  }

  function controls() {
    const box = $("controls"), s = state;
    if (!box || !s || s.you < 0) return;
    box.replaceChildren();
    const lock = () => box.querySelectorAll("button").forEach((b) => { b.disabled = true; });

    if (s.phase === "propose" && s.holder === s.you) {
      const top = Math.min(s.max, Math.floor(s.bankroll));
      amount = Math.min(Math.max(amount || s.min, s.min), top);
      const set = (value) => { amount = value; controls(); };
      const label = document.createElement("div");
      label.className = "amount";
      label.textContent = fmt(amount);
      box.append(label,
        group("row-buttons", ...CHIPS.map((chip) => button("+" + fmt(chip), () => set(Math.min(top, amount + chip)), true))),
        group("row-buttons", button("Minimum", () => set(s.min), true),
          button("Offer bet", () => { lock(); send({ t: "offer", amount }); })));
    } else if (s.phase === "offer" && s.target === s.you) {
      const answer = (accept) => () => { lock(); send({ t: "answer", accept }); };
      box.append(group("choices", button("Accept", answer(true)), button("Decline", answer(false), true)));
    }
  }

  // A swipe's speed sets how hard the throw looks. It never changes the numbers.
  function listenForSwipes(felt) {
    let start = null;
    felt.addEventListener("pointerdown", (e) => {
      if (!canRoll() || e.target.closest("button")) return;
      e.preventDefault();
      start = { x: e.clientX, y: e.clientY, at: performance.now() };
      felt.setPointerCapture(e.pointerId);
    });
    felt.addEventListener("pointercancel", () => { start = null; });
    felt.addEventListener("pointerup", (e) => {
      if (!start || !canRoll()) return (start = null);
      const distance = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      const speed = distance / Math.max(30, performance.now() - start.at); // pixels per millisecond
      start = null;
      if (distance < 30) return; // a tap is not a throw
      thrown = true;
      send({ t: "roll", power: Math.min(1, Math.max(0, (speed - 0.2) / 2.3)) });
    });
  }

  function tick() {
    const bar = $("timer"), clock = $("clock");
    if (!bar || !clock || !state) return;
    const total = DURATION[state.phase];
    const left = total ? Math.max(0, Math.min(total, state.msLeft - (performance.now() - state.at))) : 0;
    const mine = state.you >= 0 && state.you === { propose: state.holder, offer: state.target, roll: state.roller }[state.phase];
    const urgent = Boolean(mine && left > 0 && left <= 5000);
    bar.firstElementChild.style.width = total ? `${(left / total) * 100}%` : "0";
    bar.classList.toggle("urgent", urgent);
    clock.classList.toggle("urgent", urgent);
    clock.textContent = total && left ? `${Math.ceil(left / 1000)}s` : "";
  }
  (function frame() {
    if (!busy && socket) tick();
    requestAnimationFrame(frame);
  })();

  // iPhones drop connections in the background, so rejoin on return.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && socket && socket.readyState > WebSocket.OPEN) connect();
  });
})();
