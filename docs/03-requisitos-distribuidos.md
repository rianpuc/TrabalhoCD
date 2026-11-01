# 03 — Requisitos Distribuídos (como cada um aparece no Uno)

O enunciado da Entrega 1 exige ao menos dois itens. O projeto entrega três requisitos
principais: **RPC**, **relógio lógico** e **eleição de líder**. O controle de concorrência
foi implementado como complemento. Bibliotecas são usadas no transporte; Lamport, Bully,
serialização, Ricart–Agrawala, heartbeat e replicação foram escritos pelo grupo.

Além disso, a configuração padrão possui três nós (o mínimo do enunciado é dois). Operações
de rede destinadas a vários pares são iniciadas em paralelo, enquanto mutações do estado
são intencionalmente serializadas para preservar a partida.

---

## 1. RPC — gRPC (Entrega 1) ✅

**Onde:** toda comunicação **entre nós** (servidor ↔ servidor).
**O que:** definimos um serviço `UnoNode` num arquivo `.proto` com os métodos de jogo,
eleição e heartbeat (ver `02-arquitetura.md`).
**Biblioteca:** `@grpc/grpc-js` + `@grpc/proto-loader` (permitido — é só comunicação).
**Prova na demo:** mostrar os nós trocando `ForwardAction`/`ReplicateState` nos logs.

---

## 2. Relógio lógico — Lamport (Entrega 1) ✅

**Problema que resolve:** dois jogadores (ou duas réplicas) podem gerar eventos "ao mesmo
tempo"; precisamos de uma **ordem total/causal** consistente entre os nós.
**Como:** cada nó mantém um contador `L`.
- Antes de enviar uma mensagem: `L = L + 1`, e envia `L` junto.
- Ao receber mensagem com `Lm`: `L = max(L, Lm) + 1`.
Ações encaminhadas, estados replicados e heartbeats carregam o timestamp de Lamport.
Mensagens WebSocket, que não possuem timestamp externo, avançam o relógio como eventos
locais. O líder usa o timestamp da ação na fila de mutações e `compareEvents` oferece
ordenação por `(lamport, nodeId)`.
**Implementação manual:** contador + regra de máximo, sem biblioteca.
**Prova na demo:** logs com `L=` mostram o relógio crescendo de forma causal entre nós.

---

## 3. Eleição de líder — Bully (Valentão) (Entrega 1) ✅

**Problema que resolve:** só **um** nó pode ser o autoritativo da partida. Se ele cair,
quem assume?
**Como (Bully):**
- Cada nó tem um `id` numérico.
- Quando um nó percebe que o líder caiu, manda `Election` para todos com id **maior**.
- Se ninguém maior responde, ele se declara líder e manda `Coordinator` para todos.
- Se alguém maior responde, ele espera esse assumir.
**Implementação manual:** `BullyElection`, com transporte injetado por callbacks e
timeouts configuráveis.
**Prova na demo:** derrubar o container do líder e ver outro nó assumir (logs + o jogo continua).

---

## 4. Controle de concorrência/exclusão mútua (Entrega 1 — complemento) ✅

**Problema que resolve:** garantir que apenas **um** evento altere o estado da partida por vez
(o “direito de jogar a vez” é a seção crítica).

**Implementação usada no jogo:** `LeaderSerializer`, uma fila única no líder ordenada por
Lamport. O líder é o único escritor e executa uma mutação por vez.

**Implementação didática adicional:** `RicartAgrawala`, com REQUEST/REPLY, estados
RELEASED/WANTED/HELD e adiamento por prioridade. Está isolada e coberta por testes, mas
não faz parte do caminho do jogo, porque a topologia já usa líder autoritativo.

**Prova:** testes de duas tarefas concorrentes e de prioridade; na demo, ações simultâneas
são processadas uma a uma e somente a válida para o turno altera a partida.

---

## 5. Tratamento de falhas (Entrega 2 — OBRIGATÓRIO) ✅

**Como:**
- **Detecção:** heartbeats periódicos via gRPC (`Heartbeat`). Se o líder não responde em T, é
  considerado morto.
- **Recuperação:** dispara **eleição** (item 3); novo líder restaura a partida a partir do
  estado **replicado** (item 6) e os clientes reconectam.
- **Reintegração:** nó que volta entra como réplica e recebe o estado atual.
**Prova na demo:** `docker stop` no líder durante uma partida → novo líder → partida segue.

---

## 6. Replicação de estado (Entrega 2 — escolhido) ✅

**Problema que resolve:** se o líder cair, o estado da partida não pode se perder.
**Como:** o líder replica o `GameState` para as réplicas a cada mutação (`ReplicateState`).
- Modelo entregue: **replicação primário-backup** (líder = primário).
- Réplicas rejeitam snapshots com Lamport menor e são ressincronizadas ao retornar.
- **2PC não foi implementado**; permanece como possível evolução.
**Prova na demo:** após a queda do líder, a réplica promovida continua a partida no ponto exato.

---

## Resumo: o que é "manual" vs. "biblioteca"

| Item | Biblioteca OK? | Implementar à mão? |
|---|---|---|
| Transporte gRPC | ✅ `@grpc/grpc-js` | — |
| Transporte WebSocket | ✅ `ws` | — |
| Relógio de Lamport | ❌ | ✅ |
| Eleição Bully | ❌ | ✅ |
| Exclusão mútua | ❌ | ✅ |
| Heartbeat / detecção de falha | ❌ (lógica à mão) | ✅ |
| Replicação primário-backup | ❌ | ✅ |
