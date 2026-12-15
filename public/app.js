// game-trax front end. Everything is rendered with textContent, never innerHTML.
const $ = (sel) => document.querySelector(sel);
const PLAYER_CLASSES = ["player-a", "player-b"];
let players = [];
let games = [];

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: options.body ? { "Content-Type": "application/json" } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "request failed"), { status: res.status });
  return data;
}

function show(id) {
  for (const section of ["login", "app"]) $(`#${section}`).hidden = section !== id;
}

function todayIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function option(value, label) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label;
  return o;
}

function toast(message) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = message;
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}

function fillSelect(select, items, { allLabel } = {}) {
  select.replaceChildren();
  if (allLabel) select.append(option("", allLabel));
  for (const item of items) select.append(option(item.id, item.name));
}

async function loadReference() {
  [players, games] = await Promise.all([
    api("/api/players").then((d) => d.players),
    api("/api/games").then((d) => d.games),
  ]);
}

function playerClass(id) {
  const index = players.findIndex((p) => p.id === id);
  return PLAYER_CLASSES[index % PLAYER_CLASSES.length] ?? "player-a";
}

// ---------- Log a game ----------
let selectedWinner = null;

function updateSubmit() {
  $("#log-submit").disabled = !($("#log-game").value && $("#log-date").value && selectedWinner);
}

async function renderLog() {
  await loadReference();
  $("#log-date").value ||= todayIso();
  fillSelect($("#log-game"), games);
  const grid = $("#log-winners");
  grid.replaceChildren();
  if (players.length === 0 || games.length === 0) {
    $("#log-status").textContent = "Add at least one player and one game under Players & games first.";
    updateSubmit();
    return;
  }
  $("#log-status").textContent = "";
  for (const p of players) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `${p.name} won`;
    b.className = playerClass(p.id);
    b.dataset.player = p.id;
    b.setAttribute("aria-pressed", String(selectedWinner === p.id));
    grid.append(b);
  }
  updateSubmit();
}

$("#log-winners").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-player]");
  if (!button) return;
  selectedWinner = button.dataset.player;
  for (const b of $("#log-winners").querySelectorAll("button[data-player]")) {
    b.setAttribute("aria-pressed", String(b === button));
  }
  $("#log-status").textContent = "";
  updateSubmit();
});

$("#log-game").addEventListener("change", updateSubmit);
$("#log-date").addEventListener("change", updateSubmit);

$("#log-submit").addEventListener("click", async () => {
  const gameId = $("#log-game").value;
  const playedOn = $("#log-date").value;
  if (!gameId || !playedOn || !selectedWinner) return;
  $("#log-submit").disabled = true;
  try {
    await api("/api/results", { method: "POST", body: { played_on: playedOn, game_id: gameId, winner_id: selectedWinner } });
    const game = games.find((g) => g.id === gameId);
    const winner = players.find((p) => p.id === selectedWinner);
    toast(`Saved: ${game?.name}, ${winner?.name} won`);
    selectedWinner = null;
    await renderLog();
  } catch (err) {
    $("#log-status").textContent = err.message;
    updateSubmit();
  }
});

// ---------- Stats ----------
async function renderStats() {
  const data = await api("/api/stats");
  const totals = $("#stats-players");
  totals.replaceChildren();
  const cards = [
    ...data.players.map((p) => ({
      value: p.wins,
      label: `${p.name} wins (${data.totalGames ? Math.round((p.wins / data.totalGames) * 100) : 0}%)`,
    })),
    { value: data.totalGames, label: "Games recorded", wide: true },
  ];
  for (const c of cards) {
    const card = document.createElement("div");
    card.className = c.wide ? "stat-card wide" : "stat-card";
    const v = document.createElement("div");
    v.className = "stat-value";
    v.textContent = String(c.value);
    const l = document.createElement("div");
    l.className = "stat-label";
    l.textContent = c.label;
    card.append(v, l);
    totals.append(card);
  }

  const wrap = $("#stats-games");
  wrap.replaceChildren();
  for (const g of data.games) {
    const card = document.createElement("div");
    card.className = "card game-card";
    const h = document.createElement("h3");
    h.textContent = `${g.name}: ${g.plays} ${g.plays === 1 ? "game" : "games"}`;
    card.append(h);
    if (g.last_played) {
      const last = document.createElement("p");
      last.className = "hint";
      last.textContent = `Last played ${g.last_played}`;
      card.append(last);
    }
    const bars = document.createElement("ul");
    bars.className = "bars";
    for (const p of players) {
      const wins = g.wins.find((w) => w.player_id === p.id)?.wins ?? 0;
      const pct = g.plays ? Math.round((wins / g.plays) * 100) : 0;
      const row = document.createElement("li");
      row.className = "bar-row";
      const label = document.createElement("span");
      label.textContent = p.name;
      const track = document.createElement("div");
      track.className = "bar-track";
      const fill = document.createElement("div");
      fill.className = "bar-fill";
      fill.style.width = `${pct}%`;
      track.append(fill);
      const count = document.createElement("span");
      count.textContent = `${wins} (${pct}%)`;
      row.append(label, track, count);
      bars.append(row);
    }
    card.append(bars);
    wrap.append(card);
  }
  if (data.games.length === 0) wrap.textContent = "No games yet.";
}

// ---------- History ----------
async function renderHistory() {
  await loadReference();
  const gameFilter = $("#filter-game");
  const playerFilter = $("#filter-player");
  const keepGame = gameFilter.value;
  const keepPlayer = playerFilter.value;
  fillSelect(gameFilter, games, { allLabel: "All games" });
  fillSelect(playerFilter, players, { allLabel: "Anyone" });
  gameFilter.value = keepGame;
  playerFilter.value = keepPlayer;

  const params = new URLSearchParams();
  if (gameFilter.value) params.set("game", gameFilter.value);
  if (playerFilter.value) params.set("player", playerFilter.value);
  const { results } = await api(`/api/results?${params}`);
  $("#history-count").textContent = `${results.length} ${results.length === 1 ? "result" : "results"}`;

  const list = $("#history-list");
  list.replaceChildren();
  for (const r of results) {
    const row = document.createElement("div");
    row.className = "row";
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${r.played_on}  ·  ${r.game_name}  ·  ${r.winner_name} won`;
    row.append(meta);

    const edit = document.createElement("div");
    edit.className = "edit";
    const dateLabel = document.createElement("label");
    dateLabel.textContent = "Date";
    const date = document.createElement("input");
    date.type = "date";
    date.value = r.played_on;
    dateLabel.append(date);
    const gameLabel = document.createElement("label");
    gameLabel.textContent = "Game";
    const gameSelect = document.createElement("select");
    fillSelect(gameSelect, games);
    gameSelect.value = r.game_id;
    gameLabel.append(gameSelect);
    const winnerLabel = document.createElement("label");
    winnerLabel.textContent = "Winner";
    const winnerSelect = document.createElement("select");
    fillSelect(winnerSelect, players);
    winnerSelect.value = r.winner_id;
    winnerLabel.append(winnerSelect);
    edit.append(dateLabel, gameLabel, winnerLabel);

    const actions = document.createElement("div");
    actions.className = "inline-form actions";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "secondary";
    save.textContent = "Save changes";
    save.addEventListener("click", async () => {
      try {
        await api(`/api/results/${r.id}`, {
          method: "PUT",
          body: { played_on: date.value, game_id: gameSelect.value, winner_id: winnerSelect.value },
        });
        toast("Result updated");
        renderHistory();
      } catch (err) {
        toast(err.message);
      }
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "Delete";
    remove.addEventListener("click", async () => {
      if (!confirm("Delete this result?")) return;
      await api(`/api/results/${r.id}`, { method: "DELETE" });
      renderHistory();
    });
    actions.append(save, remove);
    row.append(edit, actions);
    list.append(row);
  }
}

$("#filter-game").addEventListener("change", renderHistory);
$("#filter-player").addEventListener("change", renderHistory);

// ---------- Players & games ----------
async function renderManage() {
  await loadReference();
  const playerList = $("#manage-players");
  const gameList = $("#manage-games");
  playerList.replaceChildren();
  gameList.replaceChildren();
  for (const p of players) playerList.append(manageRow(p.name, () => removeItem("players", p.id)));
  for (const g of games) gameList.append(manageRow(g.name, () => removeItem("games", g.id)));
}

function manageRow(name, onDelete) {
  const li = document.createElement("li");
  const span = document.createElement("span");
  span.textContent = name;
  const del = document.createElement("button");
  del.type = "button";
  del.className = "danger";
  del.textContent = "Remove";
  del.addEventListener("click", onDelete);
  li.append(span, del);
  return li;
}

async function removeItem(kind, id) {
  try {
    await api(`/api/${kind}/${id}`, { method: "DELETE" });
    $("#manage-status").textContent = "";
    renderManage();
  } catch (err) {
    $("#manage-status").textContent = err.message;
  }
}

$("#export-btn").addEventListener("click", async () => {
  try {
    const data = await api("/api/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `game-trax-backup-${todayIso()}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $("#backup-status").textContent = `Downloaded ${data.results.length} results.`;
  } catch (err) {
    $("#backup-status").textContent = err.message;
  }
});

$("#import-file").addEventListener("change", () => {
  $("#import-btn").disabled = $("#import-file").files.length === 0;
});

$("#import-btn").addEventListener("click", async () => {
  const file = $("#import-file").files[0];
  if (!file) return;
  $("#import-btn").disabled = true;
  try {
    const body = JSON.parse(await file.text());
    const r = await api("/api/import", { method: "POST", body });
    $("#backup-status").textContent = `Restored ${r.players} players, ${r.games} games, and ${r.results} results.`;
    $("#import-file").value = "";
    renderManage();
  } catch (err) {
    $("#backup-status").textContent = err instanceof SyntaxError ? "That file isn't valid JSON." : err.message;
    $("#import-btn").disabled = $("#import-file").files.length === 0;
  }
});

$("#form-player").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/players", { method: "POST", body: { name: $("#player-name").value } });
    $("#player-name").value = "";
    $("#manage-status").textContent = "";
    renderManage();
  } catch (err) {
    $("#manage-status").textContent = err.message;
  }
});

$("#form-game").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await api("/api/games", { method: "POST", body: { name: $("#game-name").value } });
    $("#game-name").value = "";
    $("#manage-status").textContent = "";
    renderManage();
  } catch (err) {
    $("#manage-status").textContent = err.message;
  }
});

// ---------- Tabs ----------
const renderers = { log: renderLog, stats: renderStats, history: renderHistory, manage: renderManage };
function openTab(name) {
  for (const b of document.querySelectorAll(".tab-button[data-tab], .more-item")) b.setAttribute("aria-current", b.dataset.tab === name ? "page" : "false");
  // The More button is highlighted while one of its tabs is showing.
  const more = document.querySelector("nav .more");
  more.open = false;
  document.getElementById("more-toggle").setAttribute("aria-current", more.querySelector(`[data-tab="${name}"]`) ? "page" : "false");
  for (const t of document.querySelectorAll(".tab")) t.hidden = t.id !== `tab-${name}`;
  renderers[name]().catch((err) => toast(err.message));
}
for (const b of document.querySelectorAll("[data-tab]")) b.addEventListener("click", () => openTab(b.dataset.tab));
// Close the More menu when tapping anywhere outside it.
document.addEventListener("click", (e) => {
  const more = document.querySelector("nav .more");
  if (more.open && !more.contains(e.target)) more.open = false;
});

// ---------- Session and login ----------
function enterApp() {
  show("app");
  openTab("log");
}

$("#logout").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  location.reload();
});

$("#step-password").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  $("#login-error").textContent = "";
  try {
    await api("/api/login/password", {
      method: "POST",
      body: { username: form.username.value, password: form.password.value },
    });
    form.hidden = true;
    $("#step-code").hidden = false;
    $("#step-code").code.focus();
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
});

$("#step-code").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  $("#login-error").textContent = "";
  try {
    await api("/api/login/code", { method: "POST", body: { code: form.code.value } });
    form.reset();
    enterApp();
  } catch (err) {
    $("#login-error").textContent = err.message;
    if (/sign in again|password first/.test(err.message)) {
      $("#step-code").hidden = true;
      $("#step-password").hidden = false;
    }
  }
});

$("#back").addEventListener("click", () => {
  $("#step-code").hidden = true;
  $("#step-password").hidden = false;
});

async function boot() {
  const session = await api("/api/session");
  if (session.authenticated) return enterApp();
  show("login");
  $("#step-password").hidden = false;
}

boot().catch((err) => {
  show("login");
  $("#login-error").textContent = err.message;
});
