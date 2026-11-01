# packages/proto — Contrato gRPC compartilhado

**Responsáveis:** Gustavo (Transporte) + Tusca (Coordenação).
**Conteúdo:** `uno.proto` — contrato de mensagens entre os NÓS (servidor ↔ servidor).

> Este é um **contrato congelado**: mudanças aqui afetam todas as frentes.
> Qualquer alteração deve ser combinada no grupo antes de commitar na `main`.

Carregado em runtime com `@grpc/proto-loader` — não há passo de geração de código.
