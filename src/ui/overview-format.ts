// Formatação usada na Visão geral (OverviewPage.tsx). Funções puras, testadas em tests/visao-geral.test.mjs.

/** 558599588763 → (85) 99958-8763. Números fora do padrão brasileiro ficam como vieram. */
export function formatPhone(raw: string) {
  const digits = (raw || '').replace(/\D/g, '');
  const local = digits.length >= 12 && digits.startsWith('55') ? digits.slice(2) : digits;
  if (local.length === 11) return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  if (local.length === 10) return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  return raw;
}

/** Tira a marcação do WhatsApp (*negrito*, _itálico_, ~riscado~) da prévia, que aparecia crua. */
export function plainPreview(text: string) {
  return (text || '').replace(/([*_~])([^*_~\n]+)\1/g, '$2').replace(/\s+/g, ' ').trim();
}
