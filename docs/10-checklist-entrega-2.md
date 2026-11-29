# 10 — Checklist da Entrega 2

Mapa da rubrica da Entrega 2 para o que existe no repositório.

## Requisitos gerais

| Exigência | Atendimento | Evidência |
|---|---|---|
| ≥ 2 nós executáveis (rede local ou processos/containers) | ✅ | 3 nós: `docker-compose.yml`, `npm run demo` (processos) ou um nó por máquina (`PEERS=id@ip:porta`, README opção C) |
| Algoritmos distribuídos implementados à mão | ✅ | `coordination/`, `resilience/`; bibliotecas só em gRPC/WebSocket |
| Mantém os requisitos da Entrega 1 | ✅ | gRPC, Lamport, Bully e exclusão mútua continuam no caminho do jogo; 64 testes antigos seguem passando (alguns adaptados à época/quórum) |

## Tratamento de falhas (obrigatório)

| Item | Status | Onde |
|---|---|---|
| Detecção por heartbeat com timeouts configuráveis | ✅ | `resilience/failure-detector.js` (VIVO → SUSPEITO → MORTO; `HEARTBEAT_*`) |
| Detecção de exceções de rede/RPC | ✅ | prazo em toda RPC (`grpc/server.js`, `DEFAULT_DEADLINES`); erros `UNAVAILABLE`/`DEADLINE_EXCEEDED` |
| Retry com backoff exponencial | ✅ | `resilience/retry.js` (`retryWithBackoff`), usado em `index.js` (`routeAction`) e no front |
| Reatribuição / continuidade após queda | ✅ | jogada em voo é repetida até o novo líder; `actionId` evita duplicar |
| Nova eleição quando o coordenador falha | ✅ | `onLeaderDown` → Bully com época (`coordination/election.js`) |
| Logs claros do momento da falha e da recuperação | ✅ | `resilience/logger.js`: `[SUSPEITA]`, `[FALHA]`, `[ELEIÇÃO]`, `[RECUPERAÇÃO]`, `[RETRY]`, `[QUÓRUM]` com hora em ms |
| Sem perder consistência | ✅ | quórum + época + recuperação; medido em `lost-write`, `leader-kill` e `leader-freeze` |

## Expansão (pelo menos 1)

| Opção | Status | Onde |
|---|---|---|
| 1. Controle de réplicas | ✅ **escolhida** | `resilience/replication.js`: commit por quórum, (época, versão), `FetchState`, ressincronização; modos `async`/`quorum`/`all` |
| 2. 2PC | — | não implementado (motivo em `01-decisoes.md`, D13) |
| 3. Análise de desempenho | ✅ complemento | `experiments/run-benchmark.js`: 1 nó × 3 nós, vazão, latência, atraso de rede |

## Testes e experimentos

| Item | Status | Onde |
|---|---|---|
| Testes automatizados | ✅ | `npm test` — 98 testes, incluindo integração com processos reais e `kill -9` |
| Simulação de falhas reais | ✅ | `experiments/run-failover.js`: `kill -9` no líder e na réplica, nó travado (proxy), volta do nó, perda de escrita |
| Atraso de pacotes / desconexão | ✅ | `experiments/lib/chaos-proxy.js` (`setDelay`, `freeze`, `cut`) |
| Métricas para o relatório | ✅ | `experiments/results/*.json` e `*.md` |

## Documentação

| Item | Status | Onde |
|---|---|---|
| README com dependências, portas, múltiplos nós, testes de falha | ✅ | `README.md` |
| Relatório SBC até 6 páginas | ✅ texto | `sbc_template/main.tex` — **compilar e conferir as páginas** (ver abaixo) |
| Roteiro de apresentação + perguntas | ✅ | `docs/11-apresentacao.md` |

## Pendências manuais antes do envio

- [ ] Compilar `sbc_template/main.tex` (Overleaf ou LaTeX local) e conferir **≤ 6 páginas**.
- [ ] Conferir os e-mails dos autores no `main.tex` (o do Lucas Marinho ainda parece provisório).
- [ ] Cada integrante revisar e reescrever com as próprias palavras a parte do relatório sobre
      o seu módulo (o enunciado desconsidera texto praticamente gerado por IA).
- [ ] Ensaiar a demo (`docs/11-apresentacao.md`) na máquina que será usada na apresentação.
- [ ] Merge de `feat/entrega-2` na `main` e envio no Canvas.
