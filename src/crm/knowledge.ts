// Base de conhecimento do Copiloto: produtos (de qualquer tipo) e respostas para objeções.
// Guardada em data/knowledge.json; entra no prompt como dado confiável do negócio.

export type KnowledgeProduct = {
  id: string;
  name: string;
  type: string;
  description: string;
  price: string;
  conditions: string;
  details: string;
  audience: string;
  differentials: string;
  objections: string;
  active: boolean;
};

export type KnowledgeBase = { types: string[]; products: KnowledgeProduct[]; notes: string };

export const EMPTY_KNOWLEDGE: KnowledgeBase = { types: ['Curso', 'Serviço', 'Produto'], products: [], notes: '' };

const MAX_PRODUCTS = 500;
const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function normalizeKnowledge(input: any): KnowledgeBase {
  const types = Array.isArray(input?.types)
    ? [...new Set(input.types.map((t: unknown) => str(t, 60)).filter(Boolean) as string[])].slice(0, 50)
    : [...EMPTY_KNOWLEDGE.types];
  const products: KnowledgeProduct[] = (Array.isArray(input?.products) ? input.products : [])
    .slice(0, MAX_PRODUCTS)
    .map((p: any, index: number) => ({
      id: str(p?.id, 80) || `p-${Date.now().toString(36)}-${index}`,
      name: str(p?.name, 160),
      type: str(p?.type, 60),
      description: str(p?.description, 3000),
      price: str(p?.price, 300),
      conditions: str(p?.conditions, 1500),
      details: str(p?.details, 1500),
      audience: str(p?.audience, 800),
      differentials: str(p?.differentials, 2000),
      objections: str(p?.objections, 4000),
      active: p?.active !== false
    }))
    .filter((p: KnowledgeProduct) => p.name);
  for (const product of products) if (product.type && !types.includes(product.type)) types.push(product.type);
  return { types, products, notes: str(input?.notes, 6000) };
}

/** Texto que vai para o prompt do Copiloto. Limitado para não estourar o contexto do modelo. */
export function knowledgeForPrompt(base: KnowledgeBase, maxChars = 20000): string {
  const parts: string[] = [];
  if (base.notes) parts.push(`Informações gerais: ${base.notes}`);
  for (const p of base.products.filter(item => item.active)) {
    const lines = [`PRODUTO: ${p.name}${p.type ? ` (tipo: ${p.type})` : ''}`];
    if (p.description) lines.push(`Descrição: ${p.description}`);
    if (p.price) lines.push(`Preço: ${p.price}`);
    if (p.conditions) lines.push(`Condições de pagamento: ${p.conditions}`);
    if (p.details) lines.push(`Detalhes (duração, carga horária, formato, local): ${p.details}`);
    if (p.audience) lines.push(`Público: ${p.audience}`);
    if (p.differentials) lines.push(`Diferenciais: ${p.differentials}`);
    if (p.objections) lines.push(`Objeções e respostas: ${p.objections}`);
    parts.push(lines.join('\n'));
  }
  const text = parts.join('\n\n');
  return text.length > maxChars ? text.slice(0, maxChars) + '\n[...base resumida por tamanho]' : text;
}
