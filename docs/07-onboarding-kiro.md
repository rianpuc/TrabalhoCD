# 07 — Onboarding do Kiro: "Quem é você?"

> **Estado atual:** as quatro frentes já foram integradas à `main`. O fluxo abaixo
> continua válido para manutenção: cada integrante cria uma branch nova e evita editar
> arquivos de outra frente sem combinar com o responsável.

## Modus operandi (como cada integrante começa)

1. **Clonar** o repositório.
2. **Abrir o Kiro CLI** dentro da pasta, usando o agente do projeto:
   ```bash
   kiro-cli chat --agent uno
   ```
   > O agente `uno` (em `.kiro/agents/uno.json`) já carrega toda a documentação como
   > contexto e, ao iniciar, lembra o Kiro de perguntar "Quem é você?".
   > Se abrir com o agente padrão, o `AGENTS.md` da raiz também instrui esse comportamento.
3. **Iniciar o onboarding** com o comando:
   ```
   /onboarding
   ```
   (ou já informando o nome: `/onboarding Rian`). O Kiro identifica a pessoa, carrega o
   contexto da frente dela e confirma as tarefas.
4. **Criar a branch** da frente e trabalhar nela (o Kiro conduz):
   ```bash
   git checkout main && git pull
   git checkout -b <branch-da-frente>
   ```

---

> **Instrução para o Kiro CLI:** Ao iniciar uma sessão de trabalho neste repositório,
> **pergunte primeiro: "Quem é você? (Rian / Gustavo / Tusca / Grilo)"**.
> **Não comece a trabalhar antes de ter a resposta.** Com base no nome, assuma a
> frente correspondente abaixo, leia os documentos indicados e foque apenas nos
> arquivos daquela frente. Se a pessoa pedir algo de outra frente, avise que aquilo
> pertence a outro integrante e confirme antes de mexer (para evitar conflito de branches).

## Mapa de integrantes → frentes

| Pessoa | Frente | Branch sugerida | Mexe em | Leitura obrigatória |
|---|---|---|---|---|
| **Rian** | **A — Motor do jogo** | `feat/game-engine` | `packages/game-engine/` | `04-regras-do-uno.md` |
| **Gustavo** | **B — Transporte & Front** | `feat/transport-front` | `packages/node-server/src/grpc/`, `.../ws/`, `packages/web-client/` | `02-arquitetura.md` |
| **Tusca** | **C — Coordenação** | `feat/coordination` | `packages/node-server/src/coordination/` | `03-requisitos-distribuidos.md` (itens 2, 3, 4) |
| **Grilo** | **D — Resiliência & Infra** | `feat/resilience-infra` | `packages/node-server/src/resilience/`, `Dockerfile`, `docker-compose.yml` | `03-requisitos-distribuidos.md` (itens 5, 6) |

> O contrato `packages/proto/uno.proto` é **compartilhado** (Gustavo + Tusca). Alterações ali
> precisam ser combinadas no grupo antes de commitar.

---

## Roteiro por pessoa

### 👤 Rian — Frente A (Motor do jogo)
- **Objetivo:** Uno jogável em memória, puro (sem rede).
- **Arquivos:** `packages/game-engine/src/{index,deck,rules}.js` e `test/`.
- **Tarefas:**
  1. Implementar a classe `Match`: `startMatch`, `applyAction`, `toGameState`.
  2. Efeitos das cartas de ação (skip, reverse, +2, coringa, +4).
  3. Condição de vitória e lógica do "Uno!".
  4. Ampliar os testes em `test/engine.test.js`.
- **Contrato a respeitar:** `message GameState` em `packages/proto/uno.proto`.
- **Rodar testes:** `docker run --rm -v "$PWD":/app -w /app node:20-alpine node --test packages/game-engine/test`

### 👤 Gustavo — Frente B (Transporte & Front)
- **Objetivo:** nós conversando via gRPC e browser via WebSocket.
- **Arquivos:** `packages/node-server/src/grpc/server.js`, `.../ws/server.js`, `packages/web-client/`.
- **Tarefas:**
  1. Carregar o `.proto` e implementar o serviço `UnoNode` (handlers gRPC).
  2. Servidor WebSocket: receber ações do browser, empurrar `StateUpdate`.
  3. Encaminhar ações ao líder quando o nó não for líder (`ForwardAction`).
  4. Front renderizando o estado e enviando jogadas.

### 👤 Tusca — Frente C (Coordenação)
- **Objetivo:** ordenação de eventos + eleição de líder (requisitos da matéria, à mão).
- **Arquivos:** `packages/node-server/src/coordination/{lamport,election}.js`.
- **Tarefas:**
  1. Integrar `LamportClock` a todas as mensagens enviadas/recebidas.
  2. Implementar o algoritmo do Valentão (Bully) em `election.js`.
  3. (Esticar) Exclusão mútua distribuída (serialização no líder → Ricart–Agrawala).

### 👤 Grilo — Frente D (Resiliência & Infra)
- **Objetivo:** detectar queda, re-eleger, replicar estado, orquestrar containers.
- **Arquivos:** `packages/node-server/src/resilience/replication.js`, `Dockerfile`, `docker-compose.yml`.
- **Tarefas:**
  1. `FailureDetector`: heartbeats + timeout → dispara eleição (integra com a Frente C).
  2. `StateReplicator`: líder replica `GameState` às réplicas (`ReplicateState`).
  3. Garantir que `docker compose up` sobe 3 nós + front; ensaio do teste de falha.
  4. Apoiar a montagem do relatório SBC.

---

## Fluxo padrão depois de identificado

```bash
git checkout main && git pull
git checkout -b <branch-da-sua-frente>   # ver tabela acima
# … Kiro trabalha só nos arquivos da frente …
git push -u origin <branch-da-sua-frente>
# abrir Pull Request para a main
```
