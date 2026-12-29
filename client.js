const socket=io();
const $=id=>document.getElementById(id);
let roomCode=null,myId=null,roomState=null,mySecret=null,currentTurn=null,hasVoted=false,isHost=false,lastPhase=null;
const SKEY="imposterSession";
const saveSession=(code,token)=>{try{sessionStorage.setItem(SKEY,JSON.stringify({code,token}));}catch{}};
const loadSession=()=>{try{return JSON.parse(sessionStorage.getItem(SKEY)||"null");}catch{return null;}};
const clearSession=()=>{try{sessionStorage.removeItem(SKEY);}catch{}};
const show=(id,yes=true)=>$(id).classList.toggle("hidden",!yes);
const setError=(id,msg="")=>{$(id).textContent=msg;};
const emitAck=(event,data)=>new Promise(resolve=>socket.emit(event,data,resolve));
const nameValue=()=>$("name").value.trim()||"Player";
const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const MODE_LABEL={imposter:"IMPOSTER",rush:"WORD RUSH"};
const MODE_BLURB={
  imposter:"One player has a different word. Give one-word clues, then vote the imposter out.",
  rush:"A hidden word appears as blanks. Letters and a clue are revealed as time runs out. Guess it before the others."
};
const PHASE_LABEL={lobby:"LOBBY",secret:"STARTING",clues:"CLUES",discussion:"DISCUSSION",voting:"VOTING",revote:"REVOTE",imposter_guess:"FINAL GUESS",rush:"WORD RUSH",results:"RESULTS",matchover:"MATCH OVER"};
const CHAT_PHASES=["lobby","discussion","results","matchover"];
const SECRET_PHASES=["clues","discussion","voting","revote","imposter_guess","results"];
const VIEW_IDS=["turnBox","clueForm","voteBox","resultBox","guessForm","rushBox"];
const setView=list=>VIEW_IDS.forEach(id=>show(id,list.includes(id)));
const signed=n=>n>0?`+${n}`:String(n);

function enterRoom(code){roomCode=code;$("codeLabel").textContent=code;$("shareCode").textContent=code;show("home",false);show("game",true);$("messages").innerHTML="";}
$("create").onclick=async()=>{const res=await emitAck("room:create",{name:nameValue(),totalRounds:5});if(!res?.ok)return setError("homeError",res?.error||"Could not create room.");myId=socket.id;saveSession(res.code,res.token);enterRoom(res.code);};
$("join").onclick=async()=>{const res=await emitAck("room:join",{code:$("roomCode").value.trim().toUpperCase(),name:nameValue()});if(!res?.ok)return setError("homeError",res?.error||"Could not join room.");myId=socket.id;saveSession(res.code,res.token);enterRoom(res.code);};
$("copy").onclick=async()=>{try{await navigator.clipboard.writeText(roomCode);$("copy").textContent="Copied";}catch{$("copy").textContent=roomCode;}};
$("modeSetting").onchange=async()=>{if(!roomCode||!isHost)return;const res=await emitAck("game:setMode",{code:roomCode,mode:$("modeSetting").value});if(!res?.ok)setError("gameError",res?.error||"Could not change the mode.");};
$("roundSetting").onchange=async()=>{if(!roomCode||!isHost)return;const res=await emitAck("game:setRounds",{code:roomCode,totalRounds:$("roundSetting").value});if(!res?.ok)setError("gameError",res?.error||"Could not update rounds.");};
$("start").onclick=async()=>{setError("gameError");const res=await emitAck("game:start",{code:roomCode});if(!res?.ok)setError("gameError",res?.error||"Unable to start.");};
$("next").onclick=async()=>{const res=await emitAck("game:next",{code:roomCode});if(!res?.ok)setError("gameError",res?.error||"Unable to continue.");};
$("newMatch").onclick=async()=>{const res=await emitAck("game:newMatch",{code:roomCode});if(!res?.ok)setError("gameError",res?.error||"Unable to start a new match.");};
$("sendClue").onclick=submitClue;$("clueInput").addEventListener("keydown",e=>{if(e.key==="Enter")submitClue();});
async function submitClue(){const text=$("clueInput").value.trim();const res=await emitAck("game:clue",{code:roomCode,text});if(!res?.ok)return setError("gameError",res?.error||"Could not submit clue.");setError("gameError");$("clueInput").value="";show("clueForm",false);}
$("chatForm").onsubmit=async e=>{e.preventDefault();const text=$("chatInput").value.trim();if(!text)return;const res=await emitAck("chat:send",{code:roomCode,text});if(!res?.ok)setError("gameError",res?.error||"Chat unavailable.");else $("chatInput").value="";};
$("guessForm").onsubmit=async e=>{e.preventDefault();const guess=$("guessInput").value.trim();if(!guess)return;const res=await emitAck("game:lastGuess",{code:roomCode,guess});if(!res?.ok)return setError("gameError",res?.error||"Guess failed.");show("guessForm",false);$("guessFeedback").textContent=res.correct?"Correct. +2 points.":"Not correct. No bonus points.";};
$("rushForm").onsubmit=async e=>{
  e.preventDefault();const text=$("rushInput").value.trim();if(!text)return;$("rushInput").value="";
  const res=await emitAck("rush:guess",{code:roomCode,text});$("rushInput").focus();
  if(!res?.ok)return setError("gameError",res?.error||"Guess failed.");
  setError("gameError");$("rushStatus").textContent=res.correct?`Correct. +${res.points} points.`:res.close?"Close.":"Not it.";
};

socket.on("connect",async()=>{
  myId=socket.id;
  const saved=loadSession();if(!saved?.code||!saved?.token)return;
  const res=await emitAck("room:rejoin",saved);
  if(res?.ok){lastPhase=res.phase;hasVoted=!!res.hasVoted;if(!roomCode)enterRoom(res.code);else roomCode=res.code;setError("gameError","");}
  else{clearSession();if(roomCode){roomCode=null;show("game",false);show("home",true);setError("homeError","You were disconnected too long and could not rejoin that game.");}}
});

function renderRush(r){
  const rs=r.rush;if(!rs)return;
  $("rushCategory").textContent=`CATEGORY: ${rs.category.toUpperCase()}`;
  $("rushTimer").textContent=r.phase==="rush"?`${r.timeLeft}s`:"";
  $("rushMask").innerHTML=rs.maskWords.map(w=>`<div class="mword">${w.map(c=>{
    const blank=c==="_",punct=!/[A-Z0-9]/.test(c);
    return `<span class="mchar${punct?" punct":""}">${blank?"":escapeHtml(c)}</span>`;}).join("")}</div>`).join("");
  $("rushClue").textContent=rs.clue?`Clue: ${rs.clue}`:"A clue appears halfway through the round.";
  const solved=rs.solvedIds.includes(socket.id);
  const canGuess=r.phase==="rush"&&!solved;
  show("rushForm",r.phase==="rush");
  $("rushInput").disabled=!canGuess;$("rushForm").querySelector("button").disabled=!canGuess;
  if(solved&&r.phase==="rush"&&!$("rushStatus").textContent.startsWith("Correct"))$("rushStatus").textContent="You solved it. Waiting for the others.";
  const feed=$("rushFeed");
  feed.innerHTML=r.feed.map(f=>f.type==="solved"?`<div class="solved"><b>${escapeHtml(f.name)}</b>guessed the word</div>`:f.type==="close"?`<div class="close"><b>${escapeHtml(f.name)}</b>is close</div>`:`<div><b>${escapeHtml(f.name)}</b>${escapeHtml(f.text)}</div>`).join("");
  feed.scrollTop=feed.scrollHeight;
}

socket.on("room:update",r=>{
  if(roomCode&&r.code!==roomCode)return;roomState=r;isHost=r.hostId===socket.id;
  if(r.phase!==lastPhase){
    if(r.phase==="voting"||r.phase==="revote")hasVoted=false;
    if(r.phase==="rush"){$("rushStatus").textContent="";$("rushInput").value="";setTimeout(()=>$("rushInput").focus(),50);}
    if(r.phase==="lobby")mySecret=null;
    lastPhase=r.phase;
  }
  $("roundLabel").textContent=`${r.round}/${r.totalRounds}`;$("playerCount").textContent=`${r.playersCount}/${r.maxPlayers}`;
  $("modeLabel").textContent=MODE_LABEL[r.mode]||"";
  $("players").innerHTML=r.players.map(p=>`<div class="player"><span class="avatar">${escapeHtml(p.name.slice(0,1).toUpperCase())}</span><span>${escapeHtml(p.name)}${p.id===r.hostId?'<span class="host">HOST</span>':''}</span><span class="score">${p.score} pts</span></div>`).join("");
  $("leaderboard").innerHTML=r.leaderboard.map((p,i)=>`<div class="rank-row"><span class="rank">${i+1}</span><span>${escapeHtml(p.name)}</span><b>${p.score} pts</b></div>`).join("");
  $("clues").innerHTML=r.clues.map(c=>`<div class="clue"><b>${escapeHtml(c.name)}</b><span>${escapeHtml(c.text)}</span></div>`).join("");
  $("phaseLabel").textContent=PHASE_LABEL[r.phase]||r.phase.toUpperCase();
  const chatOn=CHAT_PHASES.includes(r.phase);
  $("chatStatus").textContent=chatOn?"Chat open":"Chat paused";$("chatInput").disabled=!chatOn;$("chatForm").querySelector("button").disabled=!chatOn;
  show("hostActions",isHost&&["lobby","results","matchover"].includes(r.phase));show("start",isHost&&r.phase==="lobby");show("next",isHost&&r.phase==="results");show("newMatch",isHost&&r.phase==="matchover");
  show("modeSettings",isHost&&r.phase==="lobby");show("roundSettings",isHost&&r.phase==="lobby");$("modeSetting").value=r.mode;$("roundSetting").value=String(r.totalRounds);
  show("secretCard",r.mode==="imposter"&&!!mySecret&&SECRET_PHASES.includes(r.phase));
  if(r.phase==="lobby"){
    $("headline").textContent="Waiting for players";
    $("subhead").textContent=`${MODE_BLURB[r.mode]} ${r.playersCount}/${r.maxPlayers} players, at least ${r.minPlayers} needed to start.`;
    setView([]);
  }else if(r.phase==="clues"){
    $("headline").textContent="Give your clue";
    $("subhead").textContent=`One word per player. ${r.currentTurnName?`${r.currentTurnName} is up, ${r.timeLeft}s left.`:""}`;
    setView(["turnBox"]);
    $("turnBox").textContent=r.currentTurnName?`${r.currentTurnName}'s turn to give a clue`:"Clue round";
    show("clueForm",currentTurn===socket.id);
  }else if(r.phase==="discussion"){
    $("headline").textContent="Discuss and investigate";$("subhead").textContent=`Voting starts when the timer ends. ${r.timeLeft}s remaining.`;setView([]);
  }else if(r.phase==="voting"||r.phase==="revote"){
    $("headline").textContent=r.phase==="revote"?"Tie-break revote":"Who is the imposter?";
    $("subhead").textContent=`${r.phase==="revote"?"Choose only from the tied players. ":"Choose one player. "}Votes are anonymous. Faster correct votes score more. ${r.timeLeft}s remaining.`;
    setView(["voteBox"]);
    const candidates=r.phase==="revote"?r.revoteTargets:r.players.filter(p=>p.connected);
    $("votePlayers").innerHTML=candidates.filter(p=>p.id!==socket.id).map(p=>`<button data-id="${p.id}" ${hasVoted?"disabled":""}>${escapeHtml(p.name)}</button>`).join("");
    $("votePlayers").querySelectorAll("button").forEach(b=>b.onclick=()=>castVote(b.dataset.id));
  }else if(r.phase==="imposter_guess"){
    $("headline").textContent="Imposter's last chance";$("subhead").textContent=`The imposter has one final guess for +2 points. ${r.timeLeft}s remaining.`;
    setView(["guessForm"]);show("guessForm",!!mySecret?.isImposter);
  }else if(r.phase==="rush"){
    $("headline").textContent="Guess the word";
    const sv=r.rush?r.rush.solvedIds.length:0,tot=r.rush?r.rush.total:0;
    $("subhead").textContent=`${sv}/${tot} players have solved it. Faster guesses score more.`;
    setView(["rushBox"]);renderRush(r);
  }else if(r.phase==="results"){
    $("headline").textContent="Round complete";
    $("subhead").textContent=r.mode==="rush"?`Next word in ${r.timeLeft}s.`:"Check the reveal and the updated leaderboard.";
    setView(r.mode==="rush"?["rushBox","resultBox"]:["resultBox"]);
    if(r.mode==="rush")renderRush(r);
    if(r.lastResult)renderResult(r.lastResult);
  }else if(r.phase==="matchover"){
    $("headline").textContent="Match complete";$("subhead").textContent="Final standings are in. The host can start a new match.";
    setView(["resultBox"]);
    $("resultBox").innerHTML=`<strong>FINAL LEADERBOARD</strong><br>${r.leaderboard.map((p,i)=>`${i+1}. ${escapeHtml(p.name)} — ${p.score} pts`).join("<br>")}`;
  }
});
socket.on("game:secret",data=>{
  mySecret=data;hasVoted=false;show("secretCard",true);$("secretWord").textContent=data.word;
  $("roleHint").textContent=data.isImposter?"You are the imposter.":"You are on the majority team.";
  show("guessForm",false);$("guessFeedback").textContent="";
});
socket.on("game:turn",data=>{currentTurn=data.playerId;if(roomState?.phase==="clues")show("clueForm",data.playerId===socket.id);$("turnBox").textContent=`${data.playerName}'s turn (${data.index}/${data.total})`;});
socket.on("game:notice",msg=>{if(roomState?.mode!=="rush")$("subhead").textContent=msg;});
socket.on("game:lastChance",()=>{if(mySecret?.isImposter){show("guessForm",true);$("guessInput").value="";$("guessFeedback").textContent="";}});
socket.on("game:result",renderResult);
function renderResult(result){
  show("resultBox",true);
  const lb=`<br><br><b>Leaderboard</b><br>${(result.leaderboard||[]).map((p,i)=>`${i+1}. ${escapeHtml(p.name)} — ${p.score} pts`).join("<br>")}`;
  if(result.mode==="rush"){
    $("resultBox").innerHTML=`<strong>The word was ${escapeHtml(result.word)}</strong><br>${result.solvers.length?result.solvers.map((s,i)=>`${i+1}. ${escapeHtml(s.name)} ${signed(s.points)}`).join("<br>"):"Nobody solved it."}${result.missed.length?`<br><span class="muted">Missed: ${result.missed.map(escapeHtml).join(", ")}</span>`:""}${lb}`;
  }else{
    const why=result.reason==="tie"?"The revote was still tied, so the imposter escaped.":result.reason==="no_votes"?"Nobody voted, so the imposter escaped.":"";
    $("resultBox").innerHTML=`<strong>${result.caught?"The imposter was caught.":"The imposter escaped."}</strong><br>Imposter: <b>${escapeHtml(result.imposterName)}</b><br>Majority word: <b>${escapeHtml(result.mainWord)}</b><br>Imposter word: <b>${escapeHtml(result.imposterWord)}</b>${why?`<br>${why}`:""}${result.caught?`<br>${result.guessed?"The imposter guessed the word: +2 bonus.":"The imposter did not earn the last-chance bonus."}`:""}<br><br>${(result.voteCounts||[]).map(v=>`${escapeHtml(v.name)}: ${v.count} vote(s)`).join("<br>")}<br><br><b>This round</b><br>${(result.changes||[]).map(c=>`${escapeHtml(c.name)}: ${signed(c.delta)}`).join("<br>")}${lb}`;
  }
  hasVoted=false;
}
socket.on("chat:message",m=>{const div=document.createElement("div");div.className="message";const time=new Date(m.time).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});div.innerHTML=`<b>${escapeHtml(m.name)}</b>${escapeHtml(m.text)}<span class="time">${time}</span>`;$("messages").appendChild(div);$("messages").scrollTop=$("messages").scrollHeight;});
async function castVote(targetId){const res=await emitAck("game:vote",{code:roomCode,targetId});if(!res?.ok)return setError("gameError",res?.error||"Vote failed.");setError("gameError");hasVoted=true;$("votePlayers").querySelectorAll("button").forEach(b=>b.disabled=true);$("subhead").textContent="Vote submitted. Waiting for the others.";}
