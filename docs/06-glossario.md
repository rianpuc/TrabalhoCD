# 06 — Glossário

Os termos de sistemas distribuídos que aparecem no projeto, explicados do jeito que eles
fazem sentido aqui no nosso Uno.

- **Nó:** um servidor rodando, que no nosso caso é um container Docker. Pode estar no papel
  de líder ou de réplica.

- **Líder (ou coordenador):** o nó que manda. É a fonte da verdade da partida — só ele pode
  mudar o estado do jogo.

- **Réplica (ou backup):** um nó que guarda uma cópia do estado. Ele não altera nada por
  conta própria: repassa as ações pro líder e fica pronto pra assumir caso o líder caia.

- **RPC:** chamar uma função que, na real, roda em outra máquina, como se fosse local. Entre
  os nós a gente usa gRPC pra isso.

- **gRPC:** o framework de RPC da Google, roda sobre HTTP/2 e usa arquivos `.proto` pra
  definir o contrato das mensagens.

- **WebSocket:** o canal entre o navegador e o servidor. É bidirecional, então o servidor
  consegue empurrar atualização de estado pro browser na hora que acontece.

- **Relógio de Lamport:** um contador que cada nó mantém pra dar uma ordem causal aos
  eventos, sem depender do relógio físico (que nunca está igual em todo mundo). A regra é
  simples: soma 1 ao gerar um evento e, ao receber uma mensagem, pula pro maior entre o seu
  contador e o que veio, mais 1.

- **Ordem causal / total:** o acordo entre os nós sobre em que ordem as coisas aconteceram.
  Importa quando duas jogadas chegam quase ao mesmo tempo e precisamos decidir qual veio
  antes de forma consistente.

- **Eleição de líder:** o processo de escolher um novo líder quando o atual some. A gente
  usa o algoritmo do Valentão (Bully), onde o nó de maior id ganha.

- **Exclusão mútua distribuída:** garantir que só um processo mexe no estado da partida de
  cada vez, sem precisar de um cadeado central.

- **Seção crítica:** o pedacinho onde o estado compartilhado muda de fato — no jogo, é
  aplicar uma jogada.

- **Heartbeat:** aquele "tô vivo" que os nós mandam de tempos em tempos. Quando ele para de
  chegar, é sinal de que o nó (provavelmente o líder) caiu.

- **Detecção de falha:** concluir que um nó morreu porque o heartbeat dele estourou o
  timeout. Não é à prova de erro: um nó só lento pode parecer morto — é um problema clássico
  da área.

- **Replicação:** manter cópias do estado em mais de um nó pra aguentar queda sem perder a
  partida.

- **Primário-backup:** o modelo de replicação que usamos. O primário (o líder) recebe as
  escritas e repassa pros backups.

- **2PC (Two-Phase Commit):** um protocolo de confirmação em duas fases (prepara, depois
  confirma) pra transações distribuídas. A gente não implementou — fica como ideia de
  evolução.

- **Tolerância a falhas:** o sistema continuar de pé mesmo com nó caindo.

- **Estado autoritativo:** a versão oficial do estado, a que o líder guarda e contra a qual
  as jogadas dos jogadores são validadas.
