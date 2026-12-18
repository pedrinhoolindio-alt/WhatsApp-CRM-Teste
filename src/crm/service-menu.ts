// Menu de atendimento automático: vai junto com a boas-vindas quando um cliente abre um novo
// atendimento e responde às opções numeradas enquanto ninguém assumiu a conversa.
// Configuração em data/service-menu.json (Configurações > Menu de atendimento).

export type ServiceMenuOption = { key: string; label: string; reply: string; handoff: boolean };
export type ServiceMenu = {
  enabled: boolean; intro: string; options: ServiceMenuOption[]; footer: string; fallback: string;
  /** Depois do menu, a IA de pré-atendimento (SDR) conversa com o cliente até passar para humano. */
  aiSdr: boolean;
};

export const EMPTY_MENU: ServiceMenu = {
  enabled: false,
  intro: 'Como posso te ajudar? Responda com o número da opção:',
  options: [],
  footer: 'Digite 0 para ver o menu de novo.',
  fallback: 'Não encontrei essa opção. Responda só com o número.',
  aiSdr: false
};

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function normalizeMenu(input: any): ServiceMenu {
  const seen = new Set<string>();
  const options: ServiceMenuOption[] = (Array.isArray(input?.options) ? input.options : [])
    .slice(0, 9)
    .map((o: any, index: number) => ({ key: String(index + 1), label: str(o?.label, 80), reply: str(o?.reply, 1500), handoff: o?.handoff === true }))
    .filter((o: ServiceMenuOption) => o.label && (o.reply || o.handoff) && !seen.has(o.label) && seen.add(o.label));
  options.forEach((o, i) => { o.key = String(i + 1); });
  return {
    enabled: input?.enabled === true && options.length > 0,
    intro: str(input?.intro, 300) || EMPTY_MENU.intro,
    options,
    footer: str(input?.footer, 300),
    fallback: str(input?.fallback, 300) || EMPTY_MENU.fallback,
    aiSdr: input?.aiSdr === true
  };
}

/** Texto do menu como o cliente recebe no WhatsApp. */
export function menuText(menu: ServiceMenu): string {
  return [menu.intro, ...menu.options.map(o => `*${o.key}* - ${o.label}`)].join('\n');
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Qual opção o cliente escolheu: "2", "2.", "opção 2" ou o nome exato da opção. 'menu' para 0/menu. */
export function matchMenuOption(menu: ServiceMenu, text: string): ServiceMenuOption | 'menu' | null {
  const clean = fold(text);
  if (!clean) return null;
  const number = clean.match(/^(?:opcao |op |numero |n )?(\d{1,2})$/);
  if (number) {
    if (number[1] === '0') return 'menu';
    return menu.options.find(o => o.key === String(Number(number[1]))) ?? null;
  }
  if (clean === 'menu' || clean === 'voltar') return 'menu';
  return menu.options.find(o => fold(o.label) === clean) ?? null;
}

export type MenuSession = { startedAt: string; skipNext: boolean; replies: number; fallbacks: number; done: boolean; aiReplies: number;
  /** Última opção do menu escolhida (ex.: "Pós-graduação"): vai para a IA como assunto da conversa. */
  topic?: string };
/** ai = a mensagem não é opção do menu e a IA de pré-atendimento deve responder. */
export type MenuDecision = { send: string | null; done: boolean; ai?: boolean };

/** Máximo de respostas automáticas por atendimento, para o robô nunca virar conversa sem fim. */
export const MAX_MENU_REPLIES = 8;

/**
 * Decide a resposta automática para uma mensagem do cliente. Texto livre que não é opção recebe
 * a ajuda uma vez só; depois o menu fica quieto e a mensagem espera o atendente.
 */
export function decideMenuReply(menu: ServiceMenu, session: MenuSession, text: string): MenuDecision {
  if (!menu.enabled || session.done || session.replies >= MAX_MENU_REPLIES) return { send: null, done: true };
  const choice = matchMenuOption(menu, text);
  if (choice === 'menu') { session.replies++; return { send: menuText(menu), done: false }; }
  if (!choice && menu.aiSdr) return { send: null, done: false, ai: true };
  if (!choice) {
    if (session.fallbacks >= 1) return { send: null, done: false };
    session.fallbacks++; session.replies++;
    return { send: `${menu.fallback}\n\n${menuText(menu)}`, done: false };
  }
  session.replies++;
  if (!choice.handoff) session.topic = choice.label;
  if (choice.handoff) { session.done = true; return { send: choice.reply || null, done: true }; }
  return { send: [choice.reply, menu.footer].filter(Boolean).join('\n\n'), done: false };
}
