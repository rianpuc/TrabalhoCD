// Estatística simples para os experimentos (sem dependências).

export function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

export function std(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

/** Percentil p (0-100) por interpolação linear. */
export function percentile(xs, p) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const idx = (p / 100) * (s.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export function summary(xs) {
  const v = xs.filter((x) => Number.isFinite(x));
  return {
    n: v.length,
    mean: mean(v),
    std: std(v),
    min: v.length ? Math.min(...v) : NaN,
    p50: percentile(v, 50),
    p95: percentile(v, 95),
    max: v.length ? Math.max(...v) : NaN,
  };
}

export const r0 = (x) => (Number.isFinite(x) ? Math.round(x) : '-');
export const r1 = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
export const r2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '-');

/** Tabela Markdown a partir de linhas (objetos) e colunas [{key, title}]. */
export function markdownTable(rows, cols) {
  const head = `| ${cols.map((c) => c.title).join(' | ')} |`;
  const sep = `|${cols.map(() => '---').join('|')}|`;
  const body = rows.map((r) => `| ${cols.map((c) => r[c.key]).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}
