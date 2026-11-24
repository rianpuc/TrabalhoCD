# Relatório SBC — Entregas 1 e 2

## Arquivos

- `main.tex`: artigo do grupo (Entrega 2: até 6 páginas).
- `referencias.bib`: referências (Lamport, Bully, Ricart–Agrawala, quórum, detectores de
  falha, FLP, Raft, primário-backup).
- `sbc-template.sty` e `sbc.bst`: estilo oficial fornecido pela SBC.
- `main.pdf`: resultado local da compilação; ignorado pelo Git (`*.pdf`).

Os números das tabelas da avaliação experimental vêm de `experiments/results/`
(`failover-*.md` e `benchmark-*.md`). Se os experimentos forem rodados de novo, atualize as
Tabelas 2 e 3 do artigo.

## Compilar

**Overleaf:** crie um projeto em branco, envie os arquivos desta pasta e compile `main.tex`
com pdfLaTeX.

**LaTeX local:**

```bash
cd sbc_template
pdflatex main && bibtex main && pdflatex main && pdflatex main
```

**Docker:**

```bash
docker run --rm -v "$PWD/sbc_template":/work -w /work dxjoke/tectonic-docker:latest tectonic main.tex
```

## Antes de enviar

1. Compile e confira o limite: **no máximo 6 páginas** (incluindo referências).
2. Confira nomes e e-mails dos autores.
3. Cada integrante deve revisar a descrição da própria parte e ajustar a redação com suas
   palavras — o enunciado alerta que textos praticamente gerados por IA serão desconsiderados.
