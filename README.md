# Uno Distribuído

Trabalho de Computação Distribuída: Uno multijogador on-line por turnos.

> PUC Minas — Computação Distribuída — 2026.2 — Prof. Luigi D. C. Soares.

Vários servidores (nós) mantêm juntos o estado de uma partida. Um deles é o **líder** e é o
único que altera a partida; os outros são **réplicas**, que guardam uma cópia e assumem se o
líder cair. O navegador só desenha a tela e envia as jogadas.

```
 Navegador A        Navegador B        Navegador C
      | WebSocket        | WebSocket        | WebSocket
 +----v-----+  gRPC  +---v------+  gRPC  +---v------+
 |  Nó 1    |<------>|  Nó 2    |<------>|  Nó 3    |
 | réplica  |<---------------------------->|  LÍDER   |
 +----------+                             +----------+
  ForwardAction (réplica -> líder)   ReplicateState (líder -> réplicas, quórum)
  Election / Coordinator (Bully)     Heartbeat (todos <-> todos)   FetchState (recuperação)
```

## O que foi implementado

| Entrega | Requisito | Onde está |
|---|---|---|
| 1 | **RPC com gRPC** entre os nós | `packages/proto/uno.proto`, `node-server/src/grpc/` |
| 1 | **Relógio lógico de Lamport** | `node-server/src/coordination/lamport.js` |
| 1 | **Eleição de líder (Bully)** | `node-server/src/coordination/election.js` |
| 1 | **Exclusão mútua** (fila serial no líder + Ricart–Agrawala) | `node-server/src/coordination/mutex.js` |
| 2 | **Tratamento de falhas**: heartbeat (VIVO/SUSPEITO/MORTO), prazo em toda chamada gRPC, retry com backoff exponencial, ações idempotentes, reeleição, failover do navegador | `node-server/src/resilience/{failure-detector,retry}.js`, `grpc/server.js`, `index.js` |
| 2 | **Expansão: controle de réplicas** — commit por quórum, época (term) + versão, recuperação do novo líder | `node-server/src/resilience/replication.js` |
| 2 | **Experimentos** de falha e de desempenho (1 nó × 3 nós) | `experiments/` |

Os algoritmos distribuídos foram escritos à mão; bibliotecas só no transporte
(`@grpc/grpc-js`, `ws`). Detalhes em [`docs/03-requisitos-distribuidos.md`](docs/03-requisitos-distribuidos.md)
e decisões em [`docs/01-decisoes.md`](docs/01-decisoes.md).

---

## Requisitos

Qualquer uma das opções:

- **Node.js 20 ou mais novo** (testado no 20 e no 22) — roda tudo como processos locais, inclusive no Windows;
- **Docker + Docker Compose** — sobe os 3 nós e o front em containers.

Portas usadas: front **3000**, WebSocket dos nós **8080, 8081, 8082**, gRPC entre nós
**50051** (dentro do Docker) ou **7051–7053** (local; no Windows a faixa 50000–50059 costuma ser reservada pelo sistema).

## Como rodar

### Opção A — local, sem Docker (recomendado para a demo)

```bash
npm ci          # instala as dependências (uma vez)
npm run demo    # sobe 3 nós + front e abre um console de comandos
```

Abra http://localhost:3000. No terminal da demo dá para provocar falhas:

| Comando | O que faz |
|---|---|
| `status` | mostra o líder e a posição (época, versão) da cópia de cada nó |
| `kill 3` | `kill -9` no nó 3 |
| `start 3` | sobe o nó 3 de novo (ele volta como réplica) |
| `freeze 3` / `unfreeze 3` | **trava** o nó 3: as conexões ficam abertas mas nada passa (como `docker pause`) |
| `delay 20` | 20 ms de atraso em cada link entre nós (`delay 0` desliga) |
| `quiet` / `verbose` | esconde/mostra o log de cada jogada |
| `quit` | encerra tudo |

### Opção B — Docker Compose

```bash
docker compose up --build     # ou: npm run up
```

Front em http://localhost:3000; nós em `ws://localhost:8080`, `:8081` e `:8082`. Para
encerrar: `docker compose down`.

### Opção C — cada nó num terminal (ou em máquinas diferentes da rede local)

Cada nó recebe sua identidade e a lista dos outros por variáveis de ambiente. `PEERS` aceita
`id@host:porta`:

```bash
# bash (Linux/macOS/Git Bash) — um comando por terminal
NODE_ID=1 GRPC_PORT=7051 WS_PORT=8080 PEERS="2@127.0.0.1:7052,3@127.0.0.1:7053" node packages/node-server/src/index.js
NODE_ID=2 GRPC_PORT=7052 WS_PORT=8081 PEERS="1@127.0.0.1:7051,3@127.0.0.1:7053" node packages/node-server/src/index.js
NODE_ID=3 GRPC_PORT=7053 WS_PORT=8082 PEERS="1@127.0.0.1:7051,2@127.0.0.1:7052" node packages/node-server/src/index.js
node packages/web-client/server.js     # front na porta 3000
```

```powershell
# PowerShell (Windows) — exemplo do nó 1
$env:NODE_ID=1; $env:GRPC_PORT=7051; $env:WS_PORT=8080; $env:PEERS="2@127.0.0.1:7052,3@127.0.0.1:7053"
node packages/node-server/src/index.js
```

**Em rede local (2 ou mais computadores):** troque `127.0.0.1` pelo IP de cada máquina
(ex.: `PEERS="2@192.168.0.11:7051,3@192.168.0.12:7051"`), libere no firewall as portas gRPC
e WebSocket de cada nó e a 3000 do front. Abra o front pelo IP da máquina que o serve; para
apontar para nós em outras máquinas, passe a lista na URL:
`http://192.168.0.10:3000/?nodes=ws://192.168.0.10:8080,ws://192.168.0.11:8080,ws://192.168.0.12:8080`.

### Configuração (variáveis de ambiente do nó)

| Variável | Padrão | Significado |
|---|---|---|
| `NODE_ID` | 1 | id numérico (o maior id vivo vence o Bully) |
| `GRPC_PORT` / `WS_PORT` | 50051 / 8080 | portas do nó |
| `PEERS` | — | outros nós: `nodeN:porta` ou `id@host:porta`, separados por vírgula |
| `HEARTBEAT_INTERVAL_MS` | 1000 | intervalo entre heartbeats |
| `HEARTBEAT_TIMEOUT_MS` | 3000 | silêncio até declarar o nó MORTO (metade disso: SUSPEITO) |
| `ELECTION_TIMEOUT_MS` / `COORDINATOR_TIMEOUT_MS` | 1500 / 3000 | prazos do Bully |
| `REPLICATION_MODE` | `quorum` | `quorum` (maioria confirma), `async` (ninguém confirma; Entrega 1) ou `all` (todos) |
| `REPLICATION_TIMEOUT_MS` | 1000 | prazo de cada `ReplicateState`/`FetchState` |
| `RETRY_MAX` / `RETRY_BASE_MS` / `RETRY_MAX_DELAY_MS` | 8 / 250 / 2000 | retry com backoff exponencial |
| `DEDUP_WINDOW` | 256 | quantos ids de ação o líder lembra (idempotência) |
| `EVENTS` | — | `1` imprime eventos JSON (`@@EVENT`) usados pelos experimentos |
| `LOG_QUIET` | — | etiquetas de log silenciadas, ex.: `JOGO` |

## Como jogar

Abra **duas abas** em http://localhost:3000: na primeira, nome `alice` e nó `ws://localhost:8080`;
na segunda, `bob` e `ws://localhost:8081`. A partida começa sozinha quando o segundo jogador
entra. Cada aba vê apenas a própria mão; clique numa carta jogável para jogá-la. Os dois
jogadores estão em servidores diferentes e veem a mesma mesa.

---

## Tolerância a falhas (Entrega 2)

| Falha | Detecção | Recuperação |
|---|---|---|
| Líder cai (`kill -9`) | heartbeat a cada 1 s; 3 s sem contato → MORTO | eleição Bully com época nova; o novo líder busca a cópia mais nova na maioria (`FetchState`) e continua a partida |
| Nó **trava** (conexão aberta, sem resposta) | **prazo (deadline)** em toda chamada gRPC | igual à queda; quando destrava, vê a época maior e se rebaixa a réplica |
| Jogada enviada durante a troca de líder | erro gRPC ou resposta `NOT_LEADER`/`NO_LEADER`/`NO_QUORUM` | a réplica **repete com backoff exponencial** (250 ms → 2 s, até 8×), com o mesmo `actionId`: nunca é aplicada duas vezes |
| Navegador estava no nó que caiu | WebSocket fecha | o front tenta os outros nós com backoff e refaz `JoinMatch` |
| Nó volta | heartbeat volta a responder | entra como réplica e é ressincronizado |

### Reproduzir

Com `npm run demo` e uma partida em andamento: `kill 3` (o nó 3 é o líder no começo). Com Docker:

```bash
docker compose kill -s SIGKILL node3   # queda abrupta do líder
docker compose pause node3             # líder TRAVADO (pause/unpause)
docker compose unpause node3
docker compose start node3             # o antigo líder volta como réplica
```

O que aparece nos logs (cada linha: hora, nó, Lamport `L`, época `T` e uma etiqueta):

```
16:31:30.166 [nó 1 L=141 T=1] [SUSPEITA] nó 3 sem responder há 1921ms (suspeito; ainda não declarado morto)
16:31:30.647 [nó 1 L=146 T=1] [RETRY] PLAY_CARD de alice [1.mwuwwbsb.6] falhou (gRPC UNAVAILABLE); tentativa 5/8 em 1365ms
16:31:32.188 [nó 1 L=164 T=1] [FALHA] o LÍDER (nó 3) caiu: 3943ms sem heartbeat -> iniciando eleição Bully
16:31:32.189 [nó 2 L=166 T=2] [ELEIÇÃO] venci a eleição: sou o líder da época 2
16:31:32.192 [nó 2 L=171 T=2] [RECUPERAÇÃO] minha cópia (T=1, v=10) já era a mais nova (2/3 responderam)
16:31:32.194 [nó 2 L=176 T=2] [RECUPERAÇÃO] partida retomada em (T=2, v=11) após 4ms; aceitando jogadas
```

A jogada de alice que estava "no ar" quando o líder caiu não se perde: ela é repetida até o
novo líder assumir e aplicada uma única vez.

## Controle de réplicas (expansão da Entrega 2)

- **Commit por quórum:** o líder só confirma uma jogada depois que a **maioria** do cluster
  (ele + 1 réplica, com 3 nós) guardou o novo estado. Sem maioria, desfaz e responde
  `NO_QUORUM`. Toda jogada confirmada sobrevive à queda de 1 dos 3 nós.
- **Época + versão:** todo estado replicado leva a posição `(época do líder, nº do commit)`.
  Réplicas nunca voltam para uma posição menor e recusam mensagens de época antiga, o que
  barra um líder antigo que volte.
- **Recuperação:** o Bully elege o maior id, não o mais atualizado; por isso o novo líder
  pergunta à maioria (`FetchState`) e adota a cópia mais nova antes de aceitar jogadas.
- `REPLICATION_MODE=async` reproduz o comportamento da Entrega 1, para comparação.

## Testes

```bash
npm test            # todas as suítes (motor + servidor + integração com processos reais)
npm run test:engine
npm run test:server
```

Sem Node instalado, via Docker:

```bash
docker run --rm -v "$PWD":/app -w /app node:20-alpine sh -c "npm ci && npm test"
```

São 98 testes: regras do Uno, Lamport, Bully (com época e a corrida corrigida), exclusão
mútua, detector de falhas, retry/backoff, quórum, recuperação, idempotência, transporte
gRPC/WebSocket (com prazo) e um teste de integração que sobe 3 processos, mata o líder com
`kill -9` e confere que nenhuma jogada confirmada se perdeu.

## Experimentos (dados do relatório)

```bash
npm run exp:failover                    # 10 execuções de cada cenário de falha (~12 min)
npm run exp:failover -- --runs 3 --scenarios leader-kill,lost-write
npm run exp:bench                       # desempenho: 1 nó × 3 nós (~5 min)
npm run exp:bench -- --runs 1 --duration 3000 --delays 0,5
```

Rodam como processos locais. Um proxy TCP próprio (`experiments/lib/chaos-proxy.js`) fica em
cada link entre nós para injetar atraso, travamento e corte. Os resultados vão para
`experiments/results/` (`.json` com todas as medições e `.md` com as tabelas).

### Resultados obtidos

Máquina: Intel Core i5-12400F (12 threads), Windows 11, Node.js 22; heartbeat 1 s, timeout
3 s; 10 execuções por cenário de falha. Arquivos completos:
`experiments/results/failover-2026-11-24T17-12-37.md` e `benchmark-2026-11-24T16-59-31.md`.

| Cenário de falha | Detecção | Novo líder pronto | Resultado |
|---|---|---|---|
| `kill -9` no líder | 3,96 s ± 0,02 | 3,97 s ± 0,02 | 0 de 84 jogadas confirmadas perdidas; 0 falhas (62 retries absorveram a queda) |
| líder **travado** (quorum) | 3,46 s ± 0,02 | 4,48 s ± 0,02 | sem os prazos, nunca seria detectado; ao destravar, o antigo líder se rebaixa em 8 ms |
| `kill -9` na réplica do jogador | 2,96 s | — (sem eleição) | o navegador reconecta em outro nó em 115 ms |
| antigo líder volta | — | — | entra como réplica em 1,2 s; reassumiu a liderança 0/10 vezes |
| perda de escrita: líder confirma e morre | — | — | `async`: confirmada e **perdida 10/10**; `quorum`: nunca confirmada sem maioria, **0 perdas** |
| líder isolado com cliente jogando nele | — | — | `async`: **367** jogadas confirmadas e perdidas; `quorum`: **0** confirmadas |

Em todos os cenários as cópias dos nós vivos terminaram idênticas (mesma época e versão).

| Desempenho (8 clientes, laço fechado) | Vazão (commits/s) | p50 (ms) | p95 (ms) |
|---|---|---|---|
| 1 nó, sem replicação | 11.498 | 0,66 | 0,92 |
| 3 nós `async` | 1.636 | 3,88 | 10,64 |
| 3 nós `quorum` | 1.049 | 7,35 | 10,47 |
| 3 nós `all` | 881 | 8,67 | 11,98 |
| 3 nós `quorum`, +5 ms por sentido em cada link | 87 | 91,72 | 93,79 |

Num primário-backup não há speedup (só o líder escreve): a distribuição compra
disponibilidade, e o benchmark mede o custo, que é cerca de uma ida e volta até uma réplica por
jogada.

## Como está organizado

| Pasta | O que tem dentro |
|---|---|
| `packages/game-engine/` | As regras do Uno, puras, sem saber que existe rede. |
| `packages/node-server/` | O nó: `grpc/` e `ws/` (transporte), `coordination/` (Lamport, Bully, exclusão mútua), `resilience/` (detector de falhas, retry, replicação, logs) e `index.js` (orquestrador). |
| `packages/web-client/` | O front — uma página que exibe o estado e envia jogadas. |
| `packages/proto/` | O contrato gRPC (`uno.proto`). |
| `experiments/` | Cluster local, proxy de caos, bots, demo e os scripts de experimentos. |
| `sbc_template/` | Relatório no template da SBC (`main.tex`). |
| `docs/` | Documentação interna: decisões, arquitetura, requisitos, roteiro de apresentação. |

## Relatório

O artigo está em `sbc_template/main.tex` (template SBC). Para gerar o PDF: envie a pasta
`sbc_template/` ao Overleaf, ou compile localmente com uma distribuição LaTeX
(`pdflatex main && bibtex main && pdflatex main && pdflatex main`) ou com Docker:

```bash
docker run --rm -v "$PWD/sbc_template":/work -w /work dxjoke/tectonic-docker:latest tectonic main.tex
```

## A stack e o porquê de cada escolha

| Camada | O que usamos | Por quê |
|---|---|---|
| Backend (nós) | Node.js | Mesma linguagem do front; `@grpc/grpc-js` é maduro. |
| Entre os nós | gRPC | É o requisito de RPC da matéria; contrato tipado e prazos por chamada. |
| Navegador ↔ nó | WebSocket | O navegador não fala gRPC sem proxy; WebSocket evita mais uma peça. |
| Front | Node.js (HTTP estático) | Só serve a página. |
| Rodar tudo | Docker Compose ou processos locais | Vários nós numa máquina; fácil derrubar ou travar um para testar falhas. |
