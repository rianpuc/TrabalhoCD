# Uno Distribuído

Este é o nosso trabalho de Computação Distribuída: um Uno multiplayer online por
turnos. O jogo é só o pretexto — o que a gente quis mostrar de verdade são os
conceitos da matéria funcionando: RPC com gRPC, relógio lógico de Lamport, eleição
de líder, exclusão mútua, tratamento de falha e replicação de estado.

A ideia central é que vários servidores (nós) seguram juntos o estado de uma
partida. Um deles é o líder e manda na verdade do jogo; os outros são réplicas, que
guardam uma cópia e assumem se o líder cair. O navegador é burro de propósito: só
desenha a tela e manda as jogadas.

> PUC Minas — Computação Distribuída — 2026.2 — Prof. Luigi D. C. Soares.

## O que você precisa

Só **Docker** e **Docker Compose**. Não precisa ter Node instalado na máquina —
tudo roda em container.

## Como rodar

Clone o repositório e suba tudo com um comando:

```bash
git clone <repo> && cd cd
docker compose up --build
```

Isso sobe três nós do jogo e o front web. Quando os logs pararem de rolar, está no
ar:

- Front: http://localhost:3000
- Os três nós aceitam WebSocket em `ws://localhost:8080`, `:8081` e `:8082` (nós 1, 2 e 3).

Para derrubar tudo quando terminar:

```bash
docker compose down
```

## Como jogar

Abra **duas abas** em http://localhost:3000:

1. Na primeira, coloque um nome (ex.: `alice`) e conecte em `ws://localhost:8080`.
2. Na segunda, outro nome (ex.: `bob`) e conecte em `ws://localhost:8081`.

A partida começa sozinha quando o segundo jogador entra. Cada aba vê só a própria
mão. Clique numa carta jogável para jogar — se for um coringa, ele pergunta a cor.

Repare que os dois jogadores estão em servidores diferentes e mesmo assim veem a
mesma mesa: é o estado sendo coordenado e replicado entre os nós por baixo.

## Ver a tolerância a falha

Com a partida rolando, derrube o líder (no começo é sempre o nó 3, que vence a
eleição):

```bash
docker compose stop node3
```

Em uns 3 segundos os outros nós percebem que o líder sumiu, elegem o nó 2 no lugar e
a partida continua do ponto exato — mesmo topo de descarte, mesmas mãos. Dá para
acompanhar tudo isso nos logs. Se quiser trazer o nó 3 de volta, ele volta como
réplica sem bagunçar a partida:

```bash
docker compose start node3
```

## Rodar os testes

Também via Docker. São duas suítes:

```bash
# motor do jogo (as regras do Uno) — 28 testes
docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  node --test packages/game-engine/test

# servidor (transporte, coordenação, resiliência) — 36 testes
docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  sh -c "npm install && node --test packages/node-server/test"
```

## Como está organizado

É um monorepo. Cada pasta é uma parte do sistema:

| Pasta | O que tem dentro |
|---|---|
| `packages/game-engine/` | As regras do Uno, puras, sem saber que existe rede. |
| `packages/node-server/` | O nó servidor: gRPC entre nós, WebSocket pro browser, coordenação e resiliência. |
| `packages/web-client/` | O front — uma página que desenha o estado e manda jogadas. |
| `packages/proto/` | O contrato gRPC (`uno.proto`) que os nós usam pra conversar. |

Dentro do `node-server`, as responsabilidades ficam separadas: `grpc/` e `ws/`
cuidam do transporte, `coordination/` tem Lamport, a eleição Bully e a exclusão
mútua, e `resilience/` tem o heartbeat e a replicação. O `index.js` é só o maestro:
monta as peças e liga uma na outra.

## A stack e o porquê de cada escolha

| Camada | O que usamos | Por quê |
|---|---|---|
| Backend (nós) | Node.js | Mesma linguagem do front, e o `@grpc/grpc-js` é maduro. |
| Entre os nós | gRPC | É o requisito de RPC da matéria. |
| Navegador ↔ nó | WebSocket | O browser não fala gRPC direto; isso evitaria ter que subir um proxy. |
| Front | Node.js (HTTP estático) | Só pra servir a página. |
| Rodar tudo | Docker Compose | Simula vários nós numa máquina só e facilita derrubar um pra testar falha. |

## Mais detalhes

Quem quiser entender as decisões e a implementação por dentro encontra isso na pasta
[`docs/`](docs/), e o relatório da entrega está em
[`sbc_template/main.tex`](sbc_template/main.tex).
