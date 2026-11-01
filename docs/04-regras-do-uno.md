# 04 — Regras do Uno (escopo implementado)

Objetivo: regras **suficientes para o jogo ser reconhecível e jogável**, sem consumir o tempo
que deve ir para a parte distribuída.

## Baralho (108 cartas padrão)

- **Cartas numéricas (0–9)** nas 4 cores (vermelho, amarelo, verde, azul).
  - Um `0` por cor; dois de cada `1–9` por cor.
- **Cartas de ação por cor:**
  - **Pular (Skip)** — próximo jogador perde a vez.
  - **Inverter (Reverse)** — inverte o sentido de rotação.
  - **+2 (Draw Two)** — próximo compra 2 e perde a vez.
- **Cartas coringa (pretas):**
  - **Coringa (Wild)** — jogador escolhe a cor.
  - **Coringa +4 (Wild Draw Four)** — escolhe a cor e próximo compra 4.

## Setup

- Cada jogador recebe **7 cartas**.
- Uma carta inicia a **pilha de descarte**; o resto forma o **monte de compra**.
- Define-se de quem é a vez e o sentido (horário por padrão).

## Turno de um jogador

Na sua vez, o jogador pode:
1. **Jogar uma carta** que combine com o topo do descarte por **cor**, **número** ou **símbolo**;
   ou jogar um **coringa** a qualquer momento.
2. Se não puder/quiser, **comprar 1 carta** do monte. Na implementação entregue, a
   compra encerra o turno mesmo que a carta comprada seja jogável.

Se houver uma compra pendente causada por `DRAW_TWO` ou `WILD_DRAW_FOUR`, o jogador
precisa comprar 2 ou 4 cartas e perde a vez; não há empilhamento.

## "Uno!" e vitória

- Ao ficar com **1 carta**, o jogador pode registrar o aviso **"Uno"** pela ação `SayUno`.
  O estado guarda esse aviso; a penalidade por esquecimento não faz parte do escopo.
- **Vence** quem ficar sem cartas primeiro. A partida termina na primeira vitória.

## Fora de escopo (para o prazo)

- Pontuação acumulada entre rodadas (jogamos "melhor de uma" / partida única).
- Regras caseiras: empilhar +2/+4, jump-in, 0-troca-mãos, 7-troca, etc.
- Desafio do +4 (verificar se o jogador podia ter jogado outra carta).

> Estas exclusões são decisões conscientes de escopo. Se o jogo for ampliado no futuro,
> empilhar +2 é uma possível extensão.

## Estado que o motor de jogo expõe

- **Público** (replicado e visível a todos): topo do descarte, cor ativa, sentido, de quem é a
  vez, quantas cartas cada jogador tem, tamanho do monte.
- **Privado** (só para o dono): as cartas da própria mão.
