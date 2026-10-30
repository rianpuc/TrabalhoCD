// Cliente web — frente P2.
// TODO(P2): renderizar GameState recebido e enviar ações (PlayCard/DrawCard/SayUno).

const logEl = document.getElementById('log');
const log = (m) => { logEl.textContent += '\n' + m; };

document.getElementById('connect').addEventListener('click', () => {
  const url = document.getElementById('url').value;
  log('conectando a ' + url + ' …');
  try {
    const ws = new WebSocket(url);
    ws.onopen = () => { log('conectado'); ws.send(JSON.stringify({ type: 'JoinMatch' })); };
    ws.onmessage = (ev) => log('<< ' + ev.data);
    ws.onclose = () => log('conexão fechada');
    ws.onerror = () => log('erro de conexão (o backend WS ainda é um stub — TODO P2)');
  } catch (e) {
    log('falha: ' + e.message);
  }
});
