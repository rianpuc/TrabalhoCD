# 03 — Requisitos Distribuídos (como cada um aparece no Uno)

Esta é a parte que a disciplina **mais avalia**. Cada requisito abaixo precisa estar
implementado **manualmente** (o enunciado permite bibliotecas só para a comunicação).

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
Cada evento de jogo (jogada, compra) carrega seu timestamp de Lamport; o líder usa isso
para ordenar eventos de forma determinística (desempate por id do nó).
**Implementar manualmente:** sim (contador + regra de max, sem lib).
**Prova na demo:** logar o relógio crescendo de forma causal entre os nós.

---

## 3. Eleição de líder — Bully (Valentão) (Entrega 1) ✅

**Problema que resolve:** só **um** nó pode ser o autoritativo da partida. Se ele cair,
quem assume?
**Como (Bully):**
- Cada nó tem um `id` numérico.
- Quando um nó percebe que o líder caiu, manda `Election` para todos com id **maior**.
- Se ninguém maior responde, ele se declara líder e manda `Coordinator` para todos.
- Se alguém maior responde, ele espera esse assumir.
**Alternativa:** algoritmo do **Anel**. Escolheremos um; registrar a escolha em `01-decisoes.md`.
**Prova na demo:** derrubar o container do líder e ver outro nó assumir (logs + o jogo continua).

---

## 4. Exclusão mútua distribuída (Entrega 1 — esticar) 🔶

**Problema que resolve:** garantir que apenas **um** evento altere o estado da partida por vez
(o "direito de jogar a vez" é uma seção crítica).
**Como (opções):**
- Simples: o **líder serializa** todas as mutações (naturalmente exclui mútua via fila única).
- Clássico didático: **Ricart–Agrawala** ou token ring entre os nós.
**Recomendação para o prazo:** começar com serialização no líder; se sobrar tempo, implementar
Ricart–Agrawala para ter o algoritmo "manual" explícito e pontuar mais.
**Prova na demo:** dois jogadores tentam jogar simultaneamente; só uma jogada é aceita por vez.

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
- Modelo inicial: **replicação primário-backup** (líder = primário).
- Esticar: garantir consistência com um mini **2PC** (prepare/commit) antes de confirmar a
  jogada ao jogador — rende pontos extra e é um dos itens sugeridos pelo enunciado.
**Prova na demo:** após a queda do líder, a réplica promovida continua a partida no ponto exato.

---

## Resumo: o que é "manual" vs. "biblioteca"

| Item | Biblioteca OK? | Implementar à mão? |
|---|---|---|
| Transporte gRPC | ✅ `@grpc/grpc-js` | — |
| Transporte WebSocket | ✅ `ws` | — |
| Relógio de Lamport | ❌ | ✅ |
| Eleição (Bully/Anel) | ❌ | ✅ |
| Exclusão mútua | ❌ | ✅ |
| Heartbeat / detecção de falha | ❌ (lógica à mão) | ✅ |
| Replicação / 2PC | ❌ | ✅ |
