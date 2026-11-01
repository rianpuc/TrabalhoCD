# 00 — Visão Geral

## O problema escolhido

Implementar um **jogo de Uno multiplayer online** como um **sistema distribuído**.
Vários servidores (nós) cooperam para manter o estado de uma partida de Uno,
e vários clientes (jogadores) se conectam para jogar.

O jogo é o **palco**: o que a disciplina avalia é a **parte distribuída**
(como os nós coordenam estado, ordenam eventos, elegem um líder, tratam falhas
e replicam dados). Escolhemos Uno porque:

- É **por turnos** → sincronização é tratável no prazo que temos.
- Tem **estado compartilhado óbvio** (monte de compra, pilha de descarte, "de quem é a vez")
  → justifica naturalmente exclusão mútua e ordenação de eventos.
- É **divertido e visual** → boa demonstração na apresentação.

## Por que é "distribuído" de verdade

- A configuração padrão possui **3 nós** em containers Docker (o requisito mínimo é 2).
- Um servidor é o **líder autoritativo** da partida; os demais são **réplicas**.
- Se o líder **cair**, um novo é **eleito** e a partida continua (entrega 2).
- Eventos dos jogadores são **ordenados** por relógio lógico (Lamport).
- Mutações passam por uma fila serial no líder; uma implementação independente de
  Ricart–Agrawala demonstra exclusão mútua distribuída.

## Fora de escopo (para caber em 2 dias)

- IA de bots sofisticada (bots jogam de forma simples/aleatória válida, se houver).
- Regras avançadas/variações caseiras do Uno (ver `04-regras-do-uno.md`).
- Matchmaking, contas de usuário, persistência em banco real.
- Segurança/autenticação robusta.

## Critérios de avaliação que estamos mirando (do enunciado)

1. Qualidade da documentação técnica (este repositório ajuda aqui).
2. Originalidade e complexidade — jogo online é um dos temas mais ambiciosos; o enunciado
   recompensa quem arrisca mais.
3. Implementação conforme requisitos.
4. Funcionamento do sistema.
5. Qualidade da apresentação.
6. Cada membro saber responder sobre a sua parte → por isso a divisão clara em `05-plano-de-trabalho.md`.
