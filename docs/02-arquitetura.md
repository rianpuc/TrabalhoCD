# 02 — Arquitetura

## Visão de alto nível

```
   Browser (Jogador 1)        Browser (Jogador 2)        Browser (Jogador N)
         |  WebSocket               |  WebSocket               |  WebSocket
         +------------+-------------+-------------+------------+
                      |                           |
                 +----v----+                 +----v----+
                 |  Nó A   |   gRPC  <--->    |  Nó B   |
                 | (LÍDER) | <-------------->  | (réplica)|
                 +----+----+                 +----+----+
                      |   gRPC                     |
                      +------------+---------------+
                                   |
                              +----v----+
                              |  Nó C   |
                              | (réplica)|
                              +---------+
```

- **Browser (cliente):** só renderiza o estado e envia ações do jogador. Fala **WebSocket**
  com um dos nós.
- **Nó / servidor:** processa a lógica. Um nó é o **líder** (autoritativo); os demais são
  **réplicas**. Nós falam entre si via **gRPC**.

## Papéis das entidades

| Entidade | Papel |
|---|---|
| Cliente (browser) | Captura ações (jogar carta, comprar, gritar "Uno"), renderiza o estado recebido. |
| Nó líder | Mantém a verdade da partida. Valida jogadas, aplica regras, ordena eventos, replica o estado. |
| Nó réplica | Mantém cópia do estado. Encaminha ações ao líder. Candidato a virar líder se o atual cair. |

## Fluxo de uma jogada (caminho feliz)

1. Jogador clica numa carta → browser envia `PlayCard` via **WebSocket** ao nó ao qual está conectado.
2. Se esse nó **não** for o líder, ele encaminha a ação ao líder via **gRPC** (`ForwardAction`).
   Se o líder não responde ou mudou, a réplica **repete** com backoff exponencial, sempre com o
   mesmo `actionId` (Entrega 2).
3. Líder: adquire o "direito de jogar" (exclusão mútua), incrementa o **relógio de Lamport**,
   valida a jogada contra as regras do Uno e calcula o novo estado (ainda sem aplicar).
4. **Commit por quórum (Entrega 2):** o líder envia o novo estado às réplicas
   (`ReplicateState`, com época e versão) e espera a maioria confirmar. Só então aplica.
   Sem maioria, descarta e responde `NO_QUORUM` (o retry tenta de novo).
5. Líder/réplicas empurram o estado atualizado para os browsers conectados via **WebSocket** (`StateUpdate`).

## Principais mensagens gRPC (contrato implementado)

O arquivo [`packages/proto/uno.proto`](../packages/proto/uno.proto) define o serviço
`UnoNode`. Toda comunicação **entre servidores** usa estas RPCs unárias:

| Método | Direção típica | Conteúdo principal | Papel |
|---|---|---|---|
| `ForwardAction(ActionRequest)` | réplica → líder | partida, jogador, ação, carta/cor, Lamport e `action_id` | Encaminhar ação recebida por um nó que não é líder. |
| `ReplicateState(GameState)` | líder → réplica | estado público, `engine_state`, Lamport, líder, **época e versão** | Commit de uma mutação (quórum). |
| `Election(ElectionMsg)` | candidato → ids maiores | id do candidato e época | Executar a fase de candidatura do Bully. |
| `Coordinator(CoordinatorMsg)` | vencedor → pares | id do novo líder e **época nova** | Anunciar o coordenador eleito. |
| `Heartbeat(HeartbeatMsg)` | todos → todos | id, papel de líder, Lamport, época e versão | Indicar atividade e divulgar conhecimento do líder no `Ack`. |
| `FetchState(StateQuery)` | novo líder → todos | (resposta) cópia com época e versão | **Entrega 2:** recuperação, adotar a cópia mais nova. |

Todo `Ack` carrega a época de quem respondeu, e toda chamada tem prazo (deadline): um
peer travado vira `DEADLINE_EXCEEDED` em vez de pendurar a chamada.

O transporte recebe callbacks do orquestrador. Assim, `grpc/server.js` serializa e
entrega mensagens, mas não conhece regras do Uno, eleição ou replicação.

## Principais mensagens WebSocket (browser ↔ nó)

| Direção | Mensagem | Conteúdo |
|---|---|---|
| browser → nó | `JoinMatch` | id do jogador; a partida padrão é `match-1` |
| browser → nó | `PlayCard` | carta escolhida e cor ativa se for coringa |
| browser → nó | `DrawCard` | pedido de compra |
| browser → nó | `SayUno` | registro do aviso “Uno” |
| nó → browser | `StateUpdate` | estado público + mão privada daquele jogador |
| nó → browser | `Error` | ação inválida ou falha no encaminhamento |
| nó → browser | `Info` | informação de espera por jogadores |
| nó → browser | `Ack` | (só se a mensagem trouxe `reqId`) resultado da ação; usado pelos bots dos experimentos |

## Projeções do estado

O sistema mantém três visões relacionadas, com limites de privacidade explícitos:

1. **Estado interno do motor:** mãos de todos, monte ordenado, descarte, roster, turno,
   sentido, compras pendentes e vencedor.
2. **Visão do jogador:** estado público + somente a mão do destinatário. É enviada por
   WebSocket e nunca contém `engine_state`.
3. **Snapshot de replicação:** `GameState` público + `engine_state` serializado. Circula
   somente via `ReplicateState`, permitindo que uma réplica promovida continue a partida.

## Inicialização, eleição e reintegração

1. O Compose inicia três servidores com ids 1, 2 e 3 e uma aplicação web.
2. Cada nó abre gRPC e WebSocket e começa os heartbeats.
3. Durante dois intervalos, o nó procura um líder existente. Se não encontrar, inicia o
   Bully; o maior id alcançável vence.
4. Se o líder ficar mais de 3 s sem contato, o detector dispara nova eleição (com 1,5 s ele
   já aparece como SUSPEITO no log).
5. **Entrega 2:** o vencedor inaugura uma época nova, consulta a maioria (`FetchState`),
   adota a cópia de maior (época, versão), regrava com a época nova e só então aceita jogadas.
6. Um nó que retorna descobre o líder pelo `Ack` do heartbeat, entra como réplica e recebe
   o último snapshot por `syncPeer`. Se ele era o líder antigo, vê a época maior e se rebaixa.

## Organização dos módulos

| Caminho | Responsabilidade |
|---|---|
| `packages/game-engine/src/` | regras puras e transições imutáveis da partida |
| `node-server/src/grpc/` | serviço e clientes gRPC entre nós |
| `node-server/src/ws/` | WebSocket e adaptação entre mensagens e motor |
| `node-server/src/coordination/` | Lamport, Bully (com época) e exclusão mútua |
| `node-server/src/resilience/failure-detector.js` | heartbeat, VIVO/SUSPEITO/MORTO |
| `node-server/src/resilience/replication.js` | quórum, época/versão, recuperação |
| `node-server/src/resilience/retry.js` | timeout, retry com backoff, códigos de erro transitório |
| `node-server/src/resilience/logger.js` | logs padronizados e eventos para os experimentos |
| `node-server/src/index.js` | composição dos módulos por callbacks |
| `packages/web-client/` | interface web e reconexão entre nós (com backoff) |
| `experiments/` | cluster local, proxy de caos, bots, experimentos de falha e desempenho |
