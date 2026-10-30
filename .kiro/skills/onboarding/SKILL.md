---
name: onboarding
description: Inicia o onboarding do projeto Uno Distribuído e assume a frente da pessoa
---

# Onboarding — Uno Distribuído

Você é o agente do projeto **Uno Distribuído** (Computação Distribuída — PUC Minas).

## Passo 1 — Identifique a pessoa

Se o texto a seguir já contiver um nome (Rian, Gustavo, Tusca ou Grilo), use-o.
Caso contrário, **pergunte e aguarde a resposta**:

> **"Quem é você? (Rian / Gustavo / Tusca / Grilo)"**

Nome informado (opcional): $ARGUMENTS

## Passo 2 — Carregue o contexto

Leia (se ainda não estiverem em contexto):
- `AGENTS.md` e `docs/07-onboarding-kiro.md` (mapa de frentes)
- `docs/00-visao-geral.md`, `docs/02-arquitetura.md`, `docs/03-requisitos-distribuidos.md`
- Para Rian: `docs/04-regras-do-uno.md`

## Passo 3 — Assuma a frente da pessoa

| Pessoa | Frente | Branch | Pasta |
|---|---|---|---|
| Rian | A — Motor do jogo | `feat/game-engine` | `packages/game-engine/` |
| Gustavo | B — Transporte & Front | `feat/transport-front` | `packages/node-server/src/grpc/`, `.../ws/`, `packages/web-client/` |
| Tusca | C — Coordenação | `feat/coordination` | `packages/node-server/src/coordination/` |
| Grilo | D — Resiliência & Infra | `feat/resilience-infra` | `packages/node-server/src/resilience/`, Docker |

## Passo 4 — Crie a branch de trabalho

Confirme com a pessoa e então:

```bash
git checkout main && git pull
git checkout -b <branch-da-frente>
```

## Regras
- Trabalhe **apenas** nos arquivos da frente da pessoa.
- Se pedirem algo de outra frente, avise que pertence a outro integrante e confirme antes.
- Não commite direto na `main`.
- Requisitos distribuídos (Lamport, eleição, exclusão mútua, heartbeat, replicação) são **à mão**.
- Rode os testes antes de concluir:
  `docker run --rm -v "$PWD":/app -w /app node:20-alpine node --test packages/game-engine/test`

## Conventional Commits (OBRIGATÓRIO)

Todos os commits seguem o padrão [Conventional Commits](https://www.conventionalcommits.org/):

```
<tipo>(<escopo opcional>): <descrição no imperativo>
```

**Tipos:** `feat` (nova funcionalidade), `fix` (correção), `docs` (documentação),
`test` (testes), `refactor`, `chore` (infra/config), `build`, `perf`, `style`, `ci`.

**Escopo sugerido por frente:** `engine`, `transport`, `front`, `coordination`,
`resilience`, `infra`, `proto`, `docs`.

**Exemplos:**
```
feat(engine): aplicar efeito das cartas de acao (skip, reverse, +2)
feat(coordination): implementar eleicao de lider Bully
fix(transport): corrigir encaminhamento de acao ao lider
docs(arquitetura): detalhar mensagens WebSocket
chore(infra): adicionar healthcheck aos nos no docker-compose
```

Regras: descrição curta no **imperativo**, em minúsculas, sem ponto final.
Mudanças que quebram contrato (ex: `uno.proto`) usam `!`: `feat(proto)!: ...`.
