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
3. Líder: adquire o "direito de jogar" (exclusão mútua), incrementa o **relógio de Lamport**,
   valida a jogada contra as regras do Uno.
4. Líder aplica a jogada ao estado e **replica** o novo estado às réplicas via gRPC (`ReplicateState`).
5. Líder/réplicas empurram o estado atualizado para os browsers conectados via **WebSocket** (`StateUpdate`).

## Principais mensagens gRPC (entre nós) — rascunho do `.proto`

> Os nomes vão evoluir; isto é o contrato conceitual para o grupo discutir.

```proto
service UnoNode {
  // Jogo
  rpc ForwardAction (ActionRequest) returns (Ack);        // réplica -> líder
  rpc ReplicateState (GameState) returns (Ack);           // líder -> réplicas

  // Eleição de líder (Bully)
  rpc Election (ElectionMsg) returns (Ack);               // "estou me candidatando"
  rpc Coordinator (CoordinatorMsg) returns (Ack);         // "eu sou o novo líder"

  // Detecção de falha
  rpc Heartbeat (HeartbeatMsg) returns (Ack);             // "estou vivo"
}

message ActionRequest {
  string match_id = 1;
  string player_id = 2;
  ActionType type = 3;   // PLAY_CARD, DRAW, SAY_UNO, ...
  Card card = 4;
  uint64 lamport = 5;    // relógio lógico do remetente
}
```

## Principais mensagens WebSocket (browser ↔ nó)

| Direção | Mensagem | Conteúdo |
|---|---|---|
| browser → nó | `JoinMatch` | id do jogador, id da partida |
| browser → nó | `PlayCard` | carta escolhida |
| browser → nó | `DrawCard` | pedido de compra |
| browser → nó | `SayUno` | jogador gritou "Uno" |
| nó → browser | `StateUpdate` | estado público da partida + mão privada do jogador |
| nó → browser | `Error` | jogada inválida, não é sua vez, etc. |

## Estado da partida (o que é replicado)

- Baralho de compra (ordem).
- Pilha de descarte (carta do topo + cor ativa).
- Mãos de cada jogador.
- De quem é a vez + sentido de rotação (horário/anti-horário).
- Relógio de Lamport atual.
- Quem é o líder.
