# 05 — Plano de Trabalho (4 pessoas, 2 dias)

Estratégia: separar **"o jogo"** da **"parte distribuída"** para trabalhar em paralelo.
Lembrete do enunciado: **cada aluno precisa saber responder sobre a sua parte** na apresentação.

## Papéis (atribuídos ao grupo)

| Pessoa | Frente | Entregáveis principais |
|---|---|---|
| **Rian — A — Motor do jogo** | Regras do Uno (puro, sem rede) | Baralho, validação de jogadas, efeitos de carta, condição de vitória. `GameState` serializável. |
| **Gustavo — B — Transporte & Front** | gRPC entre nós + WebSocket + UI | `.proto`, servidor gRPC, servidor WebSocket, página web que renderiza o estado. |
| **Tusca — C — Coordenação** | Lamport + Eleição (Bully) + Exclusão mútua | Relógio lógico, algoritmo de eleição, serialização de jogadas no líder. |
| **Grilo — D — Resiliência & Infra** | Heartbeat, replicação, Docker, relatório | Detecção de falha, `ReplicateState`, `docker-compose`, montagem do relatório SBC. |

> As frentes se encaixam: Rian entrega o `GameState` que Gustavo transporta, Tusca ordena/coordena e Grilo replica.
> Onboarding do Kiro por pessoa: ver [`07-onboarding-kiro.md`](07-onboarding-kiro.md).

## Contrato de integração (definir no dia 1, cedo)

Para as 4 frentes andarem em paralelo sem travar uma na outra, fixar **primeiro**:

1. O formato do **`GameState`** (P1 + P4).
2. O arquivo **`.proto`** dos nós (P2 + P3).
3. As mensagens **WebSocket** browser↔nó (P2 + P1).

Com esses três contratos congelados, cada um trabalha isolado e integra depois.

## Cronograma de 2 dias

### Dia 1 — Jogo rodando + base distribuída
- **Manhã:** congelar os 3 contratos acima. Esqueleto do repo + `docker-compose` mínimo (P4).
- **Tarde:**
  - P1: motor do Uno jogável em memória (testes unitários das regras).
  - P2: servidor gRPC trocando mensagem entre 2 nós + WebSocket ligando 1 browser.
  - P3: relógio de Lamport integrado às mensagens.
  - P4: heartbeat básico entre nós.
- **Meta do dia:** um jogo de Uno jogável por 2 browsers através de 1 nó líder.

### Dia 2 — Requisitos distribuídos + relatório
- **Manhã:**
  - P3: eleição de líder (Bully) funcionando com N nós.
  - P4: replicação do estado do líder para réplicas.
  - P2: front mostrando 3–4 jogadores de verdade.
- **Tarde:**
  - Teste de falha: derrubar líder, ver re-eleição + partida continuar (ensaio da demo).
  - Todos: escrever as respectivas seções do **relatório SBC (4 págs)**.
  - Revisão final + gravação/ensaio da demonstração.

## Definição de "pronto" para a Entrega 1

- [ ] Partida de Uno jogável entre ≥2 jogadores via browser.
- [ ] Comunicação entre nós via **gRPC** (comprovável nos logs).
- [ ] **≥2 requisitos distribuídos** implementados à mão (alvo: Lamport + Eleição; esticar p/ exclusão mútua).
- [ ] Sobe com `docker-compose up` com ≥2 nós.
- [ ] Relatório PDF ≤4 págs no template SBC.

## Riscos e mitigação

| Risco | Mitigação |
|---|---|
| gRPC-Web/Envoy consumir tempo | Decisão D4: WebSocket no browser, gRPC só entre nós. |
| Regras do Uno crescerem demais | Escopo travado em `04-regras-do-uno.md`; variações são "esticar". |
| Integração travar no fim | Congelar os 3 contratos no Dia 1 de manhã. |
| Eleição/replicação não ficarem prontas | Entrega 1 só exige 2 requisitos; eleição + Lamport já bastam. Replicação é da Entrega 2. |
