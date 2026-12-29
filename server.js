const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const { IMPOSTER_PAIRS, RUSH_WORDS } = require("./words");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));
const PORT = process.env.PORT || 3000;
const rooms = new Map();

const MIN_PLAYERS = { imposter: 3, rush: 2 };
const MAX_PLAYERS = 10, MIN_ROUNDS = 5, MAX_ROUNDS = 30;
const CLUE_SECONDS = 15, DISCUSS_SECONDS = 60, VOTE_SECONDS = 30, GUESS_SECONDS = 20;
const RUSH_SECONDS = 60, RESULT_SECONDS = 10, REVEAL_AT = [20, 35, 50], CLUE_AT = 30;
const GRACE_MS = 20000, EMPTY_ROOM_MS = 10 * 60 * 1000;

const makeCode = () => crypto.randomBytes(3).toString("hex").toUpperCase();
const newToken = () => crypto.randomBytes(16).toString("hex");
const norm = s => String(s || "").normalize("NFKD").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const connectedPlayers = r => [...r.players.values()].filter(p => p.connected);
const connectedVotes = r => [...r.votes.keys()].filter(id => r.players.get(id)?.connected).length;
const allSolved = r => { const c = connectedPlayers(r); return c.length > 0 && c.every(p => r.solved.has(p.id)); };
const leaderboard = r => [...r.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected }))
  .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

function maskWords(r, full) {
  const words = [[]];
  [...r.rush.display].forEach((ch, i) => {
    if (ch === " ") { words.push([]); return; }
    words[words.length - 1].push(/[A-Z0-9]/.test(ch) ? ((full || r.rush.revealed.has(i)) ? ch : "_") : ch);
  });
  return words;
}
function publicRoom(r) {
  const rushOn = r.mode === "rush" && r.rush && ["rush", "results"].includes(r.phase);
  return {
    code: r.code, hostId: r.hostId, phase: r.phase, mode: r.mode, minPlayers: MIN_PLAYERS[r.mode],
    round: r.round, totalRounds: r.totalRounds,
    players: leaderboard(r), leaderboard: leaderboard(r), maxPlayers: MAX_PLAYERS, playersCount: r.players.size,
    clues: r.clues.map(c => ({ name: r.players.get(c.playerId)?.name || "Player", text: c.text })),
    currentTurnName: r.turnOrder[r.turnIndex] ? r.players.get(r.turnOrder[r.turnIndex])?.name : null,
    timeLeft: r.timeLeft || 0, votesCast: r.votes.size, voteRound: r.voteRound || 1,
    revoteTargets: (r.phase === "revote" ? r.revoteTargets.map(id => ({ id, name: r.players.get(id)?.name || "Player" })) : []),
    lastResult: r.lastResult || null,
    rush: rushOn ? {
      maskWords: maskWords(r, r.phase === "results"), category: r.rush.category,
      clue: (r.rush.clueShown || r.phase === "results") ? r.rush.clue : null,
      solvedIds: [...r.solved.keys()], total: connectedPlayers(r).length
    } : null,
    feed: rushOn ? r.feed : []
  };
}
function sendRoom(r) { io.to(r.code).emit("room:update", publicRoom(r)); }
function tellPlayer(id, event, data) { io.to(id).emit(event, data); }
function clearTimer(r) { if (r.timer) clearInterval(r.timer); r.timer = null; }
function pushFeed(r, item) { r.feed.push(item); if (r.feed.length > 40) r.feed.shift(); }

/* ---------- round flow ---------- */
function beginRound(r) {
  if (r.mode === "rush") return beginRush(r);
  clearTimer(r);
  const players = connectedPlayers(r);
  if (players.length < MIN_PLAYERS.imposter) { r.phase = "lobby"; sendRoom(r); return; }
  r.players.forEach(p => { p.roundStart = p.score; });
  r.phase = "secret"; r.clues = []; r.votes = new Map(); r.voteTimes = new Map(); r.voteRound = 1; r.revoteTargets = [];
  r.turnOrder = players.map(p => p.id).sort(() => Math.random() - .5); r.turnIndex = 0;
  const pair = IMPOSTER_PAIRS[Math.floor(Math.random() * IMPOSTER_PAIRS.length)];
  const flip = Math.random() < .5;
  r.mainWord = flip ? pair[1] : pair[0]; r.imposterWord = flip ? pair[0] : pair[1]; r.category = pair[2];
  r.imposterId = players[Math.floor(Math.random() * players.length)].id;
  for (const p of r.players.values()) tellPlayer(p.id, "game:secret", {
    word: p.id === r.imposterId ? r.imposterWord : r.mainWord, isImposter: p.id === r.imposterId, round: r.round
  });
  r.phase = "clues"; sendRoom(r); promptCurrentPlayer(r);
}
function promptCurrentPlayer(r) {
  clearTimer(r);
  if (r.turnIndex >= r.turnOrder.length) {
    r.phase = "discussion"; r.timeLeft = DISCUSS_SECONDS; sendRoom(r);
    io.to(r.code).emit("game:notice", "Clue round complete. Discuss who you think the imposter is.");
    r.timer = setInterval(() => {
      if (!rooms.has(r.code) || r.phase !== "discussion") return clearTimer(r);
      r.timeLeft--; sendRoom(r); if (r.timeLeft <= 0) startVoting(r);
    }, 1000); return;
  }
  const p = r.players.get(r.turnOrder[r.turnIndex]);
  if (!p) { r.turnIndex++; return promptCurrentPlayer(r); }
  const pid = p.id, idx = r.turnIndex;
  r.timeLeft = CLUE_SECONDS;
  io.to(r.code).emit("game:turn", { playerId: pid, playerName: p.name, index: idx + 1, total: r.turnOrder.length });
  r.timer = setInterval(() => {
    if (!rooms.has(r.code) || r.phase !== "clues" || r.turnIndex !== idx || r.turnOrder[idx] !== pid) return clearTimer(r);
    r.timeLeft--;
    if (r.timeLeft <= 0) { r.clues.push({ playerId: pid, text: "(skipped)" }); r.turnIndex++; return promptCurrentPlayer(r); }
    sendRoom(r);
  }, 1000);
  sendRoom(r);
}
function startVoting(r, revote = false) {
  clearTimer(r); r.phase = revote ? "revote" : "voting"; r.votes = new Map(); r.voteTimes = new Map(); r.timeLeft = VOTE_SECONDS;
  sendRoom(r); io.to(r.code).emit("game:notice", revote ? "Revote: choose only between the tied players." : "Voting is open. Choose who you think the imposter is.");
  r.timer = setInterval(() => {
    if (!rooms.has(r.code) || !(["voting", "revote"].includes(r.phase))) return clearTimer(r);
    r.timeLeft--; sendRoom(r); if (r.timeLeft <= 0) resolveVote(r);
  }, 1000);
}
const speedBonus = left => left >= 20 ? 2 : left >= 10 ? 1 : 0;
function applyScoring(r, caught, outId) {
  for (const [voter, target] of r.votes) {
    const p = r.players.get(voter); if (!p) continue;
    if (target === r.imposterId) { if (caught) p.score += 2 + speedBonus(r.voteTimes.get(voter) || 0); }
    else p.score -= 1;
  }
  const imp = r.players.get(r.imposterId);
  if (caught) { if (imp) imp.score -= 2; }
  else {
    if (imp) imp.score += outId ? 4 : 3;
    const out = outId && r.players.get(outId); if (out) out.score -= 2;
  }
}
function finishWithOutcome(r, caught, counts, reason, outId) {
  clearTimer(r); applyScoring(r, caught, outId);
  if (caught) {
    r.phase = "imposter_guess"; r.lastVoteCounts = counts; r.lastReason = reason;
    tellPlayer(r.imposterId, "game:lastChance", { prompt: "You were caught. Guess the majority word for +2 points." });
    io.to(r.code).emit("game:notice", "The imposter was caught. They get one final chance to guess the majority word for +2 points.");
    r.timeLeft = GUESS_SECONDS; sendRoom(r);
    r.timer = setInterval(() => {
      if (!rooms.has(r.code) || r.phase !== "imposter_guess") return clearTimer(r);
      r.timeLeft--; sendRoom(r);
      if (r.timeLeft <= 0) revealRound(r, true, r.lastVoteCounts, r.lastReason, false);
    }, 1000);
  } else revealRound(r, false, counts, reason, false);
}
function resolveVote(r) {
  clearTimer(r);
  if (!["voting", "revote"].includes(r.phase)) return;
  const counts = {}; for (const target of r.votes.values()) counts[target] = (counts[target] || 0) + 1;
  const max = Math.max(0, ...Object.values(counts));
  const leaders = Object.keys(counts).filter(id => counts[id] === max && max > 0);
  if (leaders.length === 0) { applyScoring(r, false, null); return revealRound(r, false, counts, "no_votes", false); }
  if (leaders.length === 1) return finishWithOutcome(r, leaders[0] === r.imposterId, counts, r.phase, leaders[0]);
  if (r.phase === "voting") {
    r.revoteTargets = leaders; r.voteRound = 2; io.to(r.code).emit("game:notice", "The vote is tied. A revote will decide between the tied players.");
    return startVoting(r, true);
  }
  applyScoring(r, false, null); revealRound(r, false, counts, "tie", false);
}
function revealRound(r, caught, counts, reason, guessed) {
  clearTimer(r); r.phase = "results";
  r.lastResult = {
    mode: "imposter", imposterName: r.players.get(r.imposterId)?.name || "Unknown", mainWord: r.mainWord,
    imposterWord: r.imposterWord, caught, guessed, reason,
    voteCounts: Object.entries(counts || {}).map(([id, count]) => ({ name: r.players.get(id)?.name || "Player", count })),
    changes: [...r.players.values()].map(p => ({ name: p.name, delta: p.score - (p.roundStart || 0) })),
    leaderboard: leaderboard(r)
  };
  io.to(r.code).emit("game:result", r.lastResult); sendRoom(r);
}

/* ---------- Word Rush ---------- */
function beginRush(r) {
  clearTimer(r);
  if (connectedPlayers(r).length < MIN_PLAYERS.rush) { r.phase = "lobby"; sendRoom(r); return; }
  let pool = RUSH_WORDS.filter(w => !r.usedRush.has(w[0]));
  if (!pool.length) { r.usedRush.clear(); pool = RUSH_WORDS.slice(); }
  const [word, category, clue] = pool[Math.floor(Math.random() * pool.length)];
  r.usedRush.add(word);
  r.rush = { display: word, norm: norm(word), category, clue, revealed: new Set(), clueShown: false };
  r.solved = new Map(); r.feed = []; r.lastGuessAt = new Map();
  r.players.forEach(p => { p.roundStart = p.score; });
  r.phase = "rush"; r.timeLeft = RUSH_SECONDS; sendRoom(r);
  r.timer = setInterval(() => {
    if (!rooms.has(r.code) || r.phase !== "rush") return clearTimer(r);
    r.timeLeft--; const elapsed = RUSH_SECONDS - r.timeLeft;
    if (elapsed >= CLUE_AT) r.rush.clueShown = true;
    if (REVEAL_AT.includes(elapsed)) revealLetter(r);
    sendRoom(r); if (r.timeLeft <= 0) endRush(r);
  }, 1000);
}
function revealLetter(r) {
  const idx = [...r.rush.display].map((ch, i) => /[A-Z0-9]/.test(ch) ? i : -1).filter(i => i >= 0 && !r.rush.revealed.has(i));
  const max = Math.min(3, Math.floor(r.rush.norm.length / 3));
  if (r.rush.revealed.size >= max || !idx.length) return;
  r.rush.revealed.add(idx[Math.floor(Math.random() * idx.length)]);
}
function endRush(r) {
  if (r.phase !== "rush") return;
  clearTimer(r); r.phase = "results"; r.rush.clueShown = true;
  r.lastResult = {
    mode: "rush", word: r.rush.display, category: r.rush.category, clue: r.rush.clue,
    solvers: [...r.solved.entries()].map(([id, points]) => ({ name: r.players.get(id)?.name || "Player", points })),
    missed: connectedPlayers(r).filter(p => !r.solved.has(p.id)).map(p => p.name),
    leaderboard: leaderboard(r)
  };
  r.timeLeft = RESULT_SECONDS; sendRoom(r); io.to(r.code).emit("game:result", r.lastResult);
  r.timer = setInterval(() => {
    if (!rooms.has(r.code) || r.phase !== "results") return clearTimer(r);
    r.timeLeft--; sendRoom(r); if (r.timeLeft <= 0) advance(r);
  }, 1000);
}
function advance(r) {
  clearTimer(r);
  if (r.round >= r.totalRounds) {
    r.phase = "matchover"; r.lastResult = { ...(r.lastResult || {}), leaderboard: leaderboard(r) };
    sendRoom(r); io.to(r.code).emit("game:notice", "Match complete. The final leaderboard is ready.");
    return { matchover: true };
  }
  r.round++; r.lastResult = null; beginRound(r); return {};
}
function resetMatch(r) {
  clearTimer(r); r.players.forEach(p => { p.score = 0; p.roundStart = 0; }); r.round = 0; r.phase = "lobby"; r.clues = []; r.votes = new Map();
  r.voteTimes = new Map(); r.lastResult = null; r.imposterId = null; r.mainWord = null; r.imposterWord = null; r.revoteTargets = []; r.voteRound = 1;
  r.rush = null; r.solved = new Map(); r.feed = []; r.usedRush = new Set();
}

/* ---------- housekeeping ---------- */
function uniqueName(r, name) {
  const taken = new Set([...r.players.values()].map(p => p.name.toLowerCase()));
  let n = name, i = 2;
  while (taken.has(n.toLowerCase())) n = `${name.slice(0, 14)} ${i++}`;
  return n;
}
function touchRoom(r) { if (r.cleanup) clearTimeout(r.cleanup); r.cleanup = null; }
function scheduleCleanup(r) {
  if (r.cleanup) clearTimeout(r.cleanup);
  r.cleanup = setTimeout(() => {
    if (rooms.get(r.code) === r && connectedPlayers(r).length === 0) { clearTimer(r); rooms.delete(r.code); }
  }, EMPTY_ROOM_MS);
}
const remap = (m, oldId, newId, keysOnly = true) => {
  const out = new Map(); for (const [k, v] of m) out.set(k === oldId ? newId : k, keysOnly ? v : (v === oldId ? newId : v)); return out;
};
// A reconnecting phone gets a new socket id; move the player's old id to the new one everywhere.
function migratePlayer(r, oldId, newId) {
  if (oldId === newId) return;
  const p = r.players.get(oldId); if (!p) return;
  r.players.delete(oldId); p.id = newId; r.players.set(newId, p);
  if (r.hostId === oldId) r.hostId = newId;
  if (r.imposterId === oldId) r.imposterId = newId;
  r.turnOrder = r.turnOrder.map(id => id === oldId ? newId : id);
  r.revoteTargets = r.revoteTargets.map(id => id === oldId ? newId : id);
  r.clues.forEach(c => { if (c.playerId === oldId) c.playerId = newId; });
  r.votes = remap(r.votes, oldId, newId, false);
  r.voteTimes = remap(r.voteTimes, oldId, newId);
  r.solved = remap(r.solved, oldId, newId);
  r.lastGuessAt = remap(r.lastGuessAt, oldId, newId);
  if (r.lastVoteCounts) { const c = {}; for (const [k, v] of Object.entries(r.lastVoteCounts)) c[k === oldId ? newId : k] = v; r.lastVoteCounts = c; }
}
// Runs when a player has been gone longer than the grace period.
function handleAbsence(r, p) {
  p.dropTimer = null;
  if (!rooms.has(r.code) || p.connected || r.players.get(p.id) !== p) return;
  if (r.hostId === p.id) { const next = connectedPlayers(r).find(x => x.id !== p.id); if (next) r.hostId = next.id; }
  if (r.phase === "lobby") r.players.delete(p.id);
  else if (r.phase === "clues" && r.turnOrder[r.turnIndex] === p.id) { r.clues.push({ playerId: p.id, text: "(skipped)" }); r.turnIndex++; promptCurrentPlayer(r); }
  else if (["voting", "revote"].includes(r.phase) && connectedPlayers(r).length > 0 && connectedVotes(r) >= connectedPlayers(r).length) resolveVote(r);
  else if (r.phase === "rush" && allSolved(r)) endRush(r);
  sendRoom(r);
  if (connectedPlayers(r).length === 0) scheduleCleanup(r);
}

/* ---------- sockets ---------- */
io.on("connection", socket => {
  socket.on("room:create", ({ name, totalRounds }, cb) => {
    name = String(name || "Player").trim().slice(0, 18) || "Player";
    const rounds = Math.max(MIN_ROUNDS, Math.min(MAX_ROUNDS, Number.parseInt(totalRounds, 10) || 5));
    let code; do { code = makeCode(); } while (rooms.has(code));
    const token = newToken(); const player = { id: socket.id, name, score: 0, roundStart: 0, connected: true, token };
    const room = {
      code, hostId: socket.id, players: new Map([[socket.id, player]]), phase: "lobby", mode: "imposter", round: 0, totalRounds: rounds,
      clues: [], votes: new Map(), voteTimes: new Map(), turnOrder: [], turnIndex: 0, timeLeft: 0, timer: null, revoteTargets: [], voteRound: 1,
      rush: null, solved: new Map(), feed: [], lastGuessAt: new Map(), usedRush: new Set()
    };
    rooms.set(code, room); socket.join(code); cb?.({ ok: true, code, token }); sendRoom(room);
  });
  socket.on("room:join", ({ code, name }, cb) => {
    code = String(code || "").trim().toUpperCase(); name = String(name || "Player").trim().slice(0, 18) || "Player";
    const r = rooms.get(code); if (!r) return cb?.({ ok: false, error: "Room not found." });
    if (r.phase !== "lobby" && r.phase !== "matchover") return cb?.({ ok: false, error: "This game is already in progress." });
    if (r.players.size >= MAX_PLAYERS) return cb?.({ ok: false, error: `Room is full. Maximum ${MAX_PLAYERS} players allowed.` });
    touchRoom(r); const token = newToken();
    const player = { id: socket.id, name: uniqueName(r, name), score: 0, roundStart: 0, connected: true, token };
    r.players.set(socket.id, player); socket.join(code);
    cb?.({ ok: true, code, token }); sendRoom(r);
  });
  socket.on("room:rejoin", ({ code, token } = {}, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r) return cb?.({ ok: false, error: "Room not found." });
    const p = [...r.players.values()].find(x => x.token && x.token === String(token || "")); if (!p) return cb?.({ ok: false, error: "Player not found in this room." });
    if (p.dropTimer) { clearTimeout(p.dropTimer); p.dropTimer = null; }
    touchRoom(r); migratePlayer(r, p.id, socket.id); p.connected = true; socket.join(r.code);
    if (r.mode === "imposter" && r.mainWord && ["clues", "discussion", "voting", "revote", "imposter_guess", "results"].includes(r.phase))
      tellPlayer(socket.id, "game:secret", { word: socket.id === r.imposterId ? r.imposterWord : r.mainWord, isImposter: socket.id === r.imposterId, round: r.round });
    if (r.phase === "clues") { const cp = r.players.get(r.turnOrder[r.turnIndex]); if (cp) tellPlayer(socket.id, "game:turn", { playerId: cp.id, playerName: cp.name, index: r.turnIndex + 1, total: r.turnOrder.length }); }
    if (r.phase === "imposter_guess" && socket.id === r.imposterId) tellPlayer(socket.id, "game:lastChance", { prompt: "You were caught. Guess the majority word for +2 points." });
    cb?.({ ok: true, code: r.code, phase: r.phase, hasVoted: r.votes.has(socket.id) }); sendRoom(r);
  });
  socket.on("game:setMode", ({ code, mode }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r) return cb?.({ ok: false, error: "Room not found." });
    if (socket.id !== r.hostId) return cb?.({ ok: false, error: "Only the host can change the mode." });
    if (r.phase !== "lobby") return cb?.({ ok: false, error: "The mode can only be changed in the lobby." });
    if (!["imposter", "rush"].includes(mode)) return cb?.({ ok: false, error: "Unknown mode." });
    r.mode = mode; cb?.({ ok: true }); sendRoom(r);
  });
  socket.on("game:setRounds", ({ code, totalRounds }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r) return cb?.({ ok: false, error: "Room not found." });
    if (socket.id !== r.hostId) return cb?.({ ok: false, error: "Only the host can change match settings." });
    if (r.phase !== "lobby") return cb?.({ ok: false, error: "Rounds can only be changed in the lobby." });
    const n = Number.parseInt(totalRounds, 10); if (!Number.isFinite(n) || n < MIN_ROUNDS || n > MAX_ROUNDS) return cb?.({ ok: false, error: `Choose between ${MIN_ROUNDS} and ${MAX_ROUNDS} rounds.` });
    r.totalRounds = n; cb?.({ ok: true }); sendRoom(r);
  });
  socket.on("game:start", ({ code }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r) return cb?.({ ok: false, error: "Room not found." });
    if (socket.id !== r.hostId) return cb?.({ ok: false, error: "Only the host can start." });
    if (r.phase !== "lobby") return cb?.({ ok: false, error: "A match is already running." });
    const need = MIN_PLAYERS[r.mode];
    if (connectedPlayers(r).length < need) return cb?.({ ok: false, error: `At least ${need} players are needed.` });
    r.round = 1; r.lastResult = null; cb?.({ ok: true }); beginRound(r);
  });
  socket.on("game:clue", ({ code, text }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r || r.phase !== "clues") return cb?.({ ok: false, error: "Clue round is not active." });
    if (r.turnOrder[r.turnIndex] !== socket.id) return cb?.({ ok: false, error: "Wait for your turn." });
    text = String(text || "").trim().slice(0, 24); if (!text) return cb?.({ ok: false, error: "Enter a clue first." });
    if (/\s/.test(text)) return cb?.({ ok: false, error: "Use a single word." });
    const n = norm(text); if (!n) return cb?.({ ok: false, error: "Use letters or numbers." });
    const own = norm(socket.id === r.imposterId ? r.imposterWord : r.mainWord);
    if (n === own || (own.length >= 5 && n.includes(own))) return cb?.({ ok: false, error: "You can't use your own secret word." });
    if (r.clues.some(c => norm(c.text) === n)) return cb?.({ ok: false, error: "That clue has already been used." });
    clearTimer(r); r.clues.push({ playerId: socket.id, text }); r.turnIndex++; cb?.({ ok: true }); promptCurrentPlayer(r);
  });
  socket.on("chat:send", ({ code, text }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r || !["lobby", "discussion", "results", "matchover"].includes(r.phase)) return cb?.({ ok: false, error: "Chat is unavailable right now." });
    text = String(text || "").trim().slice(0, 300); if (!text) return cb?.({ ok: false, error: "Message cannot be empty." });
    const p = r.players.get(socket.id); if (!p) return cb?.({ ok: false, error: "You are not in this room." });
    io.to(r.code).emit("chat:message", { name: p.name, text, time: Date.now() }); cb?.({ ok: true });
  });
  socket.on("game:vote", ({ code, targetId }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r || !["voting", "revote"].includes(r.phase)) return cb?.({ ok: false, error: "Voting is not active." });
    if (!r.players.has(socket.id) || socket.id === targetId || !r.players.has(targetId)) return cb?.({ ok: false, error: "Invalid vote." });
    if (r.phase === "revote" && !r.revoteTargets.includes(targetId)) return cb?.({ ok: false, error: "You can only vote for a tied player." });
    if (r.votes.has(socket.id)) return cb?.({ ok: false, error: "You have already voted." });
    r.votes.set(socket.id, targetId); r.voteTimes.set(socket.id, r.timeLeft); cb?.({ ok: true }); sendRoom(r);
    if (connectedVotes(r) >= connectedPlayers(r).length) resolveVote(r);
  });
  socket.on("game:lastGuess", ({ code, guess }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r || r.phase !== "imposter_guess" || socket.id !== r.imposterId) return cb?.({ ok: false, error: "You don't have a last-chance guess right now." });
    clearTimer(r);
    const correct = norm(guess) === norm(r.mainWord);
    if (correct) r.players.get(socket.id).score += 2;
    cb?.({ ok: true, correct }); revealRound(r, true, r.lastVoteCounts, r.lastReason, correct);
  });
  socket.on("rush:guess", ({ code, text }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase());
    if (!r || r.mode !== "rush" || r.phase !== "rush") return cb?.({ ok: false, error: "No word is active right now." });
    const p = r.players.get(socket.id); if (!p) return cb?.({ ok: false, error: "You are not in this room." });
    if (r.solved.has(socket.id)) return cb?.({ ok: false, error: "You already solved this word." });
    const now = Date.now(); if (now - (r.lastGuessAt.get(socket.id) || 0) < 400) return cb?.({ ok: false, error: "Slow down." });
    r.lastGuessAt.set(socket.id, now);
    const raw = String(text || "").trim().slice(0, 40); const g = norm(raw); if (!g) return cb?.({ ok: false, error: "Type a guess first." });
    if (g === r.rush.norm) {
      const points = Math.max(2, Math.round(10 * r.timeLeft / RUSH_SECONDS)) + ([3, 2, 1][r.solved.size] || 0);
      p.score += points; r.solved.set(socket.id, points); pushFeed(r, { type: "solved", name: p.name });
      cb?.({ ok: true, correct: true, points }); sendRoom(r);
      if (allSolved(r)) endRush(r);
      return;
    }
    const close = r.rush.norm.length >= 4 && lev(g, r.rush.norm) <= 1;
    pushFeed(r, close ? { type: "close", name: p.name } : { type: "guess", name: p.name, text: raw });
    cb?.({ ok: true, correct: false, close }); sendRoom(r);
  });
  socket.on("game:next", ({ code }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r || socket.id !== r.hostId || r.phase !== "results") return cb?.({ ok: false, error: "Only the host can continue." });
    cb?.({ ok: true, ...advance(r) });
  });
  socket.on("game:newMatch", ({ code }, cb) => {
    const r = rooms.get(String(code || "").toUpperCase()); if (!r || socket.id !== r.hostId || r.phase !== "matchover") return cb?.({ ok: false, error: "Only the host can start a new match." });
    resetMatch(r); cb?.({ ok: true }); sendRoom(r);
  });
  socket.on("disconnect", () => {
    for (const r of rooms.values()) {
      const p = r.players.get(socket.id); if (!p) continue;
      p.connected = false; sendRoom(r);
      if (p.dropTimer) clearTimeout(p.dropTimer);
      p.dropTimer = setTimeout(() => handleAbsence(r, p), GRACE_MS);
      if (connectedPlayers(r).length === 0) scheduleCleanup(r);
    }
  });
});
server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
