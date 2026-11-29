# 08 — Implementação Integrada, Validação e Demonstração

> Documento técnico detalhado da implementação. O artigo submetido na Entrega 1 fica em
> [`../sbc_template/main.tex`](../sbc_template/main.tex) e foi compilado com 4 páginas.
> PUC Minas — Computação Distribuída — 2026.2 — Prof. Luigi D. C. Soares.
> Grupo: Rian (Motor), Gustavo (Transporte & Front), Lucas Marinho (Coordenação), Davi Godoi (Resiliência & Infra).

---

## 1. Resumo

Implementamos um **jogo de Uno multiplayer online por turnos** como um **sistema
distribuído** de N servidores (nós) cooperando para manter o estado de uma partida.
O jogo é o "palco" para demonstrar os requisitos da disciplina: **RPC (gRPC)**,
**relógio lógico de Lamport**, **eleição de líder (Bully)**, **exclusão mútua
distribuída**, **detecção/tratamento de falhas** e **replicação de estado**.

Arquitetura: **cliente-servidor com líder autoritativo + réplicas**. O browser fala
**WebSocket** com qualquer nó; os nós falam entre si por **gRPC**. Um nó é o **líder**
(dono da verdade da partida); os demais são **réplicas** que encaminham ações ao líder
e guardam cópia do estado para assumir se o líder cair.

Todos os algoritmos distribuídos foram implementados **à mão** (bibliotecas apenas
para o transporte, conforme o enunciado permite).

---

## 2. Arquitetura

```
   Browser (J1)        Browser (J2)        Browser (Jn)
        | WS                | WS                | WS
        +---------+---------+---------+---------+
                  |                   |
             +----v----+         +----v----+
             |  Nó 1   |  gRPC   |  Nó 2   |
             | réplica | <-----> | réplica |
             +----+----+         +----+----+
                  |   gRPC            |
                  +---------+---------+
                            |
                       +----v----+
                       |  Nó 3   |  (LÍDER — maior id vence o Bully)
                       | líder   |
                       +---------+
```

- **Browser (cliente "burro"):** só renderiza o `GameState` e envia ações
  (`JoinMatch`, `PlayCard`, `DrawCard`, `SayUno`). Nenhuma regra roda no front.
- **Nó líder:** mantém o estado autoritativo, valida jogadas, ordena eventos por
  Lamport, serializa as mutações (exclusão mútua) e replica o estado às réplicas.
- **Nó réplica:** encaminha ações do seu browser ao líder (`ForwardAction`), guarda
  a cópia replicada e é candidato a líder se o atual falhar.

### Organização do código (monorepo)

| Pacote | Frente | Responsável | Conteúdo |
|---|---|---|---|
| `packages/game-engine/` | A — Motor | Rian | Regras do Uno puras, sem rede (`deck`, `rules`, `match`). |
| `packages/node-server/src/grpc/`, `.../ws/` | B — Transporte & Front | Gustavo | Servidor gRPC entre nós + WebSocket p/ browser + `web-client`. |
| `packages/node-server/src/coordination/` | C — Coordenação | Lucas Marinho | Lamport, eleição Bully, exclusão mútua. |
| `packages/node-server/src/resilience/` | D — Resiliência | Davi Godoi | Heartbeat/detecção de falha + replicação. |
| `packages/proto/uno.proto` | Compartilhado | Gustavo + Lucas Marinho | Contrato gRPC (`UnoNode`) e `GameState`. |

O `packages/node-server/src/index.js` é o **orquestrador**: instancia cada frente e
injeta o transporte nelas por callbacks, mantendo as frentes desacopladas (a lógica
de eleição/replicação não conhece gRPC; o transporte não conhece as regras do jogo).

---

## 3. Fluxo de uma jogada (caminho feliz)

1. Jogador clica numa carta → o browser envia `PlayCard` por **WebSocket** ao nó a que
   está conectado.
2. Se esse nó **não** for o líder, ele encaminha a ação ao líder por **gRPC**
   (`ForwardAction`).
3. No líder: a ação entra na **fila única serializada** (exclusão mútua), o **relógio de
   Lamport** é observado/incrementado e a jogada é **validada** contra as regras do Uno.
4. O líder **aplica** a jogada (estado imutável → novo estado) e **replica** o novo
   `GameState` às réplicas por gRPC (`ReplicateState`).
5. Líder e réplicas **empurram** o estado atualizado aos browsers conectados via
   WebSocket (`StateUpdate`), cada um recebendo só a própria mão privada.

---

## 4. Implementação por requisito da disciplina

### 4.1. Motor de jogo (Frente A — Rian) — base do estado compartilhado

Arquivos: `packages/game-engine/src/{deck,rules,match}.js`.

- **Baralho** (`deck.js`): 108 cartas padrão (numéricas 0–9, ação Skip/Reverse/+2 por
  cor, 4 coringas e 4 coringas +4). Embaralhamento **Fisher–Yates** com `rng` injetável
  (testes determinísticos).
- **Regras** (`rules.js`): `isPlayable` (combina por cor ativa, número/símbolo, ou
  coringa) e `nextPlayerIndex` (próximo jogador considerando sentido e skip).
- **Partida** (`match.js`): classe `Match` com **estado imutável** — cada ação retorna um
  novo estado (facilita replicação e evita efeitos colaterais). Implementa `startMatch`,
  `applyAction` (PLAY_CARD / DRAW_CARD / SAY_UNO), efeitos de carta (skip, reverse, +2,
  coringa, +4), pendência de compra, reembaralhamento do descarte quando o monte esgota,
  condição de vitória e a projeção `toGameState` (público + mão privada).

Por que importa para o distribuído: o `GameState` serializável é **a unidade replicada**
e o objeto de **exclusão mútua** (o "direito de jogar a vez" é a seção crítica).

### 4.2. RPC — gRPC (Entrega 1) — Frente B

Arquivos: `packages/node-server/src/grpc/{proto,server.js}`, `packages/proto/uno.proto`.

- Serviço `UnoNode` com os métodos: `ForwardAction` (réplica→líder), `ReplicateState`
  (líder→réplicas), `Election` e `Coordinator` (Bully) e `Heartbeat` (detecção de falha).
- Transporte "burro": o servidor gRPC recebe `handlers` injetados pelo orquestrador e os
  invoca quando uma RPC chega — não conhece regras de jogo, eleição ou replicação.
- Clientes gRPC para os peers com **backoff de reconexão curto (≤1s)**, para que um nó que
  volta após falha seja alcançável rápido (o padrão do grpc-js cresceria até 120s).
- **Biblioteca permitida:** `@grpc/grpc-js` + `@grpc/proto-loader` (é só comunicação).

### 4.3. Relógio lógico de Lamport (Entrega 1) — Frente C

Arquivo: `packages/node-server/src/coordination/lamport.js`.

- Classe `LamportClock` **manual**: `tick()` (L = L+1 ao enviar/gerar evento) e
  `update(Lm)` (L = max(L, Lm)+1 ao receber).
- Helpers `stampOutgoing`/`observeIncoming` centralizam a regra nas mensagens que
  carregam `lamport`; mensagens WebSocket sem timestamp avançam o relógio como eventos
  locais.
- `compareEvents` define **ordem total** (desempate por `nodeId`), usada na fila de
  exclusão mútua para ordenar jogadas quase simultâneas de forma determinística.

### 4.4. Eleição de líder — Bully/Valentão (Entrega 1) — Frente C

Arquivo: `packages/node-server/src/coordination/election.js`.

- Classe `BullyElection` **manual**. Regra: vence o **maior id vivo**.
  - Ao suspeitar que o líder caiu: envia `Election` a todos de id maior. Se ninguém maior
    responde no timeout → se declara líder e anuncia `Coordinator`. Se alguém maior
    responde → espera o anúncio (e recomeça se ele não vier).
  - Ao receber `Election` de id menor: responde OK e inicia a própria eleição.
- **Descoberta de líder no boot** (decisão D9): no bootstrap o nó escuta heartbeats por
  ~2 intervalos; se ouvir um líder ativo, entra como réplica dele em vez de disputar
  eleição com estado vazio (evita que um nó de id alto que volta apague a partida).
- A lógica é pura: o transporte (gRPC) é injetado por callbacks.

### 4.5. Exclusão mútua distribuída (Entrega 1 — complemento) — Frente C

Arquivo: `packages/node-server/src/coordination/mutex.js`.

- **(1) `LeaderSerializer`** (usado em produção): todas as mutações do estado passam por
  uma **fila única** no líder, ordenada pela ordem total de Lamport. Garante que só um
  evento altera o estado por vez — a seção crítica é o "direito de jogar a vez".
- **(2) `RicartAgrawala`** (implementado como extra para pontuar): algoritmo clássico de
  exclusão mútua por permissões (REQUEST/REPLY, estados RELEASED/WANTED/HELD, adiamento),
  também baseado em Lamport. Disponível e testado, mas não está no caminho do jogo.

### 4.6. Tratamento de falhas (Entrega 2 — obrigatório)

Arquivos: `resilience/failure-detector.js`, `resilience/retry.js`, `grpc/server.js`,
`coordination/election.js`, `index.js`. Visão completa em `03-requisitos-distribuidos.md` §5.

- **Detecção:** heartbeats a cada 1 s, cada um com prazo próprio (a rodada nunca trava).
  Silêncio > 1,5 s → **SUSPEITO** (só log); > 3 s → **MORTO** (`onPeerDown`; se for o líder,
  `onLeaderDown` → eleição). Alarme uma vez por líder, rearmado quando ele volta.
- **Prazo em toda RPC gRPC** (`DEFAULT_DEADLINES`): nó travado vira `DEADLINE_EXCEEDED`.
- **Retry com backoff exponencial** (`retryWithBackoff`, 8×, 250 ms → 2 s, jitter): a réplica
  repete o encaminhamento até achar o novo líder, procurando-o de novo a cada tentativa.
- **Idempotência:** `actionId` único por ação; o líder guarda os últimos 256 no estado
  replicado e responde "já aplicada" a uma repetição.
- **Reintegração:** o `Ack` do heartbeat informa o líder conhecido; um nó que volta entra
  como réplica e é ressincronizado (`syncPeer`). Um líder antigo vê a época maior e se rebaixa.
- **Front:** reconexão em outro nó com backoff exponencial.

### 4.7. Controle de réplicas (Entrega 2 — expansão)

Arquivo: `resilience/replication.js` (`StateReplicator`). Visão completa em
`03-requisitos-distribuidos.md` §6 e decisões D13/D14.

- **Posição (época, versão)** em todo estado; a réplica só aceita posição maior e recusa
  época menor que a conhecida (`STALE_TERM`).
- **Commit por quórum** (`REPLICATION_MODE=quorum`): o líder só aplica e confirma depois que a
  maioria guardou o novo estado; sem maioria → `NO_QUORUM`, estado descartado.
- **Recuperação do novo líder:** `FetchState` na maioria; adota a cópia mais nova; regrava com
  a época nova; só então aceita jogadas (portão `leaderReady` no `index.js`).
- O `engine_state` (mãos, monte, roster, ids das ações aplicadas) só circula entre nós.
- Réplicas atrasadas são detectadas pelo Ack que falhou ou pela versão no heartbeat e
  ressincronizadas.

---

## 5. Contratos congelados (interface entre frentes)

Para as 4 frentes trabalharem em paralelo sem travar, três contratos foram fixados cedo:

1. **`packages/proto/uno.proto`** — mensagens gRPC entre nós (`UnoNode`, `GameState`).
2. **`message GameState`** — contrato de estado entre as frentes; o motor projeta os
   campos públicos/privados e o `MatchService` acrescenta `engine_state` à replicação.
3. **Mensagens WebSocket** browser↔nó (`JoinMatch`/`PlayCard`/`DrawCard`/`SayUno` →
   `StateUpdate`/`Error`/`Info`).

---

## 6. Roteiro passo a passo da demonstração

> Pré-requisitos: Docker + Docker Compose. Tudo roda em containers numa máquina só.

### Passo 0 — Subir o sistema
```bash
docker compose up --build        # ou: npm run up
```
Sobe **3 nós** (WS em 8080/8081/8082, gRPC interno 50051) + o **front** em
`http://localhost:3000`.

**O que mostrar nos logs:** cada nó inicia, troca heartbeats e a **eleição Bully**
elege o nó de maior id (nó 3) como líder:
```
[nó 3 ...] sou o novo líder (retomando a partida do estado replicado, lamport=0)
[nó 1 ...] líder agora é o nó 3
[nó 2 ...] líder agora é o nó 3
```
> Requisitos evidenciados aqui: **gRPC** (heartbeats/eleição nos logs), **Lamport**
> (o `L=` crescendo), **eleição Bully**.

### Passo 1 — Dois jogadores entram (em nós diferentes)
- Abra duas abas em `http://localhost:3000`.
- Aba 1: nome `alice`, conectar em `ws://localhost:8080` (nó 1).
- Aba 2: nome `bob`, conectar em `ws://localhost:8081` (nó 2).

A partida inicia automaticamente com 2 jogadores. Cada browser recebe **sua mão**.

**O que mostrar:** nos logs dos nós 1 e 2 aparece
`encaminhando JOIN ... ao líder` — ou seja, as réplicas **encaminham ao líder via gRPC**
(`ForwardAction`), que é o único a mutar o estado.
> Requisitos evidenciados: **gRPC `ForwardAction`**, **exclusão mútua** (mutações
> serializadas no líder), **replicação** (ambas as abas veem o mesmo estado público).

### Passo 2 — Jogar uma rodada
- Na aba de quem é a vez, clique numa carta jogável (coringa pede escolher a cor).
- Observe: o topo do descarte muda, a vez passa, e **ambas as abas atualizam** (prova de
  que o estado foi replicado entre os nós).
- Teste uma jogada **fora da vez** ou **inválida**: o nó responde `Error` sem derrubar
  a partida (robustez do motor + validação no líder).

### Passo 3 — Demonstração de falha (Entrega 2)
```bash
docker compose stop node3     # derruba o LÍDER no meio da partida
```
Observe nos logs das réplicas (em ~3s):
```
[nó 1 ...] líder 3 sem heartbeat há >3000ms -> iniciando eleição
[nó 2 ...] sou o novo líder (retomando a partida do estado replicado, lamport=...)
```
- O **nó 2** assume (próximo maior id) e **retoma a partida do estado replicado**.
- As abas conectadas aos nós 1 e 2 permanecem abertas e a partida **continua do ponto
  exato**, com o mesmo topo e as mesmas mãos. Se uma aba estiver ligada diretamente ao
  nó derrubado, o front tenta automaticamente os outros endereços e refaz `JoinMatch`.
> Requisitos evidenciados: **detecção de falha (heartbeat)**, **re-eleição Bully**,
> **replicação** (o novo líder não começa do zero).

### Passo 4 — Reintegração (opcional)
```bash
docker compose start node3
```
O nó 3 volta, ouve o líder atual pelos heartbeats e **entra como réplica** (não reassume
nem apaga a partida), sendo ressincronizado com o estado corrente.

### Passo 5 — Encerrar
```bash
docker compose down
```

---

## 7. Validação (testes)

```bash
npm test     # 98 testes (Node 20+); ou via Docker:
docker run --rm -v "$PWD":/app -w /app node:20-alpine sh -c "npm ci && npm test"
```

| Suíte | Cobre | Testes |
|---|---|---|
| `game-engine/test` | Regras, efeitos de carta, vitória, reembaralhamento | 28 |
| `coordination.test.js` | Lamport, Bully (com época e a corrida corrigida), exclusão mútua | 24 |
| `resilience.test.js` | Detector (SUSPEITO/MORTO, peer travado), quórum, época, recuperação | 25 |
| `retry.test.js` | Backoff, retry, timeout, classificação de erros | 7 |
| `match-service.test.js` | Commit antes de aplicar, idempotência, NOT_LEADER | 6 |
| `transport.test.js` | WebSocket, `ForwardAction`, `FetchState`, prazo (DEADLINE_EXCEEDED) | 7 |
| `cluster.integration.test.js` | 3 processos reais: `kill -9` no líder, sem perda, reintegração | 1 |

Experimentos de falha e de desempenho com medições: `experiments/` (README, seção
"Experimentos").

---

## 8. Mapa requisito → onde provar

| Requisito da disciplina | Implementação (à mão) | Como provar na demo |
|---|---|---|
| RPC (gRPC) | `grpc/server.js` + `uno.proto` | logs de `ForwardAction`/`ReplicateState` |
| Relógio de Lamport | `coordination/lamport.js` | `L=` crescendo de forma causal nos logs |
| Eleição de líder (Bully) | `coordination/election.js` | derrubar líder → outro assume |
| Exclusão mútua | `coordination/mutex.js` (serializer + Ricart–Agrawala) | jogadas aplicadas uma a uma, em ordem |
| Tratamento de falhas | `resilience/failure-detector.js`, `retry.js`, prazos em `grpc/server.js` | `kill 3` / `freeze 3` na demo → `[FALHA]`, `[RETRY]`, `[ELEIÇÃO]`, `[RECUPERAÇÃO]` |
| Controle de réplicas | `resilience/replication.js` (`StateReplicator`) | partida continua no ponto exato; `status` mostra as cópias em (época, versão) iguais |

---

## 9. Limitações conhecidas e escopo

- **Partição de rede:** pode haver dois nós se achando líder por alguns segundos, mas no modo
  `quorum` o lado sem maioria não confirma nada e se rebaixa ao ver a época maior (D14). No
  modo `async` (Entrega 1) o lado isolado confirma jogadas que depois se perdem — medido.
- **Tolera 1 falha em 3 nós.** Com 2 nós fora, o modo `quorum` para de aceitar jogadas.
- **Estado só em memória:** se os 3 nós caírem juntos, a partida se perde.
- **Desempenho:** commits um de cada vez, cada um esperando uma ida e volta à réplica, com o
  estado inteiro; melhorias futuras: group commit e envio só da diferença.
- **Regras do Uno:** subconjunto jogável (sem empilhar +2/+4, jump-in, desafio do +4) —
  decisão consciente de escopo (D8, `04-regras-do-uno.md`).
- **2PC** não foi implementado (D13).
- Sem matchmaking ou autenticação (fora de escopo, `00-visao-geral.md`).

---

## 10. Divisão de trabalho (quem responde o quê)

| Pessoa | Frente | Sabe defender |
|---|---|---|
| **Rian** | A — Motor | Regras do Uno, estado imutável, `GameState` serializável |
| **Gustavo** | B — Transporte & Front | gRPC entre nós, WebSocket, failover do front |
| **Lucas Marinho** | C — Coordenação | Lamport, Bully, exclusão mútua (serializer + Ricart–Agrawala) |
| **Davi Godoi** | D — Resiliência & Infra (+ Entrega 2) | detecção de falhas, prazos, retry/idempotência, quórum/época/recuperação, experimentos, Docker |
