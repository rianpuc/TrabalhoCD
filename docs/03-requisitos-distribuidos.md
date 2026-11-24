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

Arquivos: `resilience/failure-detector.js`, `resilience/retry.js`, `grpc/server.js`,
`coordination/election.js`, `index.js` (ligação), `web-client/public/app.js`.

| Falha | Como é detectada | Como o sistema se recupera |
|---|---|---|
| **Queda de nó** (`kill -9`) | heartbeat a cada 1 s; 3 s sem contato → MORTO (antes, a 1,5 s, vira SUSPEITO) | se era o líder: eleição Bully, nova época, recuperação do estado; se era réplica: o líder a marca "para trás" e ressincroniza quando volta |
| **Nó travado / partição** (conexão aberta, sem resposta) | **prazo (deadline)** em toda chamada gRPC; o heartbeat tem prazo próprio e não bloqueia a rodada | igual à queda; ao voltar, o nó vê época maior e se rebaixa |
| **Falha ao encaminhar jogada** (líder caiu no meio) | erro gRPC `UNAVAILABLE`/`DEADLINE_EXCEEDED` ou Ack `NOT_LEADER`/`NO_LEADER`/`NO_QUORUM` | **retry com backoff exponencial** (250 ms → 2 s, 8×) procurando o líder a cada tentativa; `actionId` impede aplicar duas vezes |
| **Navegador conectado a um nó que caiu** | WebSocket fecha | o front tenta os outros nós com backoff e refaz `JoinMatch` |
| **Nó que volta** | heartbeat volta a responder | entra como réplica (descobre o líder pelo Ack), recebe a cópia atual (`syncPeer`) |

**Logs:** cada linha mostra hora com ms, nó, Lamport e época, e uma etiqueta
(`[FALHA]`, `[SUSPEITA]`, `[ELEIÇÃO]`, `[RECUPERAÇÃO]`, `[RETRY]`, `[QUÓRUM]`, `[RÉPLICA]`).

**Prova:** `npm run demo` (`kill 3`, `freeze 3`) ou `docker compose kill -s SIGKILL node3`;
medições em `experiments/run-failover.js`; teste automatizado `cluster.integration.test.js`.

---

## 6. Controle de réplicas (Entrega 2 — expansão escolhida) ✅

Arquivo: `resilience/replication.js` (`StateReplicator`).

**Problema que resolve:** (1) jogada confirmada ao jogador não pode se perder se o líder cair;
(2) o Bully elege o maior id vivo, que pode não ter a cópia mais nova; (3) um líder antigo que
volta não pode sobrescrever a partida.

**Como:**
- **Posição (época, versão)** em todo estado. Réplica só troca a cópia por outra de posição
  maior e recusa estado de época menor que a conhecida (`STALE_TERM`).
- **Commit por quórum:** o líder calcula o novo estado, envia `ReplicateState` às réplicas e só
  confirma ao jogador quando a maioria (ele + 1, com N = 3) guardou. Sem maioria em 1 s → o
  estado é descartado e o jogador recebe `NO_QUORUM` (o retry tenta de novo).
- **Recuperação do novo líder:** `FetchState` na maioria dos nós; adota a cópia de maior
  posição; regrava com a época nova; só então aceita jogadas.
- **Por que funciona:** toda jogada confirmada está numa maioria; o novo líder ouve uma
  maioria; duas maiorias sempre têm um nó em comum.
- Modos para comparação: `async` (Entrega 1, sem garantia) e `all` (todos confirmam).

**2PC não foi implementado** (há um único escritor; ver D13 em `01-decisoes.md`).

**Prova:** cenários `lost-write` e `leader-freeze` de `experiments/run-failover.js`
comparam `async` × `quorum`.

---

## 7. Análise de desempenho (Entrega 2 — complemento experimental)

`experiments/run-benchmark.js`: 1 nó (centralizado) × 3 nós em `async`/`quorum`/`all`, com e
sem atraso de rede. Mede vazão, latência p50/p95/p99 e a diferença entre falar com o líder
ou com uma réplica. Num primário-backup não há speedup: o experimento mede o **custo** da
disponibilidade.

---

## Resumo: o que é "manual" vs. "biblioteca"

| Item | Biblioteca OK? | Implementar à mão? |
|---|---|---|
| Transporte gRPC | ✅ `@grpc/grpc-js` | — |
| Transporte WebSocket | ✅ `ws` | — |
| Relógio de Lamport | ❌ | ✅ |
| Eleição Bully (com época) | ❌ | ✅ |
| Exclusão mútua | ❌ | ✅ |
| Heartbeat / detecção de falha (VIVO/SUSPEITO/MORTO) | ❌ (lógica à mão) | ✅ |
| Retry com backoff + idempotência | ❌ | ✅ |
| Replicação com quórum, época e recuperação | ❌ | ✅ |
| Proxy de injeção de falhas (experimentos) | ❌ (só `net` do Node) | ✅ |
