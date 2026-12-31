// Blackjack table screen. The server decides everything; this file only draws it.
(() => {
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString("en-US");
  const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const SUITS = ["\u2660\uFE0E", "\u2665\uFE0E", "\u2666\uFE0E", "\u2663\uFE0E"];
  const CHIPS = { low: [25, 100, 250, 500], high: [500, 1000, 2500, 5000], vip: [5000, 10000, 25000, 50000] };
  const DURATION = { betting: 20000, insurance: 15000, turns: 30000 };

  let socket = null, tableId = null, state = null, queue = [], busy = false, generation = 0;
  let amount = 0, lastBet = {}, choosing = null, revealed = false, peekSeen = null, shuffles = null, note = "";

  window.openTable = (id) => {
    tableId = id;
    reset();
    window.showView("table");
    $("table").innerHTML = '<div class="message">Joining table...</div>';
    connect();
  };

  function reset() {
    generation++;
    state = null; queue = []; busy = false; amount = 0; choosing = null; revealed = false; peekSeen = null; shuffles = null; note = "";
    book.textContent = "";
  }

  function connect() {
    const mine = generation;
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/table/${tableId}`);
    let opened = false;
    socket = ws;
    ws.onopen = () => { opened = true; };
    ws.onmessage = (event) => {
      if (mine !== generation) return;
      const message = JSON.parse(event.data);
      if (message.t === "error") return toast(message.message);
      if (message.t === "book") return coach(message);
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
    else toast("Reconnecting, try again.");
  }

  function exit() {
    const ws = socket;
    socket = null;
    reset();
    ws?.close();
    window.loadLobby();
  }

  // The strategy prompt has its own space under the table. The same element is put back
  // after every redraw, so a fade that is under way carries on.
  const book = document.createElement("div");
  book.id = "book";
  book.setAttribute("role", "status");

  function coach({ ok, text }) {
    book.textContent = text;
    book.className = ok ? "up" : "down";
    book.getAnimations().forEach((a) => a.cancel());
    book.animate([{ opacity: 0 }, { opacity: 1, offset: 0.08 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }],
      { duration: 2600, easing: "ease" });
  }

  function toast(text) {
    $("toast").textContent = text;
    $("toast").hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { $("toast").hidden = true; }, 3000);
  }

  // Show one server update at a time so each animation can finish.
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

  const cardHtml = (card) => {
    const face = card.c === null ? "" :
      `<div class="face${[1, 2].includes(Math.floor(card.c / 13)) ? " red" : ""}">${RANKS[card.c % 13]}<b>${SUITS[Math.floor(card.c / 13)]}</b></div>`;
    return `<div class="card" data-id="${card.id}"><div class="inner${card.c === null ? " down" : ""}">${face || '<div class="face"></div>'}<div class="back"></div></div></div>`;
  };

  // A soft hand shows both counts (7/17) until it is finished.
  function handTotal(cards, done) {
    let sum = 0, ace = false;
    for (const { c } of cards) {
      if (c === null) continue;
      sum += Math.min((c % 13) + 1, 10);
      if (c % 13 === 0) ace = true;
    }
    if (!sum) return "";
    if (!ace || sum > 11) return String(sum);
    const high = sum + 10;
    return done || high === 21 ? String(high) : `${sum}/${high}`;
  }

  function seatHtml(p, i) {
    const s = state;
    if (!p) {
      const label = s.you < 0 ? "Sit" : "Open";
      return `<div class="seat"><button class="spot" data-sit="${i}"${s.you < 0 ? "" : " disabled"}>${label}</button></div>`;
    }
    const hands = p.hands.map((hand, h) => {
      const active = s.phase === "turns" && s.turn.seat === i && s.turn.hand === h;
      const result = hand.result ? `<div class="result later ${hand.paid > hand.bet ? "up" : hand.paid ? "" : "down"}">${hand.result}</div>` : "";
      return `<div class="hand${active ? " active" : ""}"><div class="cards">${hand.cards.map(cardHtml).join("")}</div>
        <div class="total" data-hand="${i}-${h}">${handTotal(hand.cards, hand.done || s.phase === "payout")}</div>${result}</div>`;
    }).join("");
    const insured = p.insurance ? `<div>Ins. ${fmt(p.insurance)}</div>` : "";
    const wagered = p.hands.length ? p.hands.reduce((sum, hand) => sum + hand.bet, 0) : p.bet;
    return `<div class="seat${i === s.you ? " me" : ""}">${hands}${insured}
      <div class="spot filled">${wagered ? fmt(wagered) : "-"}</div></div>`;
  }

  // Draws a new update and returns how long its animation takes.
  function draw(update, hurry) {
    const first = !state;
    const before = new Set([...$("table").querySelectorAll("[data-id]")].map((el) => el.dataset.id));
    const places = new Map([...$("table").querySelectorAll("[data-id]")].map((el) => [el.dataset.id, el.getBoundingClientRect()]));
    state = update;
    const s = state;
    const hole = s.dealer[1];

    $("table").innerHTML = `
      <div class="felt bj"><div class="shoe" id="shoe"></div>
        <button id="back">${s.you >= 0 ? "Leave" : "Lobby"}</button>
        <div class="dealer"><div class="label">Dealer</div>
          <div class="cards${s.dealer.length > 4 ? " many" : ""}">${s.dealer.map(cardHtml).join("")}</div>
          <div class="label" id="dealer-total">${handTotal(s.dealer, s.phase === "payout")}</div></div>
        <div class="message" id="message"></div>
        <div class="rules">Blackjack pays 3 to 2. Dealer stands on all 17s. Insurance pays 2 to 1.</div>
        <div class="seats">${s.seats.map(seatHtml).join("")}</div>
      </div>
      <div class="plates">${s.seats.map((p, i) =>
        `<div>${p ? `<span class="plate${i === s.you ? " me" : ""}">${p.name}</span>` : ""}</div>`).join("")}</div>
      <div class="timer" id="timer"><i></i></div><div class="clock" id="clock"></div>
      <div id="controls"></div>`;
    $("timer").before(book);

    $("back").onclick = () => { if (state.you >= 0) send({ t: "leave" }); exit(); };
    $("table").querySelectorAll("[data-sit]").forEach((button) => {
      button.onclick = () => {
        if (tableId === "vip") return send({ t: "sit", seat: Number(button.dataset.sit) });
        choosing = Number(button.dataset.sit);
        controls();
      };
    });

    // Animation timeline.
    const shoe = $("shoe").getBoundingClientRect();
    const quiet = first || hurry;
    const reveal = Boolean(hole && hole.c !== null && !revealed);
    revealed = Boolean(hole && hole.c !== null);
    const holeId = hole ? String(hole.id) : null;
    const cards = [...$("table").querySelectorAll("[data-id]")];
    const extra = new Set(s.dealer.slice(2).map((card) => String(card.id)));
    let time = 0;
    const landed = new Map(); // card id -> when it arrives

    const move = (el, from, delay, duration) => {
      const to = el.getBoundingClientRect();
      el.animate([
        { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, opacity: 0 },
        { opacity: 1, offset: 0.15 },
        { transform: "none", opacity: 1 },
      ], { delay, duration, easing: "ease-out", fill: "backwards" });
    };
    const flip = (el, delay) => el.firstElementChild.animate(
      [{ transform: "rotateY(180deg)" }, { transform: "rotateY(0deg)" }], { delay, duration: 450, fill: "backwards" });
    const deal = (el, step, travel = 320) => {
      move(el, shoe, time, travel);
      // Face-up cards turn over as they land. The hole card stays down until revealed.
      if (el.dataset.id !== holeId && !el.firstElementChild.classList.contains("down")) flip(el, time + 100);
      landed.set(el.dataset.id, time + travel);
      time += step;
    };

    if (!quiet) {
      const byId = (a, b) => a.dataset.id - b.dataset.id;
      for (const el of cards.filter((el) => before.has(el.dataset.id))) {
        const from = places.get(el.dataset.id), to = el.getBoundingClientRect();
        if (Math.abs(from.left - to.left) + Math.abs(from.top - to.top) > 2) move(el, from, 0, 250);
      }
      for (const el of cards.filter((el) => !before.has(el.dataset.id) && !extra.has(el.dataset.id)).sort(byId)) deal(el, 350);
    }

    const holeEl = cards.find((el) => el.dataset.id === holeId);
    const newPeek = s.peek && s.peek.id !== peekSeen;
    peekSeen = s.peek?.id ?? null;
    note = s.shuffles !== shuffles && shuffles !== null && s.shuffles > 1 ? "Shuffling a new shoe" : "";
    shuffles = s.shuffles;
    if (!quiet && newPeek && holeEl) {
      const start = time, mine = generation;
      // While the dealer looks, keep the card face down.
      if (reveal) holeEl.firstElementChild.animate(
        [{ transform: "rotateY(180deg)" }, { transform: "rotateY(180deg)" }], { duration: start + 1900, fill: "backwards" });
      holeEl.animate([
        { transform: "none" },
        { transform: "translateY(-12px) rotate(-9deg) scale(1.15)", offset: 0.25 },
        { transform: "translateY(-12px) rotate(-9deg) scale(1.15)", offset: 0.75 },
        { transform: "none" },
      ], { delay: start, duration: 1800 });
      const say = (text, delay) => setTimeout(() => { if (mine === generation && $("message")) $("message").textContent = text; }, delay);
      say(`Dealer checks the ${s.peek.up} for blackjack...`, start);
      say(s.peek.blackjack ? "Dealer has blackjack" : "No blackjack", start + 1800);
      time += 2000;
      if (reveal) { flip(holeEl, time); landed.set(holeId, time + 300); time += 720; }
    } else if (!quiet && reveal && holeEl) {
      flip(holeEl, time);
      landed.set(holeId, time + 300);
      time += 720;
    }
    if (!quiet) for (const el of cards.filter((el) => !before.has(el.dataset.id) && extra.has(el.dataset.id))) deal(el, 720, 384); // the dealer's own draws, unhurried

    // Each total counts up as its cards arrive.
    const count = (el, hand, done) => {
      const at = (card) => landed.get(String(card.id)) || 0;
      const sofar = (when) => hand.filter((card) => at(card) <= when);
      const times = [...new Set(hand.map(at))].filter(Boolean).sort((x, y) => x - y);
      if (!el || !times.length) return;
      const show = (when) => { el.textContent = handTotal(sofar(when), done && sofar(when).length === hand.length); };
      show(0);
      for (const when of times) setTimeout(() => show(when), when);
    };
    s.seats.forEach((p, i) => p?.hands.forEach((hand, h) =>
      count($("table").querySelector(`[data-hand="${i}-${h}"]`), hand.cards, hand.done || s.phase === "payout")));
    count($("dealer-total"), s.dealer, s.phase === "payout");

    // Keep the results hidden until every card has landed.
    $("table").querySelectorAll(".later").forEach((el) => el.animate(
      [{ opacity: 0 }, { opacity: 0 }], { duration: time, fill: "backwards" }));
    return time;
  }

  // Controls, message and bankroll update once the animation is over.
  function settleView() {
    if (!state) return;
    window.showBankroll(state.bankroll);
    const s = state, me = s.seats[s.you];
    let text = note;
    if (s.phase === "idle") text = "Take a seat to start";
    else if (s.phase === "betting") text = "Place your bets";
    else if (s.phase === "insurance") text = "Insurance? Dealer shows an ace";
    else if (s.phase === "turns") text = s.turn.seat === s.you ? "Your turn" : `${s.seats[s.turn.seat].name} is playing`;
    else if (s.phase === "payout") text = s.peek?.blackjack ? "Dealer has blackjack" : "Hand over";
    if (s.phase === "turns" && s.peek && !s.peek.blackjack && s.turn.seat !== s.you) text = `No blackjack. ${text}`;
    $("message").textContent = note || (me || s.phase !== "idle" ? text : "Take a seat to start");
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

  function row(...buttons) {
    const el = document.createElement("div");
    el.className = "row-buttons";
    el.append(...buttons);
    return el;
  }

  // Big answer tiles, two to a row.
  function choices(...buttons) {
    const el = document.createElement("div");
    el.className = "choices";
    el.append(...buttons);
    return el;
  }

  function controls() {
    const box = $("controls");
    if (!box || !state) return;
    box.replaceChildren();
    const s = state, me = s.seats[s.you];

    if (!me) {
      if (choosing === null || s.seats[choosing]) return;
      const sit = (stake) => () => { send({ t: "sit", seat: choosing, stake }); choosing = null; };
      box.append(row(button("Low 25/1,000", sit("low")), button("High 500/10,000", sit("high"))));
      return;
    }

    if (s.phase === "betting" && !me.bet) {
      const { min, max } = s.stakes[me.stake];
      const top = Math.min(max, Math.floor(s.bankroll));
      if (!amount) amount = lastBet[me.stake] || min;
      amount = Math.min(amount, top);
      const set = (value) => { amount = value; controls(); };
      const label = document.createElement("div");
      label.className = "amount";
      label.textContent = fmt(amount);
      box.append(label,
        row(...CHIPS[me.stake].map((chip) => button("+" + fmt(chip), () => set(Math.min(top, amount + chip)), true))),
        row(button("Minimum", () => set(min), true),
          button("Place bet", () => { lastBet[me.stake] = amount; send({ t: "bet", amount }); })));
    } else if (s.phase === "insurance" && me.bet && me.insurance === null) {
      box.append(choices(
        button(`Insure for ${fmt(me.bet / 2)}`, () => send({ t: "insurance", take: true })),
        button("No thanks", () => send({ t: "insurance", take: false }), true)));
    } else if (s.phase === "turns" && s.turn.seat === s.you) {
      const hand = me.hands[s.turn.hand];
      const act = (a) => () => { box.querySelectorAll("button").forEach((b) => { b.disabled = true; }); send({ t: "action", a }); };
      const buttons = [button("Hit", act("hit")), button("Stand", act("stand"))];
      buttons[0].className = "hit";
      buttons[1].className = "stand";
      const two = hand.cards.length === 2, affordable = s.bankroll >= hand.bet;
      if (two && affordable) buttons.push(button("Double", act("double")));
      const value = (card) => Math.min((card.c % 13) + 1, 10);
      if (two && affordable && me.hands.length < 4 && value(hand.cards[0]) === value(hand.cards[1])) buttons.push(button("Split", act("split")));
      box.append(choices(...buttons));
    }
  }

  function tick() {
    const bar = $("timer"), clock = $("clock");
    if (!bar || !clock || !state) return;
    const total = DURATION[state.phase];
    const me = state.seats[state.you];
    const left = total ? Math.max(0, Math.min(total, state.msLeft - (performance.now() - state.at))) : 0;
    const mine = me && ((state.phase === "betting" && !me.bet) || (state.phase === "insurance" && me.bet && me.insurance === null) ||
      (state.phase === "turns" && state.turn.seat === state.you));
    const urgent = Boolean(mine && left > 0 && left <= 5000);
    bar.firstElementChild.style.width = total ? `${(left / total) * 100}%` : "0";
    bar.classList.toggle("urgent", urgent);
    clock.classList.toggle("urgent", urgent);
    clock.textContent = total && left ? `${Math.ceil(left / 1000)}s` : "";
  }
  (function frame() {
    if (!busy) tick();
    requestAnimationFrame(frame);
  })();

  // iPhones drop connections in the background, so rejoin on return.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && socket && socket.readyState > WebSocket.OPEN) connect();
  });
})();
