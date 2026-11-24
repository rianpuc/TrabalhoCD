# 11 — Roteiro da apresentação (10 min) e perguntas da sabatina

> Apoio para o grupo. Os números citados vêm de `experiments/results/` (ver a seção
> "Números para citar" no fim). Cada integrante deve ser capaz de explicar **a arquitetura
> inteira** em 1 minuto e **a sua parte** em detalhe.

## Divisão sugerida (10 min)

| Tempo | Quem | Conteúdo | Apoio visual |
|---|---|---|---|
| 0:00–1:00 | **Rian** | Problema: Uno multijogador com estado compartilhado; por que é distribuído (3 nós, líder + réplicas). | Diagrama da arquitetura (README) |
| 1:00–2:30 | **Gustavo** | Transporte: WebSocket navegador↔nó, gRPC entre nós; as 6 RPCs; caminho de uma jogada (réplica → `ForwardAction` → líder → commit → `StateUpdate`). | Tabela de RPCs (`docs/02`) |
| 2:30–4:00 | **Tusca** | Coordenação: Lamport (ordem da fila), Bully (maior id vence) **com época**, exclusão mútua (fila serial no líder; Ricart–Agrawala à parte). | Logs de eleição |
| 4:00–7:30 | **Grilo** | Entrega 2: detecção (heartbeat, SUSPEITO/MORTO, prazos), recuperação (retry com backoff + `actionId`), controle de réplicas (quórum, época, `FetchState`). **Demo ao vivo** (abaixo). | Terminal da demo + navegador |
| 7:30–9:00 | **Rian** (ou quem sobrar) | Resultados: tempos de failover, perda de escrita `async` × `quorum`, custo de desempenho. | Tabelas do relatório |
| 9:00–10:00 | **todos** | Limitações e melhorias futuras; abre para perguntas. | — |

> Se o professor preferir que cada um apresente o que fez: Rian (motor), Gustavo (transporte e
> front), Tusca (coordenação), Grilo (Entrega 2 inteira). O conteúdo é o mesmo.

## Demonstração ao vivo (~2 min, ensaiar antes)

Pré-requisito: `npm ci` já rodado. Deixe o terminal com fonte grande.

1. `npm run demo` → mostre a eleição no log: `[ELEIÇÃO] venci a eleição: sou o líder da época 1`
   (nó 3) e `[RECUPERAÇÃO] ... aceitando jogadas`.
2. Abra duas abas em http://localhost:3000: `alice` em `:8080`, `bob` em `:8081`. Jogue 2–3 cartas.
   Mostre que a "versão do estado" sobe igual nas duas abas.
3. `status` → os 3 nós na mesma posição `(T=1, v=…)`.
4. **Queda do líder:** `kill 3`. Enquanto isso, jogue uma carta na aba da vez. Aponte no log:
   - `[SUSPEITA] nó 3 sem responder há ~1500ms`;
   - `[RETRY] PLAY_CARD ... falhou (gRPC UNAVAILABLE); tentativa k/8 em ...ms`;
   - `[FALHA] o LÍDER (nó 3) caiu: ~3000-4000ms sem heartbeat -> iniciando eleição Bully`;
   - `[ELEIÇÃO] venci a eleição: sou o líder da época 2` (nó 2);
   - `[RECUPERAÇÃO] partida retomada em (T=2, v=…)`.
   A carta jogada durante a queda aparece aplicada **uma vez** — sem erro para o jogador.
5. **Volta do nó:** `start 3` → `líder agora é o nó 2 (época 2)` no nó 3; `status` mostra os 3
   iguais. O nó de maior id **não** reassume com estado vazio.
6. (Se sobrar tempo) **Nó travado:** `freeze 2` (o líder atual). Mostre que, sem prazo, isso
   travaria o detector; com prazo, ele é declarado morto e o nó 3 assume. `unfreeze 2` → o nó 2
   vê época maior: `[FALHA] existe uma época maior (3): deixo de ser líder`.

Plano B, se a demo falhar: mostrar o log salvo de um experimento em
`experiments/results/logs/` (rode `npm run exp:failover -- --runs 1` antes da apresentação).

## Mensagens-chave (decorar)

1. **Só o líder escreve.** Exclusão mútua = fila serial no líder, ordenada por Lamport.
2. **Falha é detectada por tempo:** heartbeat 1 s, SUSPEITO 1,5 s, MORTO 3 s. Toda chamada gRPC
   tem prazo, então nó travado também é detectado.
3. **Recuperação sem o jogador perceber:** a réplica repete a jogada com backoff exponencial até
   achar o novo líder; o `actionId` garante que ela é aplicada uma vez só.
4. **Nenhuma jogada confirmada se perde:** o líder só confirma depois que a maioria guardou;
   o novo líder lê a maioria; duas maiorias sempre se cruzam.
5. **Líder antigo não estraga nada:** toda mensagem leva a época; época menor é recusada.
6. **Custo medido:** disponibilidade custa latência — com quórum, cada jogada espera uma ida e
   volta até uma réplica.

---

## Perguntas difíceis (com respostas curtas)

### Arquitetura geral (todos)

**Por que isso é um sistema distribuído e não um servidor com backup?**
Três processos independentes, sem memória compartilhada, que coordenam por mensagens: elegem
quem escreve, ordenam eventos, detectam falhas uns dos outros e mantêm cópias consistentes. Se
qualquer um cair (inclusive o líder), o serviço continua.

**Onde está a "paralelização" que o enunciado pede?**
O trabalho em rede é paralelo: heartbeats, replicação, eleição e recuperação falam com todos os
pares ao mesmo tempo (`Promise.all`), e o commit termina assim que a maioria responde, sem
esperar o mais lento. As mutações da partida são serializadas de propósito: é um jogo por turnos
com uma seção crítica (o estado da mesa). O benchmark mostra o custo disso e por que não há speedup
num primário-backup: a distribuição aqui compra disponibilidade, não velocidade.

**Qual é o ponto único de falha que sobrou?**
Com 3 nós, o sistema tolera 1 falha. Com 2 nós fora, o modo `quorum` deixa de aceitar jogadas
(escolhemos consistência em vez de disponibilidade, CAP). O estado é só em memória: se os 3
caírem juntos, a partida se perde (persistência é trabalho futuro). O front estático também é
único, mas não guarda estado.

**Por que WebSocket no navegador e não gRPC?**
O navegador não fala HTTP/2 cru; gRPC-Web exigiria um proxy (Envoy). O requisito de RPC está
entre os nós, onde fica a parte distribuída.

### Motor e estado (Rian)

**Por que o motor é imutável?** Cada jogada gera um estado novo. Isso permite calcular o próximo
estado, tentar o commit e **descartar** se não houver quórum, sem desfazer nada.

**O que vai para o navegador e o que fica só entre os nós?** O navegador recebe o estado público
mais a própria mão. O `engine_state` (todas as mãos, monte, ids de ações aplicadas) só circula
entre nós, via `ReplicateState`/`FetchState`.

**O que acontece se dois jogadores jogarem ao mesmo tempo?** As duas ações entram na fila do líder;
a primeira em ordem (Lamport, nó) é aplicada; a outra é validada contra o estado novo e recusada
se não for a vez dela.

### Transporte (Gustavo)

**O que é um deadline e por que vocês precisaram?** É o tempo máximo de uma chamada gRPC. Sem ele,
um nó travado (conexão aberta, sem resposta) deixava a chamada esperando para sempre e o detector
nunca rodava a verificação. Valores: heartbeat 500 ms, eleição/replicação 1 s, encaminhamento 3 s.

**O que o front faz quando o nó dele cai?** Tenta os outros nós com backoff exponencial (250 ms até
4 s, com jitter) e refaz `JoinMatch` com o mesmo nome: o novo nó reconecta o jogador à partida.

**O que mudou no `.proto` e quebrou compatibilidade?** Nada quebrou: só campos novos com números
novos (`term`, `version`, `action_id`...) e uma RPC nova (`FetchState`).

### Coordenação (Tusca)

**Como funciona o Bully?** Quem suspeita da queda manda `Election` aos ids maiores. Se ninguém
responde no prazo, vence e anuncia `Coordinator`. Se um maior responde, espera o anúncio dele
(e recomeça se não vier). Vence o maior id vivo.

**O Bully garante que o novo líder tem o estado mais recente?** Não, e por isso existe a
recuperação: o vencedor consulta a maioria (`FetchState`) e adota a cópia de maior
(época, versão) antes de aceitar jogadas.

**O que é a época (term) e por que não usar o Lamport para isso?** É o número do mandato: cresce a
cada eleição vencida. Toda mensagem leva a época, e quem vê uma maior se rebaixa. Lamport não serve
porque um nó que volta alcança o Lamport dos outros em segundos só recebendo heartbeats; a época só
muda com eleição.

**Que bug vocês acharam no Bully?** Se o maior vencesse e anunciasse antes de a resposta OK dele
chegar, o anúncio se perdia e o nó menor repetia a eleição a cada 3 s. Corrigimos guardando o
anúncio recebido durante a candidatura; há teste de regressão.

**Por que o Ricart–Agrawala não está no jogo?** Com um líder único que já é o único escritor, a fila
no líder resolve a exclusão mútua com uma mensagem; o Ricart–Agrawala precisaria de 2(N−1) mensagens
por entrada na seção crítica. Ele está implementado e testado à parte.

**Para que serve o Lamport aqui?** Ordenar a fila de mutações no líder de forma determinística
(desempate pelo id do nó de origem) e carimbar todas as mensagens.

### Tolerância a falhas e réplicas (Grilo)

**Como vocês distinguem um nó morto de um lento?** Não dá para distinguir com certeza numa rede
assíncrona (FLP). Usamos tempo: SUSPEITO aos 1,5 s, MORTO aos 3 s. Se um lento for dado como morto
e voltar, a época impede que ele estrague o estado.

**Quanto tempo leva o failover e de onde vem esse tempo?** Detecção ≈ timeout (3 s) + até 1 intervalo
de heartbeat (1 s), já que a verificação roda a cada rodada; a eleição e a recuperação levam poucos
milissegundos (nó morto recusa a conexão na hora). Nó travado custa mais 1 s, o prazo do `Election`
para o nó travado. Ver números no fim.

**O retry não pode aplicar a mesma jogada duas vezes?** Poderia, se a 1ª tentativa tivesse sido
aplicada e só a resposta se perdido. Por isso cada ação tem `actionId` e o líder guarda os ids das
últimas 256 ações **dentro do estado replicado**: até o novo líder reconhece a repetição.

**Por que backoff exponencial com jitter?** Para não sobrecarregar um líder que está voltando e para
os nós não repetirem todos no mesmo instante. O teto (2 s) e o número de tentativas (8, ~10 s no
total) cobrem um failover inteiro.

**O que garante que uma jogada confirmada não se perde?** O líder só confirma depois que a maioria
(2 de 3) guardou. O novo líder só começa depois de ouvir uma maioria. Duas maiorias de 3 sempre têm
um nó em comum, então a jogada está em alguém que ele ouviu. No experimento `lost-write`, `async`
perdeu a escrita confirmada em todas as execuções e `quorum` em nenhuma.

**E se houver partição de rede?** O lado sem maioria pode até achar que é líder por alguns segundos,
mas não consegue confirmar nada (não junta quórum). Ao reencontrar a época maior, ele se rebaixa e
recebe a cópia certa. No experimento `leader-freeze` com `async`, o líder isolado confirmou jogadas
que depois sumiram; com `quorum`, ele não confirmou nenhuma.

**Por que não 2PC?** 2PC serve para transação entre participantes independentes que precisam votar.
Aqui só o líder escreve; o quórum já dá atomicidade da réplica com menos rodadas, e o 2PC ainda
bloquearia se o coordenador caísse entre as fases.

**Qual a diferença entre isso e Raft?** Parecido na ideia (época, maioria, líder único), mas o nosso
replica o **estado inteiro** a cada commit em vez de um log, e a eleição é Bully (maior id) com uma
fase de recuperação, em vez de eleição por votos com o log mais atualizado.

**Quanto custa a replicação?** Ver o benchmark: com quórum, cada jogada espera uma ida e volta até
uma réplica, e as jogadas são feitas uma de cada vez, então a vazão fica perto de 1/RTT. Melhoria
futura: agrupar várias jogadas num commit (group commit) e mandar só a diferença do estado.

**Como vocês testaram tudo isso sem Docker?** Processos Node locais e um proxy TCP próprio em cada
link entre nós, que injeta atraso, trava ou corta a conexão. Os nós emitem eventos JSON com o horário
de cada detecção/eleição/recuperação, e o script calcula os tempos.

---

## Números para citar

Fonte: `experiments/results/failover-2026-11-24T17-12-37.md` (10 execuções por cenário) e
`benchmark-2026-11-24T16-59-31.md` (3 execuções). i5-12400F, Windows 11, Node 22.

- **Queda do líder (`kill -9`):** detectada em **3,96 s** (±0,02); novo líder pronto em
  **3,97 s**: eleição + recuperação levam ~5 ms. **0 de 84** jogadas confirmadas perdidas,
  **0** ações falharam; 62 retries absorveram a queda.
- **Por que ~4 s e não 3 s:** timeout de 3 s + até 1 intervalo de heartbeat (a verificação roda
  a cada rodada).
- **Líder travado:** detectado em 3,46 s; novo líder em 4,48 s (+1 s = prazo do `Election`
  para o nó travado). Sem prazos, **nunca** seria detectado. Ao destravar, o antigo líder se
  rebaixa em **8 ms**.
- **Réplica do jogador cai:** o navegador reconecta em outro nó em **115 ms**; nenhuma eleição.
- **Antigo líder volta:** entra como réplica em ~1,2 s; reassumiu **0 de 10** vezes.
- **Perda de escrita (líder confirma e morre):** `async` perdeu **10/10**; `quorum` **0/10**
  (nunca confirmou sem maioria).
- **Partição com cliente no lado isolado:** `async` confirmou e perdeu **367** jogadas;
  `quorum` confirmou **0**.
- **Consistência:** cópias idênticas em **100%** das execuções.
- **Desempenho:** 1 nó 11.498 commits/s; 3 nós `quorum` 1.049 (p50 7,4 ms); `async` 1.636;
  `all` 881. Com +5 ms por sentido (RTT 10 ms): `quorum` cai para **87 commits/s**, ou seja,
  uma ida e volta por commit. Gargalo: um commit por vez → melhoria futura = group commit.
- **Testes:** 98 automatizados (`npm test`), incluindo integração com 3 processos e `kill -9`.
