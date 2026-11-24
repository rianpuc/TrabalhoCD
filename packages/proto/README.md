# packages/proto — Contrato gRPC compartilhado

**Conteúdo:** `uno.proto` — contrato de mensagens entre os NÓS (servidor ↔ servidor).

> Este é um **contrato congelado**: mudanças aqui afetam todas as partes do sistema.
> Na Entrega 2 todas as mudanças foram **aditivas** (campos com números novos e uma RPC
> nova), então um nó da Entrega 1 continua entendendo as mensagens.

Carregado em runtime com `@grpc/proto-loader` — não há passo de geração de código.

## RPCs do serviço `UnoNode`

| RPC | Direção | Para quê |
|---|---|---|
| `ForwardAction(ActionRequest) → Ack` | réplica → líder | encaminhar a jogada de um navegador |
| `ReplicateState(GameState) → Ack` | líder → réplicas | commit de um novo estado (quórum) |
| `Election(ElectionMsg) → Ack` | candidato → ids maiores | eleição Bully |
| `Coordinator(CoordinatorMsg) → Ack` | vencedor → todos | anúncio do novo líder e da época |
| `Heartbeat(HeartbeatMsg) → Ack` | todos → todos | detecção de falhas |
| `FetchState(StateQuery) → GameState` | novo líder → todos | **(Entrega 2)** recuperação: buscar a cópia mais nova |

## Campos adicionados na Entrega 2

| Mensagem | Campo | Para quê |
|---|---|---|
| `ActionRequest` | `action_id`, `origin_node` | id único da jogada (idempotência no retry) |
| `GameState` | `term`, `version` | posição do estado: (época do líder, nº do commit) |
| `ElectionMsg`, `CoordinatorMsg`, `HeartbeatMsg` | `term` | época conhecida (barra líder antigo) |
| `HeartbeatMsg` | `version` | líder percebe réplica atrasada |
| `Ack` | `lamport`, `term` | Lamport também na resposta; quem respondeu diz sua época |
