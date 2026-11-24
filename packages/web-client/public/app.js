// Cliente web: desenha o GameState que chega por WebSocket e manda as ações.
// É um cliente burro — toda a lógica de jogo está no backend.

const $ = (id) => document.getElementById(id);
const logEl = $('log');
const log = (m) => {
  logEl.textContent += '\n' + m;
  logEl.scrollTop = logEl.scrollHeight;
};

let ws = null;
let me = null; //          playerId deste cliente
let myTurn = false; //     é a minha vez?

// Failover: se o nó cair, tenta os outros (o novo líder já tem o estado
// replicado; JoinMatch com o mesmo nome reconecta o jogador à partida).
//
// Lista de nós: ?nodes=ws://192.168.0.10:8080,ws://192.168.0.11:8080 na URL
// da página. Sem isso, usa as portas 8080-8082 do mesmo host que serviu a
// página — assim, abrir o front pelo IP da máquina já funciona na rede local.
const host = location.hostname || 'localhost';
const FALLBACK_NODES = (new URLSearchParams(location.search).get('nodes') ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (!FALLBACK_NODES.length) FALLBACK_NODES.push(`ws://${host}:8080`, `ws://${host}:8081`, `ws://${host}:8082`);
$('url').value = FALLBACK_NODES[0];

let nodes = [];
let nodeIdx = 0;
let wantConnected = false;
let attempt = 0; // tentativas seguidas sem sucesso (backoff exponencial)

$('connect').addEventListener('click', connect);
$('draw').addEventListener('click', () => send({ type: 'DrawCard' }));
$('uno').addEventListener('click', () => send({ type: 'SayUno' }));

function connect() {
  const url = $('url').value.trim();
  me = $('player').value.trim() || 'jogador';
  nodes = [url, ...FALLBACK_NODES.filter((u) => u !== url)];
  nodeIdx = 0;
  attempt = 0;
  wantConnected = true;
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
  open(nodes[nodeIdx]);
}

/** Espera antes da próxima tentativa: 250ms, 500ms, 1s, 2s, 4s (teto), com jitter. */
function backoff(n) {
  const d = Math.min(4000, 250 * 2 ** n);
  return Math.round(d / 2 + Math.random() * (d / 2));
}

function open(url) {
  log(`conectando a ${url} como "${me}"…`);
  try {
    ws = new WebSocket(url);
  } catch (e) {
    return log('falha: ' + e.message);
  }
  ws.onopen = () => {
    attempt = 0;
    log(`conectado a ${url}`);
    send({ type: 'JoinMatch', playerId: me });
  };
  ws.onmessage = (ev) => onMessage(ev.data);
  ws.onerror = () => {};
  ws.onclose = () => {
    if (!wantConnected) return log('conexão fechada');
    nodeIdx = (nodeIdx + 1) % nodes.length;
    const delay = backoff(attempt++);
    log(`conexão com ${url} perdida; tentando ${nodes[nodeIdx]} em ${delay}ms…`);
    setTimeout(() => open(nodes[nodeIdx]), delay);
  };
}

function send(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return log('não conectado');
  ws.send(JSON.stringify(obj));
}

function onMessage(data) {
  let msg;
  try {
    msg = JSON.parse(data);
  } catch {
    return log('<< (não-JSON) ' + data);
  }

  if (msg.type === 'Error') return log('erro: ' + msg.message);
  if (msg.type === 'Info') return log('info: ' + msg.message);
  if (msg.type === 'StateUpdate') return render(msg.state, msg.you ?? me);
  if (msg.type === 'Ack') return;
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

  const pending = state.pendingDraw > 0 ? ` | <b>compra pendente: ${state.pendingDraw}</b>` : '';
  const winner = state.winner
    ? `<div class="turn-me">Vencedor: ${state.winner}</div>`
    : `<div class="${myTurn ? 'turn-me' : ''}">Vez de: ${state.currentTurn}${myTurn ? ' (você!)' : ''}${pending}</div>`;

  $('table').innerHTML = `
    <div>Topo do descarte: <b>${topStr}</b> &nbsp; | &nbsp; Cor ativa: <b>${state.activeColor}</b></div>
    <div>Sentido: ${state.clockwise ? 'horário ↻' : 'anti-horário ↺'} &nbsp; | &nbsp; Monte: ${state.drawPileSize ?? '?'} cartas &nbsp; | &nbsp; versão do estado: ${state.version ?? '?'}</div>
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
    chosenColor = (prompt('Escolha a cor (RED/YELLOW/GREEN/BLUE):', 'RED') || 'RED').trim().toUpperCase();
  }
  send({ type: 'PlayCard', card, chosenColor });
}
