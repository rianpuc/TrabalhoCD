# Como contribuir (fluxo de branches)

O esqueleto na `main` já roda. Cada pessoa trabalha na **sua frente** numa branch separada.
As frentes foram desenhadas para **não conflitar** (pastas/arquivos distintos).

## Frentes → pastas (quem mexe onde)

| Frente | Pessoa | Mexe principalmente em |
|---|---|---|
| **A — Motor do jogo** | Rian | `packages/game-engine/` |
| **B — Transporte & Front** | Gustavo | `packages/node-server/src/grpc/`, `.../ws/`, `packages/web-client/` |
| **C — Coordenação** | Lucas Marinho | `packages/node-server/src/coordination/` |
| **D — Resiliência & Infra** | Davi Godoi | `packages/node-server/src/resilience/`, `Dockerfile`, `docker-compose.yml` |

> O `packages/proto/uno.proto` é **compartilhado** (Gustavo + Lucas Marinho): combinar no grupo antes de alterar.

## Fluxo

```bash
git checkout main && git pull
git checkout -b feat/<sua-frente>      # ex: feat/game-engine, feat/coordination
# … trabalha …
npm test                               # roda os testes do motor (via Docker se não tiver Node local)
git add -p && git commit -m "feat: ..."
git push -u origin feat/<sua-frente>
# abrir Pull Request para a main
```

## Rodar localmente

```bash
npm ci                           # dependências (uma vez)
npm run demo                     # 3 nós + front como processos locais, com comandos de falha
npm test                         # todos os testes (motor, servidor, integração)

# tudo (3 nós + front) via Docker
docker compose up --build        # ou: npm run up
# front em http://localhost:3000 ; nós em WS 8080/8081/8082
```

## Contratos congelados (não mudar sozinho)

1. `packages/proto/uno.proto` — mensagens entre nós.
2. `message GameState` (no proto) — o que o motor expõe e o que é replicado.
3. Mensagens WebSocket browser↔nó — ver `docs/02-arquitetura.md`.

## Conventional Commits (obrigatório)

Formato: `<tipo>(<escopo>): <descrição no imperativo>`

Tipos: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `build`, `perf`, `style`, `ci`.
Escopos por frente: `engine`, `transport`, `front`, `coordination`, `resilience`, `infra`, `proto`, `docs`.

```
feat(coordination): implementar relogio de Lamport
fix(engine): validar jogada de coringa +4
docs(readme): adicionar modus operandi
```

Descrição curta, imperativo, minúsculas, sem ponto final. Quebra de contrato usa `!`
(ex.: `feat(proto)!: renomear campo de GameState`).
