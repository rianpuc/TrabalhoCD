# 06 — Glossário

Termos de sistemas distribuídos usados no projeto, explicados no contexto do nosso Uno.

- **Nó:** uma instância do servidor (um container Docker). Pode ser líder ou réplica.

- **Líder (coordenador):** o nó autoritativo — a "fonte da verdade" do estado da partida.
  Só ele aplica mutações de estado.

- **Réplica (backup):** nó que mantém uma cópia do estado. Encaminha ações ao líder e pode
  ser promovido a líder se o atual falhar.

- **RPC (Remote Procedure Call):** chamar um procedimento que executa em outra máquina como
  se fosse local. Usamos **gRPC** entre os nós.

- **gRPC:** framework de RPC da Google sobre HTTP/2, com contratos definidos em arquivos
  `.proto` (Protocol Buffers).

- **WebSocket:** canal full-duplex sobre TCP entre browser e servidor; usamos para o jogo
  empurrar atualizações de estado ao cliente em tempo real.

- **Relógio lógico de Lamport:** contador por nó que dá uma **ordem causal** aos eventos sem
  depender de relógio físico. Regra: incrementa ao enviar; `max(local, recebido)+1` ao receber.

- **Ordem causal / total:** garantir que todos os nós concordem com a ordem em que os eventos
  aconteceram (ex: duas jogadas quase simultâneas).

- **Eleição de líder:** procedimento para escolher um novo líder quando o atual falha.
  Usamos o **algoritmo do Valentão (Bully)**: o nó de maior id vence.

- **Exclusão mútua distribuída:** garantir que só um processo entre na "seção crítica"
  (alterar o estado da partida) por vez, sem um lock central.

- **Seção crítica:** o trecho onde o estado compartilhado é alterado (aplicar uma jogada).

- **Heartbeat:** mensagem periódica "estou vivo". A ausência dela indica que um nó (o líder)
  provavelmente falhou.

- **Detecção de falha:** inferir que um nó caiu (timeout de heartbeat). Não é perfeita — um nó
  lento pode parecer morto (problema clássico de sistemas distribuídos).

- **Replicação:** manter cópias do estado em vários nós para tolerar falhas.

- **Primário-backup:** modelo de replicação onde um nó (primário/líder) recebe as escritas e
  propaga para os backups.

- **2PC (Two-Phase Commit):** protocolo de consenso para transações distribuídas, em duas fases
  (prepare → commit), garantindo que todos confirmem ou ninguém confirme.

- **Tolerância a falhas:** capacidade do sistema de continuar funcionando apesar da queda de nós.

- **Estado autoritativo:** a versão "oficial" do estado, mantida pelo líder, contra a qual as
  ações dos jogadores são validadas.
