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

## D9 — Líder fixo provisório no transporte (até a eleição existir)
**Decisão:** enquanto a eleição de líder (Frente C) não estiver integrada, o líder é
definido de forma **estática** pela variável de ambiente `LEADER_ID` (default: `node1`).
O transporte (Frente B) expõe os ganchos `isLeader()` e `leaderTarget()` em
`node-server/src/index.js`, que a eleição dinâmica deve substituir depois.
**Motivo:** desacoplar as frentes — o jogo já roda ponta a ponta (gRPC + WebSocket +
encaminhamento ao líder) sem depender da eleição estar pronta.
**Consequência:** temporário; não tolera queda do líder até a Frente C/D assumir o papel.
Detalhes de implementação em [`08-implementacao-frente-b.md`](08-implementacao-frente-b.md).
