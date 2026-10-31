# 01 — Decisões (ADR da etapa de discovery)

Registro curto das decisões tomadas e o **porquê**. Se mudarmos algo, atualizamos aqui.

---

## D1 — Tema: Jogo online (Uno)
**Decisão:** jogo multiplayer online de Uno, por turnos.
**Motivo:** mais divertido e visual; turno torna a sincronização tratável;
estado compartilhado (monte/descarte/vez) justifica os algoritmos distribuídos.
**Alternativas descartadas:** banco de dados distribuído (menos divertido),
segmentação de imagens (parte distribuída fica rasa demais).

## D2 — Modelo de turnos (não tempo real)
**Decisão:** jogo baseado em turnos.
**Motivo:** em tempo real, a sincronização (tick rate, reconciliação) viraria o
trabalho inteiro e estoura o prazo de 2 dias. Turno deixa a correção fácil de demonstrar.

## D3 — Linguagem: Node.js (front e back)
**Decisão:** Node.js no backend e no frontend web.
**Motivo:** front e back na mesma linguagem reduz atrito; `@grpc/grpc-js` é maduro.

## D4 — gRPC entre servidores; WebSocket para o browser
**Decisão:**
- **Servidor ↔ Servidor:** gRPC (aqui vivem eleição, relógios, exclusão mútua, replicação).
- **Browser ↔ Servidor:** WebSocket.
**Motivo:** o browser não fala gRPC nativo (precisa de HTTP/2 cru). gRPC-Web exigiria um
proxy Envoy — mais uma peça no Docker e mais tempo. O requisito de RPC/gRPC da matéria é
plenamente satisfeito na comunicação **entre os nós**, que é onde está a nota distribuída.
**Consequência:** o front é um cliente "burro" que renderiza estado e envia ações; toda a
lógica distribuída fica no backend.

## D5 — Topologia: cliente-servidor com líder autoritativo + réplicas
**Decisão:** N servidores; um é o **líder** (dono da verdade da partida), os outros são **réplicas**.
**Motivo:** modelo mais simples de manter consistente; encaixa eleição de líder (quem é o
autoritativo), replicação (backups), e tratamento de falha (líder cai → novo líder).

## D6 — Orquestração: Docker Compose
**Decisão:** cada nó roda em um container; subimos N nós com docker-compose.
**Motivo:** simula o sistema distribuído numa máquina só; fácil de derrubar um container
para demonstrar tolerância a falhas.

## D7 — Requisitos escolhidos
**Entrega 1 (precisamos de ≥2, vamos entregar mais para pontuar):**
- ✅ **gRPC (RPC)** — comunicação entre nós.
- ✅ **Relógio lógico (Lamport)** — ordenação de eventos de jogo.
- ✅ **Eleição de líder** — algoritmo do Valentão (Bully) ou Anel.
- 🔶 **Exclusão mútua distribuída** — opcional/esticar: proteger o "direito de jogar".

**Entrega 2:**
- ✅ **Tratamento de falhas** (obrigatório) — detecção via heartbeat + re-eleição.
- ✅ **Replicação** do estado da partida (escolhido entre réplicas / 2PC / análise).

## D8 — Escopo de regras do Uno
**Decisão:** subconjunto jogável (ver `04-regras-do-uno.md`), sem variações caseiras.
**Motivo:** regra demais consome tempo que deveria ir para a parte distribuída.

## D9 — Integração da resiliência (Frente D)
**Decisão:**
- Eleição **Bully** escolhida (não Anel). O líder não é mais fixo (`LEADER_ID` removido): no boot
  cada nó escuta heartbeats por ~2 intervalos; se descobrir um líder ativo, entra como réplica dele,
  senão dispara a eleição.
- O `GameState` replicado ganhou o campo **`engine_state`** (JSON com mãos, monte e roster). Mudança
  **aditiva** no `uno.proto`, sem quebrar campos existentes. Nunca vai ao browser.
- O Ack do `Heartbeat` carrega em `message` o id do líder conhecido.
- Réplica rejeita `ReplicateState` com Lamport menor que o último aplicado (não regride).
- Canais gRPC com backoff de reconexão curto (≤1s).
- Front tenta os outros nós (8080/8081/8082) quando a conexão cai e refaz `JoinMatch`.

**Motivo:** sem o estado completo, a réplica promovida não conseguia continuar a partida; sem a
descoberta de líder no boot, um nó de id alto que volta após falha venceria a eleição com estado
vazio e apagaria a partida. Os jogadores conectados a réplicas também precisam ver a própria mão.

**Limitação conhecida:** partição de rede pode gerar dois líderes (sem quórum) — fora do escopo.

## D10 — Líder fixo provisório no transporte (até a eleição existir)
**Decisão:** enquanto a eleição de líder (Frente C) não estiver integrada, o líder é
definido de forma **estática** pela variável de ambiente `LEADER_ID` (default: `node1`).
O transporte (Frente B) expõe os ganchos `isLeader()` e `leaderTarget()` em
`node-server/src/index.js`, que a eleição dinâmica deve substituir depois.
**Motivo:** desacoplar as frentes — o jogo já roda ponta a ponta (gRPC + WebSocket +
encaminhamento ao líder) sem depender da eleição estar pronta.
**Consequência:** temporário; não tolera queda do líder até a Frente C/D assumir o papel.
Detalhes de implementação em [`08-implementacao-frente-b.md`](08-implementacao-frente-b.md).


## D11 — Implementação da coordenação (Frente C)
**Decisão:**
- Os três algoritmos da frente são **manuais**, em `node-server/src/coordination/`:
  Lamport (`lamport.js`), eleição Bully (`election.js`) e exclusão mútua (`mutex.js`).
- **Lógica pura com transporte injetado por callback** (`sendElection`, `sendCoordinator`,
  `sendRequest`, `sendReply`): a coordenação não abre socket nem conhece gRPC; o
  orquestrador liga os callbacks aos stubs.
- **Lamport** ganhou os helpers `stampOutgoing`/`observeIncoming` (além de `get()`), para o
  transporte carimbar/observar o relógio em **toda** mensagem sem conhecer a regra.
  `compareEvents` define a ordem total (desempate por `nodeId`).
- **Bully**: vence o maior id vivo; reentrante; re-eleição por timeout se o "maior" some
  após responder; timeouts e relógio `now` injetáveis (testes). Nó inalcançável conta como
  "não respondeu".
- **Exclusão mútua**: `LeaderSerializer` (fila única ordenada por Lamport no líder) é a
  estratégia principal; `RicartAgrawala` (permissões REQUEST/REPLY, estados
  RELEASED/WANTED/HELD) foi implementado como esticada para pontuar. Ambos baseados em Lamport.

**Motivo:** manter a Frente C desacoplada das frentes B e D (trabalho em paralelo e testes
sem rede/Docker). Os helpers de Lamport evitam espalhar a regra pela camada de transporte.
As duas estratégias de exclusão mútua atendem o item 4 (começar simples e esticar).

**Consequência:** o cabeamento dos módulos no `index.js` (frente B) e a descoberta de líder
no boot (frente D, D9) consomem estas classes por callbacks — a Frente C não toca `index.js`,
`grpc/`, `ws/`, `resilience/` nem o `uno.proto`.

**Correção registrada:** o início do dreno do `LeaderSerializer` é adiado por microtask
(`queueMicrotask`) para que mutações enfileiradas no mesmo tick sejam ordenadas por Lamport
antes de executar (sem isso, a primeira a chegar furava a fila). Bug pego por teste.
