// Cliente web — frente B (Transporte & Front).
// Renderiza o GameState recebido via WebSocket e envia ações
// (PlayCard/DrawCard/SayUno). Cliente "burro": toda a lógica está no backend.

const $ = (id) => document.getElementById(id);
const logEl = $('log');
const log = (m) => {
  logEl.textContent += '\n' + m;
  logEl.scrollTop = logEl.scrollHeight;
};

let ws = null;
let me = null;          // playerId deste cliente
let myTurn = false;     // é a minha vez?

// Failover: se o nó cair, tenta os outros (o líder novo já tem o estado
// replicado; JoinMatch com o mesmo nome reconecta o jogador à partida).
const FALLBACK_NODES = ['ws://localhost:8080', 'ws://localhost:8081', 'ws://localhost:8082'];
let nodes = [];
let nodeIdx = 0;
let wantConnected = false;

$('connect').addEventListener('click', connect);
$('draw').addEventListener('click', () => send({ type: 'DrawCard' }));
$('uno').addEventListener('click', () => send({ type: 'SayUno' }));

function connect() {
  const url = $('url').value.trim();
  me = $('player').value.trim() || 'jogador';
  nodes = [url, ...FALLBACK_NODES.filter((u) => u !== url)];
  nodeIdx = 0;
  wantConnected = true;
  if (ws) { ws.onclose = null; ws.close(); }
  open(nodes[nodeIdx]);
}

function open(url) {
  log(`conectando a ${url} como "${me}"…`);
  try {
    ws = new WebSocket(url);
  } catch (e) {
    return log('falha: ' + e.message);
  }
  ws.onopen = () => {
    log(`conectado a ${url}`);
    send({ type: 'JoinMatch', playerId: me });
  };
  ws.onmessage = (ev) => onMessage(ev.data);
  ws.onerror = () => {};
  ws.onclose = () => {
    if (!wantConnected) return log('conexão fechada');
    nodeIdx = (nodeIdx + 1) % nodes.length;
    log(`conexão com ${url} perdida; tentando ${nodes[nodeIdx]} em 1s…`);
    setTimeout(() => open(nodes[nodeIdx]), 1000);
  };
}

function send(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return log('não conectado');
  ws.send(JSON.stringify(obj));
}

function onMessage(data) {
  let msg;
  try { msg = JSON.parse(data); } catch { return log('<< (não-JSON) ' + data); }

  if (msg.type === 'Error') return log('⚠ ' + msg.message);
  if (msg.type === 'Info') return log('ℹ ' + msg.message);
  if (msg.type === 'StateUpdate') return render(msg.state, msg.you ?? me);
  log('<< ' + data);
}

function render(state, you) {
  if (!state) return;
  myTurn = state.currentTurn === you;

  // Mesa (estado público)
  const top = state.discardTop;
  const topStr = top ? `${top.color} ${top.value}` : '—';
  const players = (state.players ?? [])
    .map((p) => {
      const mark = p.playerId === state.currentTurn ? '▶ ' : '';
      return `${mark}${p.playerId} (${p.cardCount})`;
    })
    .join(' · ');

  const winner = state.winner
    ? `<div class="turn-me">🏆 Vencedor: ${state.winner}</div>`
    : `<div class="${myTurn ? 'turn-me' : ''}">Vez de: ${state.currentTurn}${myTurn ? ' (você!)' : ''}</div>`;

  $('table').innerHTML = `
    <div>Topo do descarte: <b>${topStr}</b> &nbsp; | &nbsp; Cor ativa: <b>${state.activeColor}</b></div>
    <div>Sentido: ${state.clockwise ? 'horário ↻' : 'anti-horário ↺'} &nbsp; | &nbsp; Monte: ${state.drawPileSize ?? '?'} cartas</div>
    <div>Jogadores: ${players}</div>
    ${winner}
  `;

  renderHand(state.hand ?? []);
}

function renderHand(hand) {
  const el = $('hand');
  el.innerHTML = '';
  for (const card of hand) {
    const div = document.createElement('div');
    div.className = `card ${card.color}`;
    div.textContent = card.value;
    div.title = `${card.color} ${card.value}`;
    div.addEventListener('click', () => playCard(card));
    el.appendChild(div);
  }
}

function playCard(card) {
  if (!myTurn) return log('não é a sua vez');
  let chosenColor;
  if (card.color === 'WILD') {
    chosenColor = (prompt('Escolha a cor (RED/YELLOW/GREEN/BLUE):', 'RED') || 'RED')
      .trim()
      .toUpperCase();
  }
  send({ type: 'PlayCard', card, chosenColor });
}
