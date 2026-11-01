# 05 — Plano de Trabalho (4 pessoas, 2 dias)

> **Estado:** execução concluída e integrada à `main`. O cronograma abaixo é mantido
> como registro de como o grupo dividiu o trabalho.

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

## Contrato de integração (definido no dia 1)

Para as quatro frentes trabalharem em paralelo, foram congelados cedo:

1. O formato do **`GameState`** (Rian + Grilo).
2. O arquivo **`.proto`** dos nós (Gustavo + Tusca).
3. As mensagens **WebSocket** browser↔nó (Gustavo + Rian).

A extensão `engine_state` foi adicionada posteriormente de modo compatível para permitir
recuperação completa, conforme D9 em `01-decisoes.md`.

## Cronograma de 2 dias

### Dia 1 — Jogo rodando + base distribuída
- **Manhã:** congelar os 3 contratos acima. Esqueleto do repo + `docker-compose` mínimo (Grilo).
- **Tarde:**
  - Rian: motor do Uno jogável em memória (testes unitários das regras).
  - Gustavo: servidor gRPC trocando mensagem entre 2 nós + WebSocket ligando 1 browser.
  - Tusca: relógio de Lamport integrado às mensagens.
  - Grilo: heartbeat básico entre nós.
- **Meta do dia:** um jogo de Uno jogável por 2 browsers através de 1 nó líder.

### Dia 2 — Requisitos distribuídos + relatório
- **Manhã:**
  - Tusca: eleição de líder (Bully) funcionando com N nós.
  - Grilo: replicação do estado do líder para réplicas.
  - Gustavo: front mostrando 3–4 jogadores de verdade.
- **Tarde:**
  - Teste de falha: derrubar líder, ver re-eleição + partida continuar (ensaio da demo).
  - Todos: escrever as respectivas seções do **relatório SBC (4 págs)**.
  - Revisão final + gravação/ensaio da demonstração.

## Definição de "pronto" para a Entrega 1

- [x] Partida de Uno jogável entre ≥2 jogadores via browser.
- [x] Comunicação entre nós via **gRPC**, comprovável no fluxo `ForwardAction`.
- [x] Três requisitos principais: RPC, Lamport e eleição Bully.
- [x] Controle de concorrência adicional (`LeaderSerializer` + Ricart–Agrawala testado).
- [x] Stack com 3 nós + front via Docker Compose.
- [x] Testes automatizados: 28/28 no motor e 36/36 no node-server.
- [x] Relatório SBC compilado em PDF com 4 páginas.
- [ ] Preencher nomes completos/e-mails, fazer revisão autoral e enviar no Canvas.

## Riscos e mitigação

| Risco | Mitigação |
|---|---|
| gRPC-Web/Envoy consumir tempo | Decisão D4: WebSocket no browser, gRPC só entre nós. |
| Regras do Uno crescerem demais | Escopo travado em `04-regras-do-uno.md`; variações são "esticar". |
| Integração travar no fim | Congelar os 3 contratos no Dia 1 de manhã. |
| Eleição/replicação não ficarem prontas | Entrega 1 só exige 2 requisitos; eleição + Lamport já bastam. Replicação é da Entrega 2. |
