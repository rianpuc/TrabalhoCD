# Uno Distribuído — Trabalho Prático de Computação Distribuída

Sistema distribuído que implementa um jogo de **Uno multiplayer online** por turnos,
usado como "palco" para demonstrar conceitos de computação distribuída:
RPC (gRPC), relógios lógicos, eleição de líder, exclusão mútua distribuída,
tratamento de falhas e replicação.

> **PUC Minas — Computação Distribuída — 2026.2 — Prof. Luigi D. C. Soares**

---

## Para membros do grupo (comece por aqui)

Esta documentação existe para que **todos os 4 integrantes** entrem no contexto
rapidamente e possam usar o **Kiro CLI** com a mesma base de entendimento.

> **Começando a trabalhar com o Kiro?** O Kiro vai perguntar **"Quem é você?
> (Rian / Gustavo / Tusca / Grilo)"** e te direcionar para a sua frente.
> Detalhes em [`docs/07-onboarding-kiro.md`](docs/07-onboarding-kiro.md).

## Início rápido (modus operandi)

```bash
git clone <repo> && cd cd
kiro-cli chat --agent uno    # carrega todo o contexto do projeto
/onboarding                  # (dentro do Kiro) diz "Quem é você?" e assume sua frente
# … Kiro cria a branch da sua frente e vocês trabalham nela …
```

Leia nesta ordem:

1. [`docs/00-visao-geral.md`](docs/00-visao-geral.md) — o que estamos construindo e por quê.
2. [`docs/01-decisoes.md`](docs/01-decisoes.md) — decisões tomadas na etapa de discovery (ADR).
3. [`docs/02-arquitetura.md`](docs/02-arquitetura.md) — quem fala com quem e quais mensagens trafegam.
4. [`docs/03-requisitos-distribuidos.md`](docs/03-requisitos-distribuidos.md) — como cada requisito da matéria aparece no jogo.
5. [`docs/04-regras-do-uno.md`](docs/04-regras-do-uno.md) — escopo das regras do Uno que vamos implementar.
6. [`docs/05-plano-de-trabalho.md`](docs/05-plano-de-trabalho.md) — divisão de tarefas entre as 4 pessoas e cronograma de 2 dias.
7. [`docs/06-glossario.md`](docs/06-glossario.md) — termos de sistemas distribuídos usados no projeto.
8. [`docs/07-onboarding-kiro.md`](docs/07-onboarding-kiro.md) — "Quem é você?": cada integrante e sua frente.

## Status

- [x] Discovery / alinhamento de tema
- [ ] Entrega 1 — jogo via gRPC + 2 requisitos distribuídos + relatório (4 págs, template SBC)
- [ ] Entrega 2 — tratamento de falhas + replicação/2PC + relatório (6 págs) + apresentação

## Stack

| Camada | Tecnologia | Motivo |
|---|---|---|
| Backend (nós) | Node.js | Mesma linguagem do front; bom suporte a gRPC |
| Comunicação entre nós | **gRPC** (`@grpc/grpc-js`) | Requisito da matéria (RPC) |
| Comunicação browser ↔ backend | **WebSocket** | Evita proxy Envoy do gRPC-Web; simples pra demo |
| Frontend | Node.js (web) | Visualização do jogo |
| Orquestração | **Docker + Docker Compose** | Simular N nós na mesma máquina |
