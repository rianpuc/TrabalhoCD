# 09 — Implementação da Frente C (Coordenação)

> Documento da **Frente C — Coordenação** (Tusca). Cobre **apenas** o que foi
> implementado nesta frente e as decisões tomadas aqui. As outras frentes
> (A — Motor, B — Transporte & Front, D — Resiliência) documentam as suas.
> Base conceitual: `03-requisitos-distribuidos.md` (itens 2, 3, 4).

Arquivos desta frente (e só eles):

- `packages/node-server/src/coordination/lamport.js`
- `packages/node-server/src/coordination/election.js`
- `packages/node-server/src/coordination/mutex.js`
- `packages/node-server/test/coordination.test.js`

Tudo foi implementado **à mão** (requisito da matéria: bibliotecas só para o
transporte). Nenhum arquivo fora de `coordination/` foi tocado.

---

## 1. Princípio de projeto: lógica pura, transporte injetado

A coordenação não abre socket nem conhece gRPC. Cada classe recebe o transporte
por **callbacks** (ex.: `sendElection`, `sendCoordinator`, `sendRequest`,
`sendReply`). O orquestrador (`index.js`, frente B) é quem liga esses callbacks
aos stubs gRPC.

**Motivo:** manter a Frente C desacoplada das frentes B e D, permitindo trabalhar
em paralelo e testar os algoritmos distribuídos de forma isolada (sem rede, sem
Docker), com relógio e timeouts injetáveis.

---

## 2. Relógio lógico de Lamport (`lamport.js`) — requisito do item 2

Mantive a classe `LamportClock` com a regra manual de Lamport e adicionei o que
faltava para o transporte plugar o relógio em toda mensagem.

- `tick()` — antes de enviar uma mensagem / gerar um evento local: `L = L + 1`.
- `update(Lm)` — ao receber uma mensagem com timestamp `Lm`: `L = max(L, Lm) + 1`.
- `get()` — lê o valor atual **sem** avançar (útil para logar/carimbar estado).
- `compareEvents(a, b)` — **ordem total** de eventos: ordena por `lamport` e
  desempata pelo `nodeId`. É o que torna determinística a ordem de jogadas quase
  simultâneas.

### Helpers de integração (decisão desta frente)

Em vez de espalhar a regra de Lamport pela camada de transporte, expus dois
helpers que a frente B pluga em **toda** mensagem enviada/recebida:

- `stampOutgoing(clock, msg)` — avança o relógio (`tick`) e devolve uma **cópia**
  da mensagem com o campo `lamport` preenchido. Não muta o objeto original.
- `observeIncoming(clock, msg)` — aplica a regra de recepção a partir do
  `lamport` que veio na mensagem; se a mensagem não trouxer timestamp, ainda
  conta como um evento local (`tick`).

**Motivo:** o transporte (frente B) não precisa conhecer a regra de Lamport — só
chama `stampOutgoing` ao enviar e `observeIncoming` ao receber. Isso cumpre
"integrar o Lamport a todas as mensagens" sem a Frente C invadir a pasta `grpc/`.

---

## 3. Eleição de líder — Bully/Valentão (`election.js`) — requisito do item 3

Classe `BullyElection`, implementação manual. Vence o **maior id vivo**.

- `startElection()` — envia `Election` a todos os peers de id **maior**.
  - Se **ninguém maior** responde dentro do timeout → o nó se declara líder e
    anuncia `Coordinator` a todos.
  - Se **alguém maior** responde → o nó desiste e espera o anúncio `Coordinator`;
    se o anúncio não chegar no timeout (o "maior" pode ter caído no meio), a
    eleição **recomeça**.
  - É **reentrante**: chamadas concorrentes a `startElection()` reutilizam a
    mesma eleição em andamento (evita disputas internas no mesmo nó).
- `onElection(fromId)` — recebeu `Election`: se o **meu** id é maior, respondo OK
  e inicio a minha própria eleição (o nó menor desiste); se o remetente é maior,
  não bloqueio.
- `onCoordinator(leaderId)` — registra o novo líder e dispara o callback
  `onLeaderChange`.

Decisões desta frente:

- **Timeouts injetáveis** (`election`, `coordinator`) e **relógio `now` injetável**
  — para os testes exercitarem os cenários de desistência e re-eleição sem esperar
  segundos reais.
- **Nó inalcançável = "não respondeu"**: falha/timeout no envio de `Election`
  conta como ausência de resposta, nunca derruba a eleição.

> A descoberta de líder no boot (um nó que volta não deve apagar a partida) é
> tratada na integração pela Frente D (decisão D9, `01-decisoes.md`), consumindo
> esta `BullyElection`. A lógica do algoritmo em si vive aqui.

---

## 4. Exclusão mútua distribuída (`mutex.js`) — requisito do item 4

O item 4 permitia começar simples (serialização no líder) e esticar para um
algoritmo clássico. Entreguei **as duas** estratégias, ambas baseadas na ordem
total de Lamport.

### 4.1. `LeaderSerializer` — serialização no líder (estratégia principal)

Todas as mutações do estado passam por uma **fila única** no líder, ordenada por
`compareEvents` (ordem total de Lamport). Garante que só um evento altera o estado
por vez — a seção crítica é o "direito de jogar a vez".

- `enqueue(event, task)` — enfileira a mutação; a fila é mantida ordenada por
  Lamport e o resultado da `task` é devolvido por Promise.

**Decisão / correção relevante:** o início do dreno da fila é adiado por uma
**microtask** (`queueMicrotask`). Sem isso, a primeira tarefa a chegar executava
imediatamente, antes de uma tarefa de Lamport **menor** (porém enfileirada no
mesmo tick) poder se reordenar à frente — ou seja, a ordenação por Lamport só
valeria para o que já estivesse na fila. Adiando o dreno, itens enfileirados no
mesmo tick são ordenados **juntos** antes de a execução começar. (Esse bug foi
pego por um teste; ver seção 5.)

### 4.2. `RicartAgrawala` — exclusão mútua por permissões (esticada)

Algoritmo clássico distribuído, implementado como extra para pontuar. Estados por
nó: `RELEASED`, `WANTED`, `HELD`.

- `enter()` — marca `WANTED`, carimba o pedido com Lamport, envia `REQUEST` a
  todos os peers e só entra (`HELD`) após `REPLY` de **todos**.
- `onRequest(fromId, req)` — concede `REPLY` na hora se `RELEASED`, ou se `WANTED`
  mas o pedido alheio tem prioridade na ordem total `(lamport, nodeId)`; caso
  contrário **adia** a resposta.
- `onReply(fromId)` — ao receber o último `REPLY` pendente, entra na seção crítica.
- `release()` — sai da seção crítica e envia os `REPLY` que estavam adiados.

**Motivo de manter as duas:** o `LeaderSerializer` é o que roda em produção (mais
simples e suficiente com o líder autoritativo); o `RicartAgrawala` deixa o
algoritmo distribuído "manual" explícito, que é o que o enunciado premia.

---

## 5. Validação (testes) — `coordination.test.js`

Suíte em `node:test` + `node:assert/strict`, mesmo padrão do `game-engine/test`.
Cobre as três partes desta frente:

- **Lamport:** `tick`/`update`, `compareEvents` (ordem e desempate),
  `stampOutgoing` (carimba sem mutar o original) e `observeIncoming` (com e sem
  timestamp na mensagem).
- **Bully:** maior id vence sozinho e anuncia; nó menor desiste quando um maior
  responde; re-eleição quando o "maior" some após responder; `onElection` de id
  menor responde OK; `onCoordinator` registra líder e dispara o callback.
- **Exclusão mútua:** o serializer executa em ordem de Lamport e **nunca**
  concorrentemente; Ricart–Agrawala entra sozinho sem peers, só entra após `REPLY`
  de todos, adia enquanto `HELD` e libera no `release`, concede na hora quando
  `RELEASED`, e resolve dois pedidos concorrentes pelo menor `(lamport, nodeId)`.

Como rodar (comando oficial do projeto, via Docker):

```bash
docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  sh -c "npm install && node --test packages/node-server/test"
```

> Nota: no ambiente onde desenvolvi não havia Docker; validei com Node local. No
> Node 20 (imagem oficial) o runner descobre os testes pela pasta `test/`; em
> Node 22 foi preciso apontar o glob `packages/node-server/test/*.test.js` (o
> `node --test <dir>` mudou de comportamento entre versões). Resultado: todos os
> testes desta frente passando, e a suíte do motor (Frente A) seguiu intacta.

---

## 6. Fronteiras respeitadas

- Mexi **apenas** em `packages/node-server/src/coordination/` e no teste da frente.
- **Não** alterei `index.js`, `grpc/`, `ws/`, `resilience/` nem o `uno.proto`
  (contrato compartilhado Gustavo + Tusca). O cabeamento destes módulos no
  orquestrador é feito na integração (frentes B/D), consumindo as classes aqui
  expostas por callbacks.
