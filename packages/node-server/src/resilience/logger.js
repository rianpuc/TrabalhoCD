// Logs padronizados do nó (Entrega 2).
//
// Cada linha mostra a hora com milissegundos, o nó, o relógio de Lamport (L) e
// a época do líder (T), seguidos de uma etiqueta que diz o que aconteceu:
//
//   14:03:07.512 [nó 1 L=88 T=1] [FALHA] líder 3 sem heartbeat há 3012ms
//   14:03:07.513 [nó 1 L=89 T=1] [ELEIÇÃO] iniciando eleição Bully
//   14:03:07.530 [nó 2 L=95 T=2] [RECUPERAÇÃO] partida retomada em (T=1, v=41)
//
// Etiquetas: FALHA, SUSPEITA, ELEIÇÃO, RECUPERAÇÃO, RÉPLICA, QUÓRUM, RETRY, JOGO.
//
// Com EVENTS=1 o nó também imprime eventos em JSON ("@@EVENT {...}"). Eles não
// são para pessoas: os scripts de experimentos (experiments/) leem essas
// linhas para medir tempo de detecção, eleição e recuperação.

export const Tag = Object.freeze({
  FAILURE: 'FALHA',
  SUSPECT: 'SUSPEITA',
  ELECTION: 'ELEIÇÃO',
  RECOVERY: 'RECUPERAÇÃO',
  REPLICA: 'RÉPLICA',
  QUORUM: 'QUÓRUM',
  RETRY: 'RETRY',
  GAME: 'JOGO',
});

const hhmmss = () => new Date().toISOString().slice(11, 23);

/**
 * @param {object} opts
 * @param {number} opts.nodeId
 * @param {{get:()=>number}} [opts.clock]  relógio de Lamport.
 * @param {()=>number} [opts.getTerm]      época atual.
 * @param {boolean} [opts.events]          imprime "@@EVENT {...}".
 * @param {(line:string)=>void} [opts.out]
 */
export function createNodeLogger({
  nodeId,
  clock = null,
  getTerm = () => 0,
  events = process.env.EVENTS === '1',
  // Etiquetas silenciadas, separadas por vírgula (ex.: LOG_QUIET=JOGO nos
  // benchmarks, para o log de cada jogada não pesar na medição).
  quiet = (process.env.LOG_QUIET ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  out = (line) => console.log(line),
} = {}) {
  const prefix = () => `${hhmmss()} [nó ${nodeId} L=${clock ? clock.get() : 0} T=${getTerm()}]`;
  const muted = new Set(quiet);

  /** Linha para humanos. `tag` é opcional. */
  function log(tag, msg) {
    if (msg === undefined) {
      msg = tag;
      tag = '';
    }
    if (tag && muted.has(tag)) return;
    out(`${prefix()} ${tag ? `[${tag}] ` : ''}${msg}`);
  }

  /** Evento estruturado para os experimentos (só com EVENTS=1). */
  function event(type, data = {}) {
    if (!events) return;
    out(`@@EVENT ${JSON.stringify({ t: Date.now(), node: nodeId, type, ...data })}`);
  }

  return { log, event };
}
