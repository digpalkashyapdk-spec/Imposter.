# Imposter

Online multiplayer word games for 2 to 10 players, played in a browser.

**Play:** https://imposter-party-3nxp.onrender.com/

If the page is slow to load, wait about a minute and refresh. The server sleeps when nobody is playing.

## Getting started

1. One person opens the link, enters a nickname and taps **Create private room**.
2. They share the room code with the others.
3. Everyone else opens the link, enters a nickname, types the code and taps **Join**.
4. The host picks a **game mode** and the **match length** (5 to 30 rounds), then taps **Start game**.

---

## Mode 1: Imposter

**Players:** 3 to 10.

Everyone receives a secret word. All players share the same word, except one imposter, who receives a very similar one (for example Whisky and Bourbon). Nobody knows who the imposter is.

### Each round

1. **Clues.** In turn, each player gives **one word** as a clue. You have **15 seconds**, or your turn is skipped. You can't use your own secret word, and a clue that has already been used can't be repeated.
2. **Discussion.** The room has **60 seconds** to talk in the chat.
3. **Voting.** Everyone votes secretly for the imposter within **30 seconds**. You can't vote for yourself.
4. **Reveal.** The imposter and both words are shown and points are given out.

### Ties and missing votes

- A tied vote leads to a **revote** between only the tied players.
- If the revote is also tied, or nobody votes, the imposter escapes.

### The imposter's last chance

A caught imposter has **20 seconds** to guess the majority word.

### Scoring

| Event | Points |
| --- | --- |
| You voted for the imposter and they were caught | +2, plus +1 if you voted within the first 20 seconds, or +2 if within the first 10 seconds |
| You voted for someone who was not the imposter | −1 |
| The imposter is caught | −2 for the imposter |
| The caught imposter guesses the majority word | +2 |
| The imposter escapes | +3 for the imposter |
| The imposter escapes because an innocent player got the most votes | +4 for the imposter, −2 for that player |

---

## Mode 2: Word Rush

**Players:** 2 to 10.

A hidden word appears as blanks. Everyone tries to guess it before the others.

### Each round

1. You see the **category** and the number of letters.
2. Letters are revealed gradually, at **20, 35 and 50 seconds**.
3. A written **clue** appears at **30 seconds**.
4. Type your guess and send it. Wrong guesses are visible to everyone in the guess feed. A guess that is one letter away shows only as "is close".
5. The round ends when everyone has solved the word or after **60 seconds**. The answer is revealed, and the next word starts after 10 seconds. The host can skip the wait.

### Scoring

| Event | Points |
| --- | --- |
| Solving the word | 2 to 10, depending on how much time was left |
| First, second and third to solve | +3, +2, +1 |

The player with the most points when the last round ends wins the match.

---

## Connection and rejoining

- If your connection drops or you switch apps, you rejoin your game automatically when you return.
- If you close the tab completely, you can't rejoin a game that has already started.
- If a player stays away for more than 20 seconds, the game moves on without them. If the host leaves, another player becomes host.

## Running it yourself

Built with Node.js, Express and Socket.IO.

1. Install Node.js 18 or newer.
2. Run `npm install`, then `npm start`.
3. Open `http://localhost:3000`.

Rooms and scores are kept in memory and are cleared when the server restarts.
