# Relatório SBC — Entrega 1

## Arquivos

- `main.tex`: artigo do grupo, pronto para revisão e preenchimento dos autores.
- `referencias.bib`: referências de Lamport, Bully e Ricart–Agrawala.
- `sbc-template.sty` e `sbc.bst`: estilo oficial fornecido pela SBC.
- `exemplo-template.tex` e `sbc-template.bib`: exemplo original preservado.
- `main.pdf`: resultado local da compilação; ignorado pelo Git (`*.pdf`).

## Antes de enviar

Procure os dois comentários `TODO` no início de `main.tex` e substitua:

1. Rian, Gustavo, Tusca e Grilo pelos nomes completos;
2. o marcador de e-mails pelos quatro e-mails institucionais.

Depois, cada integrante deve revisar a descrição da própria contribuição e ajustar a
redação com suas palavras. Essa revisão é obrigatória também porque o enunciado alerta
que textos praticamente gerados por IA serão desconsiderados.

## Compilar com Docker

Na raiz do repositório:

```bash
docker run --rm -v "$PWD/sbc_template":/work -w /work \
  dxjoke/tectonic-docker:latest tectonic main.tex
```

O comando gera `sbc_template/main.pdf`. Para conferir o limite da Entrega 1:

```bash
pdfinfo sbc_template/main.pdf | grep '^Pages:'
# Pages: 4
```

A versão atual foi compilada e verificada em formato A4 com 4 páginas. Nomes completos
maiores podem mudar a quebra da primeira página; por isso, repita a conferência após
preenchê-los.
