# Uno Distribuído

Trabalho de Computação Distribuída: Uno multijogador on-line por turnos.

## Conceitos da Matéria

- RPC com gRPC
- relógio lógico de Lamport
- eleição de líder 
- exclusão mútua
- tratamento de falha
- replicação de estado.

A ideia central é que vários servidores (nós) mantêm juntos o estado de uma partida. Um deles é o líder e é responsável pelo estado oficial do jogo; os outros são réplicas, que guardam uma cópia e assumem se o líder cair. O navegador só desenha a tela e envia as jogadas.

> PUC Minas — Computação Distribuída — 2026.2 — Prof. Luigi D. C. Soares.

## Requisitos

- **Docker**
- **Docker Compose**

## Como rodar

Clone o repositório e suba tudo com um comando:

```bash
git clone <repo> && cd cd
docker compose up --build
```

Isso inicia três nós do jogo e o front web. Quando os logs pararem de rolar, estará tudo no ar:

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

A partida começa sozinha quando o segundo jogador entra. Cada aba vê apenas a própria mão. Clique em uma carta jogável para jogá-la.

Os dois jogadores estão em servidores diferentes e, mesmo assim, veem a mesma mesa: o estado é coordenado e replicado entre os nós nos bastidores.

## Ver a tolerância a falhas

Com a partida rolando, derrube o líder (no começo é sempre o nó 3, que vence a eleição):

```bash
docker compose stop node3
```

Em cerca de 3 segundos, os outros nós percebem que o líder caiu, elegem o nó 2 para substituí-lo e a partida continua exatamente de onde parou. Tudo pode ser acompanhado pelos logs. Também é possível trazer o nó 3 de volta sem bagunçar a partida, pois ele retorna como réplica:

```bash
docker compose start node3
```

## Rodar os testes

Também via Docker. São duas suítes:

```bash
docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  node --test packages/game-engine/test

docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  sh -c "npm install && node --test packages/node-server/test"
```

## Como está organizado

É um monorepo. Cada pasta representa uma parte do sistema:

| Pasta | O que tem dentro |
|---|---|
| `packages/game-engine/` | As regras do Uno, puras, sem saber que existe rede. |
| `packages/node-server/` | O nó servidor: gRPC entre nós, WebSocket para o navegador, coordenação e resiliência. |
| `packages/web-client/` | O front — uma página que exibe o estado e envia jogadas. |
| `packages/proto/` | O contrato gRPC (`uno.proto`) usado pelos nós para se comunicar. |

Dentro do `node-server`, as responsabilidades ficam separadas: `grpc/` e `ws/` cuidam do transporte; `coordination/` contém o relógio de Lamport, a eleição Bully e a exclusão mútua; e `resilience/` contém o heartbeat e a replicação. O `index.js` é apenas o orquestrador: monta as peças e conecta umas às outras.

## A stack e o porquê de cada escolha

| Camada | O que usamos | Por quê |
|---|---|---|
| Backend (nós) | Node.js | Usa a mesma linguagem do front, e o `@grpc/grpc-js` é maduro. |
| Entre os nós | gRPC | É o requisito de RPC da matéria. |
| Navegador ↔ nó | WebSocket | O navegador não se comunica diretamente por gRPC; assim, não é necessário subir um proxy. |
| Front | Node.js (HTTP estático) | Serve apenas para disponibilizar a página. |
| Rodar tudo | Docker Compose | Simula vários nós em uma única máquina e facilita derrubar um deles para testar a tolerância a falhas. |