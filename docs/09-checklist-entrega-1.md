# 09 — Checklist da Entrega 1

Fonte: `Enunciado_Trabalho_Pratico.pdf`, seção 4.1. Esta página separa o que já foi
verificado do que ainda depende de ação manual do grupo.

## Requisitos gerais do sistema

| Exigência | Atendimento | Evidência |
|---|---|---|
| Sistema distribuído com pelo menos 2 nós | ✅ | `docker-compose.yml` sobe 3 nós + front. |
| Operações paralelizadas | ✅ | Eleição, heartbeat e replicação contatam pares concorrentemente; mutações são serializadas por correção. |
| Lidar com falhas de comunicação | ✅ | Falhas individuais não cancelam chamadas aos demais pares; heartbeat detecta queda e dispara eleição. |
| Algoritmos/protocolos manuais | ✅ | Lamport, Bully, serialização, Ricart–Agrawala, heartbeat e replicação não usam bibliotecas algorítmicas. |

## Requisitos escolhidos para a Entrega 1

O enunciado pede pelo menos dois. O relatório defende três principais:

| Requisito | Implementação | Evidência no código/teste |
|---|---|---|
| RPC | Serviço gRPC `UnoNode` | `packages/proto/uno.proto`, `grpc/server.js`, teste `ForwardAction`. |
| Relógio lógico | Lamport manual (`tick`, `update`) | `coordination/lamport.js`, testes de causalidade e ordenação. |
| Eleição de líder | Bully manual | `coordination/election.js`, testes e eleição real do nó 3. |

Complemento: `LeaderSerializer` é usado no jogo; `RicartAgrawala` foi implementado e
testado de forma independente. O relatório deixa explícito que este último não está no
caminho de produção.

## Conteúdo mínimo do relatório

| Item exigido pelo enunciado | Onde aparece em `sbc_template/main.tex` |
|---|---|
| Explicação do problema | Seção 1 — Introdução. |
| Arquitetura, entidades e mensagens | Seção 2, Figura 1 e Tabela 1. |
| Implementação dos requisitos escolhidos | Seção 3 (RPC, Lamport, Bully e complemento de concorrência). |
| Desafios e problemas encontrados | Seção 4. |
| Papel de cada aluno | Seção 6. |
| Limite e template | PDF compilado no template SBC, formato A4, 4 páginas. |

O texto também contém validação, conclusão e referências acadêmicas. O exemplo original
do template foi preservado em `sbc_template/exemplo-template.tex`.

## Validação executada

```bash
# Motor: 28/28
docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  node --test packages/game-engine/test

# Servidor: 36/36
docker run --rm -v "$PWD":/app -w /app node:20-alpine \
  sh -c "npm install && node --test packages/node-server/test"

# Compilar o relatório
docker run --rm -v "$PWD/sbc_template":/work -w /work \
  dxjoke/tectonic-docker:latest tectonic main.tex

# Confirmar o limite
pdfinfo sbc_template/main.pdf | grep '^Pages:'
# Pages: 4
```

Também foi validado o fluxo completo: bootstrap → nó 3 eleito → dois jogadores em nós
diferentes → `ForwardAction` → estados convergentes → queda do nó 3 → nó 2 eleito →
continuação da partida com o estado replicado.

## Pendências antes do envio

- [ ] Preencher os **nomes completos** em `sbc_template/main.tex`.
- [ ] Preencher os **e-mails institucionais**.
- [ ] Cada integrante revisar e ajustar a redação da própria parte. O enunciado permite IA
      como apoio, mas informa que textos praticamente automáticos serão desconsiderados.
- [ ] Confirmar com o professor/Canvas a data e os nomes de arquivo exigidos.
- [ ] Recompilar e confirmar que o PDF continua com no máximo 4 páginas após preencher os autores.
- [ ] Abrir o PDF e fazer revisão visual final.
- [ ] Enviar o PDF no Canvas.

> `*.pdf` está no `.gitignore`; portanto, `sbc_template/main.pdf` é gerado localmente e não
> aparece no commit. O arquivo-fonte do relatório é `sbc_template/main.tex`.
