# AGENTS.md — Instruções para o Kiro CLI

Este é o projeto **Uno Distribuído** (Computação Distribuída — PUC Minas).
Trabalho em grupo de 4 pessoas, cada uma responsável por uma frente.

## ⚠️ PRIMEIRA AÇÃO OBRIGATÓRIA EM TODA SESSÃO

**Antes de fazer qualquer trabalho, pergunte:**

> **"Quem é você? (Rian / Gustavo / Tusca / Grilo)"**

**Não comece a trabalhar antes de receber a resposta.** Depois de identificar a pessoa,
assuma a frente dela (tabela abaixo), leia os documentos indicados e foque **apenas**
nos arquivos daquela frente.

## Integrantes → frentes

| Pessoa | Frente | Branch | Trabalha em |
|---|---|---|---|
| **Rian** | A — Motor do jogo | `feat/game-engine` | `packages/game-engine/` |
| **Gustavo** | B — Transporte & Front | `feat/transport-front` | `packages/node-server/src/grpc/`, `.../ws/`, `packages/web-client/` |
| **Tusca** | C — Coordenação | `feat/coordination` | `packages/node-server/src/coordination/` |
| **Grilo** | D — Resiliência & Infra | `feat/resilience-infra` | `packages/node-server/src/resilience/`, `Dockerfile`, `docker-compose.yml` |

## Regras de trabalho

1. **Respeite a frente da pessoa.** Se Rian pedir algo da frente do Gustavo, avise que
   aquilo pertence a outro integrante e confirme antes de mexer (evita conflito de branch).
2. **Contrato compartilhado:** `packages/proto/uno.proto` e `message GameState` só mudam
   com acordo do grupo (donos: Gustavo + Tusca).
3. **Sempre trabalhe na branch da frente**, nunca commit direto na `main`.
4. **Requisitos da matéria são implementados à mão** (Lamport, eleição, exclusão mútua,
   heartbeat, replicação) — bibliotecas só para transporte (gRPC/WebSocket).
5. **Rode os testes** antes de concluir: `docker run --rm -v "$PWD":/app -w /app node:20-alpine node --test packages/game-engine/test`.
6. **Conventional Commits obrigatório:** `<tipo>(<escopo>): <descrição imperativo>` —
   tipos `feat|fix|docs|test|refactor|chore|build|perf|style|ci`; escopos por frente
   `engine|transport|front|coordination|resilience|infra|proto|docs`. Ver `CONTRIBUTING.md`.

## Contexto completo

- Detalhe do onboarding por pessoa: `docs/07-onboarding-kiro.md`
- Visão geral, arquitetura e requisitos: `docs/00` a `docs/06`
- Fluxo de branches: `CONTRIBUTING.md`
