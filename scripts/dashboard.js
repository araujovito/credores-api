// Gera docs/dashboard/dashboard.html: a mesma página do dashboard do Claude,
// mas que abre direto no navegador. Os dados ficam embutidos (abrir pelo
// file:// não permite fetch) e um "dash" mínimo substitui o do Claude.
// Uso: npm run dashboard
'use strict'
const fs = require('node:fs')
const path = require('node:path')

const dir = path.join(__dirname, '..', 'docs', 'dashboard')
const ler = (f) => fs.readFileSync(path.join(dir, f), 'utf8')
const dados = { fornecedores: JSON.parse(ler('fornecedores.json')), premissas: JSON.parse(ler('premissas.json')) }
const pagina = ler('pagina.html')

// Substitui o ambiente do Claude: só o que pagina.html usa.
const shim = `
window.dash = (() => {
  const brutos = window.__DADOS, calcs = {}, desenhos = [];
  const data = (id) => {
    if (brutos[id]) return { status: 'ok', data: brutos[id] };
    const c = calcs[id];
    if (!c) return { status: 'missing', data: [] };
    if (!('valor' in c)) c.valor = c.fn(...c.inputs.map((i) => data(i).data));
    return { status: 'ok', data: c.valor };
  };
  const rodar = () => desenhos.forEach(([nome, fn]) =>
    document.querySelectorAll('[data-draw="' + nome + '"]').forEach((el) => fn(el)));
  let t;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(rodar, 150); });
  return {
    colors: ['var(--serie-1)', 'var(--serie-2)', 'var(--serie-3)', 'var(--serie-4)'],
    data, calc: (id, o) => { calcs[id] = o; }, draw: (nome, fn) => { desenhos.push([nome, fn]); },
    onData: (fn) => fn(), _rodar: rodar,
  };
})();`

// Valores padrão para as variáveis de estilo que o Claude fornece.
const tokens = `
:root {
  --color-fg: #1f1e1d; --color-fg-muted: #6b6a66; --color-bg: #faf9f5; --color-panel: #ffffff;
  --color-border-line: #e5e3dc; --color-bad: #b3261e;
  --font-anthropic-sans: system-ui, -apple-system, "Segoe UI", sans-serif; --font-anthropic-serif: Georgia, serif;
  --cds-font-size-caption: 12px; --cds-font-size-body: 15px; --cds-font-size-heading: 17px; --cds-font-size-title: 28px;
  --cds-font-weight-medium: 600;
  --cds-gap-xs: 4px; --cds-gap-sm: 8px; --cds-gap-md: 12px; --cds-gap-lg: 16px; --cds-gap-xl: 24px;
  --cds-pad-xs: 4px; --cds-pad-sm: 8px; --cds-pad-lg: 16px; --cds-radius: 8px;
  --cds-chart-grid: #eeece6; --cds-chart-axis: #c9c6bd; --cds-chart-reference: #9a978e; --cds-text-secondary: #6b6a66;
  --cds-surface-popover: #ffffff; --cds-border: #e5e3dc; --cds-shadow-popover: 0 4px 16px rgba(0,0,0,.12);
  --serie-1: #3b6fd8; --serie-2: #d9822b; --serie-3: #2a9d6f; --serie-4: #b44fb0;
}
@media (prefers-color-scheme: dark) { :root {
  --color-fg: #ecebe6; --color-fg-muted: #a3a19a; --color-bg: #1f1e1d; --color-panel: #2a2927;
  --color-border-line: #3d3b37; --color-bad: #f2867e; --cds-chart-grid: #34322f; --cds-chart-axis: #55524c;
  --cds-text-secondary: #a3a19a; --cds-surface-popover: #2a2927; --cds-border: #3d3b37;
  --serie-1: #7aa2f0; --serie-2: #f0a860; --serie-3: #5cc79a; --serie-4: #d68ad3;
} }
body { margin: 0; padding: 24px; background: var(--color-bg); color: var(--color-fg); font-family: var(--font-anthropic-sans); }
a { color: var(--serie-1); }`

const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>APIs de processos: comparação para o RJ</title>
<!-- Gerado por scripts/dashboard.js a partir de docs/dashboard/. Não edite à mão. -->
<style>${tokens}</style>
<script src="https://cdn.jsdelivr.net/npm/d3@7/dist/d3.min.js"></script>
<script>window.__DADOS = ${JSON.stringify(dados)};</script>
<script>${shim}</script>
</head>
<body>
<div id="dash-root">
${pagina}
</div>
<script>dash._rodar();</script>
</body>
</html>
`
fs.writeFileSync(path.join(dir, 'dashboard.html'), html)
console.log('docs/dashboard/dashboard.html gerado')
