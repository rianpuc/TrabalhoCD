# 01 — Decisões (ADR da etapa de discovery)

Registro curto das decisões tomadas e do motivo. Decisões históricas são mantidas;
quando deixam de valer, recebem o estado **superada** e apontam para a decisão substituta.

---

## D1 — Tema: Jogo online (Uno)
**Decisão:** jogo multiplayer online de Uno, por turnos.
**Motivo:** mais divertido e visual; turno torna a sincronização tratável;
estado compartilhado (monte/descarte/vez) justifica os algoritmos distribuídos.
**Alternativas descartadas:** banco de dados distribuído (menos divertido),
segmentação de imagens (parte distribuída fica rasa demais).

## D2 — Modelo de turnos (não tempo real)
**Decisão:** jogo baseado em turnos.
**Motivo:** em tempo real, a sincronização (tick rate, reconciliação) viraria o
trabalho inteiro e estoura o prazo de 2 dias. Turno deixa a correção fácil de demonstrar.

## D3 — Linguagem: Node.js (front e back)
**Decisão:** Node.js no backend e no frontend web.
**Motivo:** front e back na mesma linguagem reduz atrito; `@grpc/grpc-js` é maduro.

## D4 — gRPC entre servidores; WebSocket para o browser
**Decisão:**
- **Servidor ↔ Servidor:** gRPC (aqui vivem eleição, relógios, exclusão mútua, replicação).
- **Browser ↔ Servidor:** WebSocket.
**Motivo:** o browser não fala gRPC nativo (precisa de HTTP/2 cru). gRPC-Web exigiria um
proxy Envoy — mais uma peça no Docker e mais tempo. O requisito de RPC/gRPC da matéria é
plenamente satisfeito na comunicação **entre os nós**, que é onde está a nota distribuída.
**Consequência:** o front é um cliente "burro" que renderiza estado e envia ações; toda a
lógica distribuída fica no backend.

## D5 — Topologia: cliente-servidor com líder autoritativo + réplicas
**Decisão:** N servidores; um é o **líder** (dono da verdade da partida), os outros são **réplicas**.
**Motivo:** modelo mais simples de manter consistente; encaixa eleição de líder (quem é o
autoritativo), replicação (backups), e tratamento de falha (líder cai → novo líder).

## D6 — Orquestração: Docker Compose
**Decisão:** cada nó roda em um container; subimos N nós com docker-compose.
**Motivo:** simula o sistema distribuído numa máquina só; fácil de derrubar um container
para demonstrar tolerância a falhas.

## D7 — Requisitos escolhidos
**Decisão final da Entrega 1:**
- **RPC com gRPC** — toda comunicação entre servidores.
- **Relógio lógico de Lamport** — ordenação causal de ações e estados.
- **Eleição de líder pelo algoritmo Bully** — escolha do nó autoritativo.
- **Controle de concorrência** — `LeaderSerializer` no caminho do jogo e uma
  implementação independente de Ricart–Agrawala como complemento didático.

O enunciado exige pelo menos dois requisitos; RPC, Lamport e Bully são os três
requisitos principais defendidos no relatório da Entrega 1.

**Entrega 2:** tolerância a falhas (D15, D16) e controle de réplicas com quórum, época e
recuperação (D13, D14). Não foi implementado 2PC (motivo em D13).

## D8 — Escopo de regras do Uno
**Decisão:** subconjunto jogável (ver `04-regras-do-uno.md`), sem variações caseiras.
**Motivo:** regra demais consome tempo que deveria ir para a parte distribuída.

## D9 — Integração da resiliência (Frente D)
**Decisão:**
- Eleição **Bully** escolhida (não Anel). O líder não é mais fixo (`LEADER_ID` removido): no boot
  cada nó escuta heartbeats por ~2 intervalos; se descobrir um líder ativo, entra como réplica dele,
  senão dispara a eleição.
- O `GameState` replicado ganhou o campo **`engine_state`** (JSON com mãos, monte e roster). Mudança
  **aditiva** no `uno.proto`, sem quebrar campos existentes. Nunca vai ao browser.
- O Ack do `Heartbeat` carrega em `message` o id do líder conhecido.
- Réplica rejeita `ReplicateState` com Lamport menor que o último aplicado (não regride).
- Canais gRPC com backoff de reconexão curto (≤1s).
- Front tenta os outros nós (8080/8081/8082) quando a conexão cai e refaz `JoinMatch`.

**Motivo:** sem o estado completo, a réplica promovida não conseguia continuar a partida; sem a
descoberta de líder no boot, um nó de id alto que volta após falha venceria a eleição com estado
vazio e apagaria a partida. Os jogadores conectados a réplicas também precisam ver a própria mão.

**Limitação conhecida:** partição de rede pode gerar dois líderes (sem quórum) — fora do escopo.

## D10 — Líder fixo provisório no transporte (superada)
**Estado:** **superada por D9 e D11**. Esta decisão é mantida apenas para registrar a
etapa intermediária da integração.

**Decisão histórica:** antes da integração da eleição, o líder era definido pela variável
`LEADER_ID` (default: `node1`). O transporte expunha os ganchos `isLeader()` e
`leaderTarget()` para permitir o jogo ponta a ponta sem depender da Frente C.

**Situação atual:** `LEADER_ID` foi removido. `BullyElection` mantém o líder dinâmico e o
`FailureDetector` dispara nova eleição quando necessário. A implementação corrente está
documentada em [`08-implementacao.md`](08-implementacao.md).


## D11 — Implementação da coordenação (Frente C)
**Decisão:**
- Os três algoritmos da frente são **manuais**, em `node-server/src/coordination/`:
  Lamport (`lamport.js`), eleição Bully (`election.js`) e exclusão mútua (`mutex.js`).
- **Lógica pura com transporte injetado por callback** (`sendElection`, `sendCoordinator`,
  `sendRequest`, `sendReply`): a coordenação não abre socket nem conhece gRPC; o
  orquestrador liga os callbacks aos stubs.
- **Lamport** ganhou os helpers `stampOutgoing`/`observeIncoming` (além de `get()`), para
  centralizar o carimbo/observação nas mensagens que carregam `lamport` e contabilizar
  recebimentos WebSocket como eventos locais. `compareEvents` define a ordem total
  (desempate por `nodeId`).
- **Bully**: vence o maior id vivo; reentrante; re-eleição por timeout se o "maior" some
  após responder; timeouts e relógio `now` injetáveis (testes). Nó inalcançável conta como
  "não respondeu".
- **Exclusão mútua**: `LeaderSerializer` (fila única ordenada por Lamport no líder) é a
  estratégia principal; `RicartAgrawala` (permissões REQUEST/REPLY, estados
  RELEASED/WANTED/HELD) foi implementado como esticada para pontuar. Ambos baseados em Lamport.

**Motivo:** manter a Frente C desacoplada das frentes B e D (trabalho em paralelo e testes
sem rede/Docker). Os helpers de Lamport evitam espalhar a regra pela camada de transporte.
As duas estratégias de exclusão mútua atendem o item 4 (começar simples e esticar).

**Consequência:** o cabeamento dos módulos no `index.js` (frente B) e a descoberta de líder
no boot (frente D, D9) consomem estas classes por callbacks — a Frente C não toca `index.js`,
`grpc/`, `ws/`, `resilience/` nem o `uno.proto`.

**Correção registrada:** o início do dreno do `LeaderSerializer` é adiado por microtask
(`queueMicrotask`) para que mutações enfileiradas no mesmo tick sejam ordenadas por Lamport
antes de executar (sem isso, a primeira a chegar furava a fila). Bug pego por teste.

## D12 — Motor puro, estado imutável e projeções separadas (Frente A)
**Decisão:**
- O motor não conhece gRPC, WebSocket, eleição ou Docker; recebe estado + ação e devolve
  um novo estado.
- O embaralhamento usa Fisher–Yates e aceita um `rng` injetável para testes determinísticos.
- `Match.toGameState` separa estado público da mão privada do jogador.
- O snapshot completo necessário à recuperação (`engine_state`) é montado pelo
  `MatchService` e só circula entre servidores.
- A partida usa o subconjunto de regras descrito em `04-regras-do-uno.md`; ao comprar por
  opção, o turno passa sem oferecer uma segunda ação imediata.

**Motivo:** pureza e imutabilidade tornam as regras reproduzíveis, simplificam testes e
reduzem efeitos colaterais quando o mesmo estado é projetado ou replicado. Separar as
projeções evita enviar mãos alheias ao navegador sem impedir recuperação por uma réplica.

**Consequência:** rede e persistência não entram no pacote `game-engine`; adaptações de
transporte ficam no `MatchService` e no orquestrador.

---

# Entrega 2

## D13 — Expansão escolhida: controle de réplicas (quórum + época + recuperação)
**Decisão:** das três opções do enunciado (réplicas, 2PC, análise de desempenho), a expansão
defendida é o **controle de réplicas**. O primário-backup da Entrega 1 evoluiu para:
- **commit por quórum**: o líder só confirma a jogada depois que a maioria do cluster (ele + 1
  réplica, com N = 3) guardou o novo estado (`REPLICATION_MODE=quorum`, padrão);
- **posição (época, versão)** em todo estado replicado, no lugar do Lamport, para decidir qual
  cópia é mais nova;
- **recuperação do novo líder** (`FetchState`): antes de aceitar jogadas, ele consulta a
  maioria e adota a cópia de maior posição.

Os modos `async` (comportamento da Entrega 1) e `all` continuam disponíveis para comparação.
A análise de desempenho entra como seção experimental de apoio (D17).

**Motivo:** encaixa na arquitetura existente (o primário-backup já existia) e ataca os dois
defeitos que a auditoria encontrou: (1) jogada confirmada podia ser perdida se o líder caísse
antes de replicar; (2) o Bully elege o maior id, não o mais atualizado.
**Por que não 2PC:** com um único escritor (o líder), não há transação entre participantes
independentes; o 2PC repetiria o quórum com mais rodadas de mensagem e um coordenador bloqueante.

## D14 — Época (term) como "fencing" no lugar do Lamport
**Decisão:** cada vitória no Bully inaugura a época `term + 1`. Coordinator, Heartbeat, Election,
GameState e Ack carregam a época. Mensagem de época menor é recusada; quem vê época maior a
adota e, se era líder, deixa de ser. Empate de época: vale o maior id.
**Motivo:** a Entrega 1 rejeitava cópias antigas comparando Lamport, mas um nó que volta
alcança o Lamport dos outros em segundos só recebendo heartbeats, então Lamport não serve para
barrar um líder antigo. A época só cresce com eleição vencida.
**Consequência:** a limitação registrada em D9 ("partição pode gerar dois líderes") passa a ser
inofensiva no modo `quorum`: pode haver dois nós achando que lideram por alguns segundos, mas
o lado sem maioria não consegue confirmar nada, e ao reencontrar a época maior ele se rebaixa.

## D15 — Prazos (deadlines) em toda chamada gRPC
**Decisão:** toda RPC tem prazo (Heartbeat 500 ms, Election/Coordinator/ReplicateState/
FetchState 1 s, ForwardAction 3 s). O detector também limita cada heartbeat e não empilha
rodadas; o envio do Coordinator tem timeout.
**Motivo:** a auditoria mostrou que, sem prazo, um nó travado (`docker pause`, partição) deixava
a rodada de heartbeat pendurada para sempre, e o líder travado nunca era declarado morto. A
eleição também podia ficar pendurada no anúncio. O `docker stop` da demo da Entrega 1 não
mostrava o problema porque a conexão era recusada na hora.

## D16 — Retry com backoff exponencial + id único de ação (idempotência)
**Decisão:** a réplica não devolve erro ao jogador quando o líder some: repete o envio
(8 tentativas, 250 ms → 2 s, jitter "equal") e, a cada tentativa, procura de novo quem é o
líder. Cada ação recebe `actionId = nó.boot.seq`; o líder guarda os ids das últimas 256 ações
**dentro do estado replicado** e responde "já aplicada" a uma repetição.
**Motivo:** repetir uma ação que talvez já tenha sido aplicada (resposta perdida) só é seguro
com idempotência. Guardar os ids no estado replicado faz o novo líder também reconhecer a
repetição.

## D17 — Experimentos sem Docker: processos locais + proxy de caos
**Decisão:** os testes de falha e o benchmark rodam como processos Node locais
(`experiments/`), com um proxy TCP escrito à mão em cada link entre nós para injetar atraso,
travamento e corte. Os nós emitem eventos JSON (`EVENTS=1`) que os scripts usam para medir
os tempos.
**Motivo:** reproduzível em qualquer máquina com Node (inclusive Windows, sem Docker), e
permite falhas que o `docker stop` não simula (nó travado, link lento, partição).
**Achado:** no Windows o `setTimeout` tem resolução de ~15,6 ms; o proxy usa espera fina com
`setImmediate` e mede o atraso efetivamente aplicado (que vai para a tabela).

## D18 — Correção de uma corrida no Bully (bug da Entrega 1)
**Decisão:** a eleição guarda o Coordinator recebido **durante** a fase de candidatura.
**Motivo:** o maior id podia vencer e anunciar antes de a resposta OK dele chegar ao candidato
menor. O anúncio era perdido, o menor esperava 3 s e repetia a eleição em laço. Achado lendo os
logs do primeiro teste com processos reais; agora há teste de regressão.
