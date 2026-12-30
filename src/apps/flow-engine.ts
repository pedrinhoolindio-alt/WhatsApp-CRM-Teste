// Motor conversacional Multi-App no WhatsApp:
// Conduz automaticamente pedido de teste (3 dias + 1 vídeo narrado) com validação de WhatsApp real + OTP de e-mail,
// assinatura de planos (P1 R$ 29,90 / P2 R$ 49,90 / P3 R$ 69,90), compra de créditos de revenda por plano (P1/P2/P3)
// com aceite obrigatório da Política de Uso v1.0 (ACEITO), trava de mensalidade ativa e bloqueio de clientes de revendedores.
import fs from 'node:fs';
import path from 'node:path';
import type { AppRegistry } from './registry.js';
import { AppConnectorError, type AppCatalog, type AppClientRecord, type AppPixCharge, type PlanCode } from './types.js';

export const RESELLER_POLICY_VERSION = '1.0';
// Usados só se o catálogo do Studio não informar; quem recusa de verdade é o banco do Studio.
export const MIN_CREDIT_PURCHASE = 10;
export const CREDIT_VALIDITY_DAYS = 90;

export type FlowProfile = 'novo' | 'cliente' | 'parceiro' | 'play';

export type FlowStep =
  | 'menu_principal'
  | 'conhecer_studio'
  | 'menu_parceiro'
  | 'menu_play'
  | 'pedir_nome'
  | 'pedir_email'
  | 'pedir_otp'
  | 'menu_cliente'
  | 'escolher_plano'
  | 'aceitar_politica_revenda'
  | 'escolher_plano_credito'
  | 'escolher_creditos';

export type FlowSession = {
  appId: string;
  step: FlowStep;
  phone: string;
  updatedAt: number;
  profile?: FlowProfile;
  protocol?: string;
  contactName?: string;
  name?: string;
  email?: string;
  clientId?: string;
  clientName?: string;
  clientStatus?: string;
  clientCredits?: number;
  clientExpiry?: string | null;
  jaTestou?: boolean;
  allowedResellerPlans?: PlanCode[];
  selectedCreditPlan?: PlanCode;
  creditOffer?: CreditOffer;
  isReseller?: boolean;
  mensalidadeEmDia?: boolean;
  politicaAceita?: boolean;
  invalidAttempts?: number;
};

export type ResellerPolicyAcceptanceRecord = {
  appId: string;
  clientId: string;
  clientName: string;
  phone: string;
  conversationId: string;
  version: string;
  acceptedAt: string;
};

export type SendTextFn = (input: { conversationId: string; phone: string; text: string }) => Promise<boolean>;

export type AppFlowEngineDeps = {
  enabled: boolean;
  registry: AppRegistry;
  stateFile: string;
  policyLogFile?: string;
  sendText: SendTextFn;
  isBotPaused?: (conversationId: string) => boolean;
  onHumanHandoff?: (info: { conversationId: string; phone: string; reason: string }) => void | Promise<void>;
  sessionTtlMs?: number;
  now?: () => number;
};

const ESCAPE_WORDS = new Set(['sair', 'cancelar', 'parar', 'atendente', 'humano']);
const HUMAN_HANDOFF_WORDS = new Set(['atendente', 'humano', '0']);
const SUBMENU_STEPS = new Set<FlowStep>(['conhecer_studio', 'menu_parceiro', 'menu_play']);
const MAX_INVALID_ATTEMPTS = 2;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type CreditOffer = { prices: Partial<Record<PlanCode, number>>; min: number; days: number };

const CREDIT_PLAN_INFO: Record<PlanCode, { num: string; rotulo: string }> = {
  imagem: { num: '1', rotulo: 'P1 · Imagem' },
  video: { num: '2', rotulo: 'P2 · Vídeo' },
  narracao: { num: '3', rotulo: 'P3 · Narração' }
};

// O preço mora só no Studio: mudou lá, muda aqui sem publicar o CRM de novo.
function creditOfferFrom(catalog: AppCatalog, allowed: PlanCode[]): CreditOffer {
  const prices: Partial<Record<PlanCode, number>> = {};
  for (const plan of allowed) {
    const cents = Number(catalog.precos_creditos_centavos?.[plan]);
    if (Number.isInteger(cents) && cents > 0) prices[plan] = cents;
  }
  return {
    prices,
    min: Number(catalog.creditos_minimo_compra) || MIN_CREDIT_PURCHASE,
    days: Number(catalog.creditos_validade_dias) || CREDIT_VALIDITY_DAYS
  };
}

const creditPlansIn = (offer: CreditOffer): PlanCode[] =>
  (['imagem', 'video', 'narracao'] as const).filter((plan) => offer.prices[plan]);

const creditPriceText = (offer: CreditOffer, plan: PlanCode): string => `${formatMoneyBr(offer.prices[plan] ?? 0)}/crédito`;

function creditAmountText(offer: CreditOffer, plan: PlanCode): string {
  const examples = [...new Set([offer.min, 20, 30, 50])].filter((n) => n >= offer.min).map((n) => `*${n}*`).join(', ');
  return `🪙 *Créditos ${CREDIT_PLAN_INFO[plan].rotulo} (${creditPriceText(offer, plan)})* — 1 crédito = 1 cliente/mês (compra mínima de *${offer.min} créditos*, validade de ${offer.days} dias, sem reembolso).\n\nQuantos créditos você quer comprar agora? (Ex.: ${examples})`;
}

function formatDateBr(iso: string | null | undefined): string {
  if (!iso) return 'sem vencimento';
  return new Date(iso).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    timeZone: 'America/Fortaleza'
  });
}

function formatMoneyBr(centavos: number): string {
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function normalizeInput(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function formatPixMessage(appName: string, pix: AppPixCharge): string {
  const linhas = [
    `💳 *PIX gerado — ${appName}*`,
    `*Item:* ${pix.descricao}`,
    `*Valor:* ${formatMoneyBr(pix.valor_centavos)}`,
    '',
    'Copie o código *PIX Copia e Cola* abaixo e pague no aplicativo do seu banco:'
  ];
  if (pix.pix_copia_cola) {
    linhas.push('', pix.pix_copia_cola);
  } else if (pix.ticket_url) {
    linhas.push('', pix.ticket_url);
  }
  linhas.push('', 'O PIX vale por 24 horas. Assim que for confirmado pelo Mercado Pago, seu acesso libera automaticamente e eu te aviso aqui! ✅ _(Se já pagou e quiser conferir na hora, digite *já paguei*.)_');
  return linhas.join('\n');
}

export function resellerPolicyMessage(version = RESELLER_POLICY_VERSION): string {
  return [
    `📜 *Política de Uso — Revendedores Quasar IA (v${version})*`,
    '',
    'Olá! Para ativar sua revenda Quasar IA, confirme que leu e aceita a Política de Uso de Revendedores:',
    '• Mensalidade em dia habilita compra de tokens, vendas e cadastros (vencida bloqueia vendas automaticamente);',
    '• Somente a Quasar IA cadastra revendedores e tokens são intransferíveis;',
    '• Compra mínima de 10 tokens por pedido, validade de 90 dias e sem devolução nem reembolso;',
    '• Crédito só ativa cliente real validado; proibido auto-uso, duplicidade ou spam no WhatsApp;',
    '• Chargeback/fraude cancela créditos e ativações correspondentes; a carteira pertence à Quasar IA.',
    '',
    'Responda *ACEITO* para registrar o seu aceite e continuar (ou *sair* para cancelar).'
  ].join('\n');
}

function planMenuText(appName: string): string {
  return [
    `Escolha o plano do *${appName}* (mensalidade via PIX Mercado Pago):`,
    '',
    '*1* — *P1 · Imagem* (banners estáticos) — *R$ 29,90/mês*',
    '*2* — *P2 · Vídeo* (banners com animação) — *R$ 49,90/mês*',
    '*3* — *P3 · Narração* (banners com animação e narração) — *R$ 69,90/mês*',
    '',
    'Digite *1*, *2* ou *3* (ou *sair* para encerrar).'
  ].join('\n');
}

function creditPlanMenuText(appName: string, offer: CreditOffer): string {
  const linhas = [
    `Escolha o tipo de crédito de revenda do *${appName}* (1 crédito = 1 cliente/mês, sem reembolso):`,
    ''
  ];
  for (const plan of creditPlansIn(offer)) {
    const info = CREDIT_PLAN_INFO[plan];
    linhas.push(`*${info.num}* — *${info.rotulo}* — *${creditPriceText(offer, plan)}*`);
  }
  linhas.push('', 'Digite o número da opção desejada (ou *sair* para encerrar).');
  return linhas.join('\n');
}

function clientMenuText(appName: string, nome: string, resumoStatus: string, isReseller: boolean): string {
  const linhas = [
    `Olá, *${nome}*! Aqui está a situação da sua conta no *${appName}*:`,
    `📌 ${resumoStatus}`,
    '',
    'Como posso ajudar agora?',
    '*1* — Assinar ou renovar plano (P1 R$ 29,90 · P2 R$ 49,90 · P3 R$ 69,90)'
  ];
  if (isReseller) {
    linhas.push('*2* — Comprar créditos de revenda (tokens por plano)');
  }
  linhas.push('*3* — Gerar novo link de acesso', '*0* — Falar com atendente');
  return linhas.join('\n');
}

function extractFirstName(raw?: string | null): string | null {
  const clean = String(raw ?? '').trim();
  if (!clean) return null;
  if (/^[\d\s+\-()]+$/.test(clean)) return null;
  const first = clean.split(/\s+/)[0]?.replace(/[^a-zA-ZÀ-ÿ'-]/g, '') ?? '';
  return first.length >= 2 ? first : null;
}

function mainMenuText(firstName: string | null, protocol: string): string {
  const greeting = firstName
    ? `Olá, ${firstName}! Como posso te ajudar?`
    : 'Olá! Como posso te ajudar?';
  return [
    greeting,
    '1 Quero conhecer o Quasar Studio',
    '2 Quero fazer teste grátis',
    '3 Parceiro Quasar',
    '4 Quasar Play (streaming)',
    'Responda com o número da opção.',
    `Protocolo: ${protocol}`
  ].join('\n');
}

function knowStudioText(): string {
  return [
    'O Quasar Studio cria banners em imagem, vídeo animado e vídeo com narração em segundos.',
    '',
    'Planos mensais (Mercado Pago):',
    '• P1 Imagem: R$ 29,90/mês',
    '• P2 Vídeo: R$ 49,90/mês',
    '• P3 Narração: R$ 69,90/mês',
    '',
    'Quer fazer o teste grátis de 3 dias (com 1 vídeo narrado)?',
    '1 Quero fazer teste grátis',
    '2 Falar com um atendente',
    '0 Voltar ao menu'
  ].join('\n');
}

function partnerMenuText(): string {
  return [
    'Parceiro Quasar — como posso te ajudar?',
    '1 Comprar créditos',
    '2 Cadastrar cliente',
    '3 Ver meu saldo',
    '4 Regras da revenda',
    'Responda com o número da opção (ou 0 para voltar).'
  ].join('\n');
}

function partnerRulesText(): string {
  return [
    `Regras da revenda Quasar IA (v${RESELLER_POLICY_VERSION}):`,
    '• Somente a Quasar IA cadastra parceiros;',
    '• Mensalidade em dia habilita compra de créditos e novos cadastros;',
    '• Compra mínima de 10 créditos por pedido, validade de 90 dias, sem reembolso;',
    '• Créditos são intransferíveis e ativam apenas cliente real validado.',
    '',
    'Digite 1 para comprar créditos, 0 para voltar ao menu ou atendente para falar com a equipe.'
  ].join('\n');
}

function quasarPlayMenuText(): string {
  return [
    'Quasar Play (streaming) — como posso te ajudar?',
    '1 Conhecer',
    '2 Assinar',
    '3 Renovar assinatura',
    '4 Suporte',
    'Responda com o número da opção (ou 0 para voltar).'
  ].join('\n');
}

function isMensalidadeActive(c: AppClientRecord): boolean {
  if (typeof c.mensalidade_em_dia === 'boolean') return c.mensalidade_em_dia;
  return c.ativo && c.plano !== 'teste' && c.situacao === 'ativo';
}

function allowedPlansOf(c: AppClientRecord): PlanCode[] {
  const valid = (Array.isArray(c.planos_revenda) ? c.planos_revenda : []).filter(
    (p): p is PlanCode => p === 'imagem' || p === 'video' || p === 'narracao'
  );
  return valid.length ? valid : ['imagem'];
}

export class AppFlowEngine {
  private readonly enabled: boolean;
  private readonly registry: AppRegistry;
  private readonly stateFile: string;
  private readonly policyLogFile: string;
  private readonly sendText: SendTextFn;
  private readonly isBotPaused?: (conversationId: string) => boolean;
  private readonly onHumanHandoff?: (info: { conversationId: string; phone: string; reason: string }) => void | Promise<void>;
  private readonly sessionTtlMs: number;
  private readonly now: () => number;
  private readonly sessions = new Map<string, FlowSession>();
  private protocolSeq = 0;

  constructor(deps: AppFlowEngineDeps) {
    this.enabled = deps.enabled;
    this.registry = deps.registry;
    this.stateFile = deps.stateFile;
    this.policyLogFile = deps.policyLogFile ?? path.join(path.dirname(deps.stateFile), 'reseller-policy-acceptances.json');
    this.sendText = deps.sendText;
    this.isBotPaused = deps.isBotPaused;
    this.onHumanHandoff = deps.onHumanHandoff;
    this.sessionTtlMs = deps.sessionTtlMs ?? 30 * 60_000;
    this.now = deps.now ?? (() => Date.now());
    this.load();
  }

  private nextProtocol(): string {
    this.protocolSeq += 1;
    const year = new Date(this.now()).getUTCFullYear();
    return `${year}-${String(this.protocolSeq).padStart(6, '0')}`;
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Record<string, unknown>;
      const cutoff = this.now() - this.sessionTtlMs;
      if (typeof raw?.__protocolSeq === 'number' && Number.isFinite(raw.__protocolSeq)) {
        this.protocolSeq = Math.max(0, Math.floor(raw.__protocolSeq));
      }
      const source = (raw && typeof raw.sessions === 'object' && raw.sessions !== null && !Array.isArray(raw.sessions))
        ? raw.sessions as Record<string, FlowSession>
        : raw as Record<string, FlowSession>;
      for (const [key, session] of Object.entries(source || {})) {
        if (key === '__protocolSeq') continue;
        if (session && typeof session.updatedAt === 'number' && session.updatedAt >= cutoff) {
          this.sessions.set(key, session);
        }
      }
    } catch {
      // Estado volátil de conversa: se estiver corrompido, recomeça limpo.
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      const obj: Record<string, unknown> = {
        __protocolSeq: this.protocolSeq,
        ...Object.fromEntries(this.sessions.entries())
      };
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      console.error('[CRM][apps] Falha ao persistir estado de fluxo:', err);
    }
  }

  private appendPolicyAcceptance(record: ResellerPolicyAcceptanceRecord): void {
    try {
      fs.mkdirSync(path.dirname(this.policyLogFile), { recursive: true, mode: 0o700 });
      let list: ResellerPolicyAcceptanceRecord[] = [];
      if (fs.existsSync(this.policyLogFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.policyLogFile, 'utf8'));
        if (Array.isArray(parsed)) list = parsed;
      }
      list.push(record);
      const tmp = `${this.policyLogFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.policyLogFile);
    } catch (err) {
      console.error('[CRM][apps] Falha ao registrar aceite local da política:', err);
    }
  }

  private getActiveSession(conversationId: string): FlowSession | undefined {
    const session = this.sessions.get(conversationId);
    if (!session) return undefined;
    if (this.now() - session.updatedAt > this.sessionTtlMs) {
      this.sessions.delete(conversationId);
      this.persist();
      return undefined;
    }
    return session;
  }

  private setSession(conversationId: string, session: FlowSession): void {
    this.sessions.set(conversationId, { ...session, updatedAt: this.now() });
    this.persist();
  }

  private clearSession(conversationId: string): void {
    if (this.sessions.delete(conversationId)) this.persist();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private async handoffToHuman(
    conversationId: string,
    phone: string,
    reason: string,
    replyText: string
  ): Promise<void> {
    this.clearSession(conversationId);
    await this.onHumanHandoff?.({ conversationId, phone, reason });
    await this.sendText({ conversationId, phone, text: replyText });
  }

  private async handleInvalidOption(
    conversationId: string,
    session: FlowSession,
    retryText: string
  ): Promise<void> {
    const attempts = (session.invalidAttempts ?? 0) + 1;
    if (attempts >= MAX_INVALID_ATTEMPTS) {
      await this.handoffToHuman(
        conversationId,
        session.phone,
        `Fluxo travado em ${session.step}`,
        'Não consegui entender sua opção. Já chamei um atendente humano para continuar seu atendimento por aqui.'
      );
      return;
    }
    this.setSession(conversationId, { ...session, invalidAttempts: attempts });
    await this.sendText({ conversationId, phone: session.phone, text: retryText });
  }

  async handleIncomingText(input: {
    conversationId: string;
    phone: string;
    text: string;
    contactName?: string;
  }): Promise<{ handled: boolean }> {
    if (!this.enabled) return { handled: false };
    if (this.isBotPaused?.(input.conversationId)) return { handled: false };
    const cleanText = input.text.trim();
    if (!cleanText) return { handled: false };

    const active = this.getActiveSession(input.conversationId);
    const norm = normalizeInput(cleanText);

    const isEscape = Boolean(
      active && (ESCAPE_WORDS.has(norm) || (norm === '0' && !SUBMENU_STEPS.has(active.step)))
    );
    if (isEscape) {
      this.clearSession(input.conversationId);
      if (HUMAN_HANDOFF_WORDS.has(norm)) {
        await this.onHumanHandoff?.({
          conversationId: input.conversationId,
          phone: input.phone,
          reason: 'Cliente solicitou atendimento humano'
        });
      }
      await this.sendText({
        conversationId: input.conversationId,
        phone: input.phone,
        text: HUMAN_HANDOFF_WORDS.has(norm)
          ? 'Tudo certo! Encerrei o atendimento automático por aqui e chamei um atendente humano. Pode escrever sua dúvida que já te respondemos.'
          : 'Tudo certo! Encerrei o atendimento automático por aqui. Se precisar, é só mandar *Quasar* de novo.'
      });
      return { handled: true };
    }

    if (!active) {
      const connector = this.registry.matchTrigger(cleanText);
      if (!connector) return { handled: false };
      return { handled: await this.startFlow(connector.id, input.conversationId, input.phone, norm, input.contactName) };
    }

    const connector = this.registry.get(active.appId);
    if (!connector || !connector.isConfigured()) {
      this.clearSession(input.conversationId);
      return { handled: false };
    }

    try {
      await this.advanceFlow(connector.id, active, input.conversationId, cleanText, norm);
    } catch (err) {
      const msg = err instanceof AppConnectorError
        ? err.message
        : 'Tive uma instabilidade ao falar com o servidor agora. Tente novamente em instantes ou digite *atendente*.';
      await this.sendText({ conversationId: input.conversationId, phone: input.phone, text: msg });
    }
    return { handled: true };
  }

  private async enterCreditPurchaseFlow(
    appId: string,
    appName: string,
    conversationId: string,
    phone: string,
    c: {
      id: string;
      nome: string;
      isReseller: boolean;
      mensalidadeEmDia: boolean;
      politicaAceita: boolean;
      allowedPlans: PlanCode[];
    }
  ): Promise<void> {
    // Regra 1: Somente revendedores cadastrados diretamente pelo Pedro podem comprar tokens
    if (!c.isReseller) {
      this.clearSession(conversationId);
      await this.sendText({
        conversationId,
        phone,
        text: 'A compra de créditos de revenda é exclusiva para revendedores cadastrados diretamente pela *Quasar IA* (nenhum revendedor pode cadastrar outro). Se quiser se tornar revendedor, responda *atendente* para falar com nossa equipe!'
      });
      return;
    }

    // Regra 2: Mensalidade em dia habilita a compra de tokens; atrasou, trava
    if (!c.mensalidadeEmDia) {
      this.setSession(conversationId, {
        appId,
        step: 'escolher_plano',
        phone,
        clientId: c.id,
        clientName: c.nome,
        isReseller: true,
        mensalidadeEmDia: false,
        politicaAceita: c.politicaAceita,
        allowedResellerPlans: c.allowedPlans,
        updatedAt: this.now()
      });
      await this.sendText({
        conversationId,
        phone,
        text: [
          '🔒 Sua mensalidade pessoal precisa estar em dia para liberar a compra de créditos de revenda.',
          'Seus clientes já ativos continuam funcionando normalmente, e assim que você renovar sua mensalidade, a loja de créditos reabre automaticamente!',
          '',
          planMenuText(appName)
        ].join('\n')
      });
      return;
    }

    // Regra 3: Exige aceite registrado da Política de Uso v1.0 antes de liberar compra de tokens
    if (!c.politicaAceita) {
      this.setSession(conversationId, {
        appId,
        step: 'aceitar_politica_revenda',
        phone,
        clientId: c.id,
        clientName: c.nome,
        isReseller: true,
        mensalidadeEmDia: true,
        politicaAceita: false,
        allowedResellerPlans: c.allowedPlans,
        updatedAt: this.now()
      });
      await this.sendText({
        conversationId,
        phone,
        text: resellerPolicyMessage(RESELLER_POLICY_VERSION)
      });
      return;
    }

    // Regra 4: Créditos por plano (padrão só P1; P2/P3 se Pedro liberou), com o preço que está no Studio agora
    const offer = creditOfferFrom(await this.registry.get(appId)!.getCatalog(), c.allowedPlans);
    const plans = creditPlansIn(offer);
    if (!plans.length) {
      this.clearSession(conversationId);
      await this.sendText({
        conversationId,
        phone,
        text: 'A compra de créditos de revenda ainda não está aberta. Assim que abrir, é só mandar *Créditos Quasar* aqui.'
      });
      return;
    }
    const session: FlowSession = {
      appId,
      step: plans.length > 1 ? 'escolher_plano_credito' : 'escolher_creditos',
      phone,
      clientId: c.id,
      clientName: c.nome,
      isReseller: true,
      mensalidadeEmDia: true,
      politicaAceita: true,
      allowedResellerPlans: c.allowedPlans,
      creditOffer: offer,
      updatedAt: this.now()
    };
    if (plans.length > 1) {
      this.setSession(conversationId, session);
      await this.sendText({ conversationId, phone, text: creditPlanMenuText(appName, offer) });
      return;
    }
    this.setSession(conversationId, { ...session, selectedCreditPlan: plans[0] });
    await this.sendText({ conversationId, phone, text: creditAmountText(offer, plans[0]) });
  }

  private async enterTrialOrClientOption(
    appId: string,
    appName: string,
    conversationId: string,
    session: FlowSession
  ): Promise<void> {
    if (session.clientId) {
      this.setSession(conversationId, { ...session, step: 'menu_cliente', invalidAttempts: 0 });
      await this.sendText({
        conversationId,
        phone: session.phone,
        text: clientMenuText(
          appName,
          session.clientName || 'Cliente',
          session.clientStatus || 'Conta cadastrada',
          Boolean(session.isReseller)
        )
      });
      return;
    }

    if (session.jaTestou) {
      await this.handoffToHuman(
        conversationId,
        session.phone,
        'Lead já utilizou teste grátis e pediu novo teste',
        `Este número de WhatsApp já utilizou o teste grátis de 3 dias do *${appName}*.\n\nJá chamei um atendente para ativar seu plano (P1 R$ 29,90 · P2 R$ 49,90 · P3 R$ 69,90)!`
      );
      return;
    }

    this.setSession(conversationId, { ...session, step: 'pedir_nome', invalidAttempts: 0 });
    await this.sendText({
      conversationId,
      phone: session.phone,
      text: [
        `Vamos liberar o seu *teste grátis de 3 dias* no *${appName}* (com todas as ferramentas + *1 vídeo com narração*).`,
        '',
        'Seu telefone já foi confirmado por este WhatsApp. Para começar, digite o seu *nome completo*:'
      ].join('\n')
    });
  }

  private async startFlow(
    appId: string,
    conversationId: string,
    phone: string,
    normTrigger: string,
    contactName?: string
  ): Promise<boolean> {
    const connector = this.registry.get(appId);
    if (!connector) return false;
    // "Já paguei" sozinho pode ser de qualquer assunto. Só responde a quem tem cadastro direto e cobrança no Studio;
    // para os outros fica quieto, e a conversa segue com o atendente.
    const paidOnly = normTrigger.includes('ja paguei') && !normTrigger.includes('quasar');

    let lookup;
    try {
      lookup = await connector.lookupClient({ phone });
    } catch (err) {
      if (paidOnly) return false;
      const msg = err instanceof AppConnectorError ? err.message : 'Não consegui consultar seu cadastro agora. Tente novamente em instantes.';
      await this.sendText({ conversationId, phone, text: msg });
      return true;
    }

    if (paidOnly && !(lookup.encontrado && lookup.cliente?.eh_direto)) return false;

    // Regra absoluta: clientes de revendedores são cobrados e atendidos exclusivamente pelo revendedor deles.
    if (lookup.encontrado && lookup.cliente && !lookup.cliente.eh_direto) {
      const rev = lookup.cliente.revendedor_pai ? ` (*${lookup.cliente.revendedor_pai}*)` : '';
      await this.sendText({
        conversationId,
        phone,
        text: `Olá, *${lookup.cliente.nome}*! O seu acesso ao *${connector.name}* é administrado diretamente pelo seu revendedor${rev}. Para planos, renovação ou suporte de acesso, fale diretamente com ele.`
      });
      return true;
    }

    const c = lookup.encontrado && lookup.cliente ? lookup.cliente : undefined;
    const isReseller = Boolean(c?.revendedor && c.eh_direto);
    const mensalidadeEmDia = c ? isMensalidadeActive(c) : false;
    const politicaAceita = c?.politica_aceita === true;
    const allowedPlans = c ? allowedPlansOf(c) : ['imagem'] as PlanCode[];
    const statusTexto = c
      ? (c.situacao === 'bloqueado'
        ? 'Acesso pausado'
        : c.situacao === 'vencido'
          ? (c.plano === 'teste' ? 'Teste de 3 dias encerrado' : `Plano vencido em ${formatDateBr(c.vence_em)}`)
          : c.situacao === 'teste'
            ? `Em teste grátis até ${formatDateBr(c.vence_em)} (${c.teste_videos > 0 ? 'vídeo narrado já usado' : '1 vídeo narrado disponível'})`
            : `Plano *${c.plano}* ativo até ${formatDateBr(c.vence_em)}${c.revendedor ? ` · Saldo: ${c.creditos} créditos` : ''}`)
      : undefined;

    if (c && normTrigger.includes('ja paguei')) {
      try {
        const check = await connector.checkAlreadyPaid(c.id);
        if (paidOnly && check.situacao === 'nenhuma') return false;
        const reply = check.situacao === 'paga'
          ? `✅ Pagamento confirmado no *${connector.name}*! Seu acesso já está liberado${check.vence_em ? ` até *${formatDateBr(check.vence_em)}*` : ''}.`
          : check.situacao === 'aberta'
            ? '⏳ Conferi agora no Mercado Pago e o PIX ainda aparece pendente. Assim que compensar, seu acesso é liberado automaticamente e eu te aviso aqui!'
            : check.situacao === 'conferir'
              ? '🔍 Recebemos seu aviso e o pagamento está em conferência manual pela nossa equipe. Já vamos te dar retorno por aqui!'
              : check.situacao === 'vencida' || check.situacao === 'cancelada'
                ? '⚠️ O último PIX venceu ou foi cancelado. Mande *Assinar Quasar* ou *Revenda Quasar* para gerar um PIX novo na hora.'
                : 'Não encontrei nenhuma cobrança PIX aberta para o seu cadastro. Mande *Quasar* para ver as opções.';
        await this.sendText({ conversationId, phone, text: reply });
      } catch (err) {
        const msg = err instanceof AppConnectorError ? err.message : 'Não consegui consultar o Mercado Pago agora. Tente novamente em 1 minuto.';
        await this.sendText({ conversationId, phone, text: msg });
      }
      return true;
    }

    const protocol = this.nextProtocol();
    const resolvedName = extractFirstName(c?.nome) ?? extractFirstName(contactName);
    const profile: FlowProfile = normTrigger.includes('quasar play')
      ? 'play'
      : isReseller
        ? 'parceiro'
        : c
          ? 'cliente'
          : 'novo';

    const baseSession: FlowSession = {
      appId,
      step: 'menu_principal',
      phone,
      updatedAt: this.now(),
      profile,
      protocol,
      contactName: resolvedName ?? undefined,
      clientId: c?.id,
      clientName: c?.nome,
      clientStatus: statusTexto,
      clientCredits: c?.creditos,
      clientExpiry: c?.vence_em ?? null,
      jaTestou: Boolean(lookup.ja_testou),
      isReseller,
      mensalidadeEmDia,
      politicaAceita,
      allowedResellerPlans: allowedPlans,
      invalidAttempts: 0
    };

    // Atalho direto: Quasar Play (streaming)
    if (normTrigger.includes('quasar play')) {
      this.setSession(conversationId, { ...baseSession, step: 'menu_play', profile: 'play' });
      await this.sendText({ conversationId, phone, text: quasarPlayMenuText() });
      return true;
    }

    // Atalho direto: Parceiro Quasar
    if (normTrigger.includes('parceiro quasar')) {
      this.setSession(conversationId, { ...baseSession, step: 'menu_parceiro' });
      await this.sendText({ conversationId, phone, text: partnerMenuText() });
      return true;
    }

    // Atalho direto: compra de créditos de revenda
    if (c && (normTrigger.includes('revenda') || normTrigger.includes('credito'))) {
      await this.enterCreditPurchaseFlow(appId, connector.name, conversationId, phone, {
        id: c.id,
        nome: c.nome,
        isReseller,
        mensalidadeEmDia,
        politicaAceita,
        allowedPlans
      });
      return true;
    }

    // Atalho direto: assinar ou renovar plano (Mercado Pago)
    if (c && (normTrigger.includes('assinar') || normTrigger.includes('renovar'))) {
      this.setSession(conversationId, { ...baseSession, step: 'escolher_plano' });
      await this.sendText({ conversationId, phone, text: planMenuText(connector.name) });
      return true;
    }

    // Atalho direto: pedido explícito de teste grátis
    if (normTrigger.includes('teste') || normTrigger.includes('testar')) {
      await this.enterTrialOrClientOption(appId, connector.name, conversationId, baseSession);
      return true;
    }

    // Entrada padrão: Menu principal minimalista (adaptado do fluxo atual)
    this.setSession(conversationId, baseSession);
    await this.sendText({
      conversationId,
      phone,
      text: mainMenuText(resolvedName, protocol)
    });
    return true;
  }

  private async advanceFlow(
    appId: string,
    session: FlowSession,
    conversationId: string,
    cleanText: string,
    norm: string
  ): Promise<void> {
    const connector = this.registry.get(appId)!;

    if (session.step === 'menu_principal') {
      if (norm === '1' || norm.includes('conhecer')) {
        this.setSession(conversationId, { ...session, step: 'conhecer_studio', invalidAttempts: 0 });
        await this.sendText({ conversationId, phone: session.phone, text: knowStudioText() });
        return;
      }
      if (norm === '2' || norm.includes('teste')) {
        await this.enterTrialOrClientOption(appId, connector.name, conversationId, session);
        return;
      }
      if (norm === '3' || norm.includes('parceiro') || norm.includes('revend')) {
        this.setSession(conversationId, { ...session, step: 'menu_parceiro', invalidAttempts: 0 });
        await this.sendText({ conversationId, phone: session.phone, text: partnerMenuText() });
        return;
      }
      if (norm === '4' || norm.includes('play') || norm.includes('stream')) {
        this.setSession(conversationId, { ...session, step: 'menu_play', profile: 'play', invalidAttempts: 0 });
        await this.sendText({ conversationId, phone: session.phone, text: quasarPlayMenuText() });
        return;
      }
      await this.handleInvalidOption(
        conversationId,
        session,
        'Responda apenas com o número da opção: 1, 2, 3 ou 4 (ou digite atendente).'
      );
      return;
    }

    if (session.step === 'conhecer_studio') {
      if (norm === '0' || norm === 'voltar' || norm === 'menu') {
        const protocol = session.protocol ?? this.nextProtocol();
        this.setSession(conversationId, { ...session, step: 'menu_principal', protocol, invalidAttempts: 0 });
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: mainMenuText(session.contactName ?? extractFirstName(session.clientName), protocol)
        });
        return;
      }
      if (norm === '1' || norm === 'sim' || norm.includes('teste')) {
        await this.enterTrialOrClientOption(appId, connector.name, conversationId, session);
        return;
      }
      if (norm === '2' || norm.includes('atendente')) {
        await this.handoffToHuman(
          conversationId,
          session.phone,
          'Quasar Studio — conhecer com atendente',
          'Certo! Já chamei um atendente para tirar suas dúvidas sobre o Quasar Studio.'
        );
        return;
      }
      await this.handleInvalidOption(
        conversationId,
        session,
        'Digite 1 para fazer o teste grátis, 2 para falar com um atendente ou 0 para voltar ao menu.'
      );
      return;
    }

    if (session.step === 'menu_parceiro') {
      if (norm === '0' || norm === 'voltar' || norm === 'menu') {
        const protocol = session.protocol ?? this.nextProtocol();
        this.setSession(conversationId, { ...session, step: 'menu_principal', protocol, invalidAttempts: 0 });
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: mainMenuText(session.contactName ?? extractFirstName(session.clientName), protocol)
        });
        return;
      }
      if (norm === '1' || norm.includes('comprar') || norm.includes('credito')) {
        await this.enterCreditPurchaseFlow(appId, connector.name, conversationId, session.phone, {
          id: session.clientId || '',
          nome: session.clientName || session.contactName || 'Parceiro',
          isReseller: Boolean(session.isReseller && session.clientId),
          mensalidadeEmDia: Boolean(session.mensalidadeEmDia),
          politicaAceita: Boolean(session.politicaAceita),
          allowedPlans: session.allowedResellerPlans?.length ? session.allowedResellerPlans : ['imagem']
        });
        return;
      }
      if (norm === '2' || norm.includes('cadastrar') || norm.includes('cliente')) {
        if (!session.isReseller || !session.clientId) {
          this.clearSession(conversationId);
          await this.sendText({
            conversationId,
            phone: session.phone,
            text: 'O cadastro de clientes é exclusivo para parceiros cadastrados pela Quasar IA. Se quiser se tornar parceiro, digite atendente.'
          });
          return;
        }
        if (!session.mensalidadeEmDia) {
          this.setSession(conversationId, { ...session, step: 'escolher_plano', invalidAttempts: 0 });
          await this.sendText({
            conversationId,
            phone: session.phone,
            text: [
              'Sua mensalidade pessoal precisa estar em dia para cadastrar novos clientes.',
              '',
              planMenuText(connector.name)
            ].join('\n')
          });
          return;
        }
        const res = await connector.generateAccessLink(session.clientId);
        this.clearSession(conversationId);
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: `Para cadastrar um novo cliente usando seus créditos, acesse seu painel de parceiro por este link:\n${res.link_acesso}`
        });
        return;
      }
      if (norm === '3' || norm.includes('saldo')) {
        if (!session.isReseller || !session.clientId) {
          await this.sendText({
            conversationId,
            phone: session.phone,
            text: 'Este número não possui conta de parceiro ativa. Digite 0 para voltar ao menu ou atendente para falar com a equipe.'
          });
          return;
        }
        const plans = (session.allowedResellerPlans?.length ? session.allowedResellerPlans : (['imagem'] as PlanCode[]))
          .map((p) => CREDIT_PLAN_INFO[p].rotulo)
          .join(', ');
        const mensalidadeTexto = session.mensalidadeEmDia
          ? `em dia (até ${formatDateBr(session.clientExpiry)})`
          : 'vencida (regularize para liberar compras e cadastros)';
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: [
            `Saldo de créditos: *${session.clientCredits ?? 0}*`,
            `Mensalidade: ${mensalidadeTexto}`,
            `Créditos liberados: ${plans}`,
            '',
            'Digite 1 para comprar créditos, 0 para voltar ao menu ou atendente.'
          ].join('\n')
        });
        return;
      }
      if (norm === '4' || norm.includes('regra') || norm.includes('politica')) {
        await this.sendText({ conversationId, phone: session.phone, text: partnerRulesText() });
        return;
      }
      await this.handleInvalidOption(
        conversationId,
        session,
        'Digite 1 para comprar créditos, 2 para cadastrar cliente, 3 para ver saldo, 4 para regras ou 0 para voltar.'
      );
      return;
    }

    if (session.step === 'menu_play') {
      if (norm === '0' || norm === 'voltar' || norm === 'menu') {
        const protocol = session.protocol ?? this.nextProtocol();
        this.setSession(conversationId, { ...session, step: 'menu_principal', protocol, invalidAttempts: 0 });
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: mainMenuText(session.contactName ?? extractFirstName(session.clientName), protocol)
        });
        return;
      }
      if (norm === '1' || norm.includes('conhecer')) {
        await this.handoffToHuman(
          conversationId,
          session.phone,
          'Quasar Play (streaming) — Conhecer',
          'Perfeito! Já chamei um atendente para te apresentar o Quasar Play (streaming).'
        );
        return;
      }
      if (norm === '2' || norm.includes('assinar')) {
        await this.handoffToHuman(
          conversationId,
          session.phone,
          'Quasar Play (streaming) — Assinar',
          'Perfeito! Já chamei um atendente para finalizar sua assinatura do Quasar Play (streaming).'
        );
        return;
      }
      if (norm === '3' || norm.includes('renovar')) {
        if (session.clientId) {
          this.setSession(conversationId, { ...session, step: 'escolher_plano', invalidAttempts: 0 });
          await this.sendText({ conversationId, phone: session.phone, text: planMenuText(connector.name) });
          return;
        }
        await this.handoffToHuman(
          conversationId,
          session.phone,
          'Quasar Play (streaming) — Renovar assinatura (sem cadastro automático)',
          'Já chamei um atendente para enviar a sua renovação do Quasar Play (streaming) via Mercado Pago.'
        );
        return;
      }
      if (norm === '4' || norm.includes('suporte')) {
        await this.handoffToHuman(
          conversationId,
          session.phone,
          'Quasar Play (streaming) — Suporte',
          'Certo! Já chamei um atendente para o suporte do Quasar Play (streaming). Pode descrever o que aconteceu enquanto isso.'
        );
        return;
      }
      await this.handleInvalidOption(
        conversationId,
        session,
        'Digite 1 para Conhecer, 2 para Assinar, 3 para Renovar assinatura, 4 para Suporte ou 0 para voltar.'
      );
      return;
    }

    if (session.step === 'pedir_nome') {
      const name = cleanText.replace(/\s+/g, ' ').slice(0, 80);
      if (name.length < 2 || /\d{5,}/.test(name)) {
        await this.sendText({ conversationId, phone: session.phone, text: 'Por favor, digite o seu *nome completo* (ex.: João Silva).' });
        return;
      }
      this.setSession(conversationId, { ...session, step: 'pedir_email', name });
      const firstName = name.split(/\s+/)[0];
      await this.sendText({
        conversationId,
        phone: session.phone,
        text: `Perfeito, *${firstName}*! Agora digite o seu *e-mail* (vou enviar um código de 6 dígitos nele para validar seu cadastro):`
      });
      return;
    }

    if (session.step === 'pedir_email') {
      const email = cleanText.toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 254) {
        await this.sendText({ conversationId, phone: session.phone, text: 'Esse e-mail parece incompleto. Confira o @ e o final e envie novamente:' });
        return;
      }
      try {
        await connector.sendEmailOtp({ name: session.name || 'Cliente', email, phone: session.phone });
      } catch (err) {
        if (err instanceof AppConnectorError && (err.motivo === 'ja_testou' || err.motivo === 'ja_cadastrado')) {
          this.clearSession(conversationId);
          await this.sendText({
            conversationId,
            phone: session.phone,
            text: `${err.message}\n\nSe quiser escolher um plano ou falar com nossa equipe, escreva *Quasar* ou *atendente*.`
          });
          return;
        }
        throw err;
      }
      this.setSession(conversationId, { ...session, step: 'pedir_otp', email });
      await this.sendText({
        conversationId,
        phone: session.phone,
        text: `Enviei um *código de 6 dígitos* para *${email}* 📧\n\nConfira a caixa de entrada (e o spam) e digite os *6 números* aqui.\n_(Se não chegar, digite *reenviar* após 1 minuto.)_`
      });
      return;
    }

    if (session.step === 'pedir_otp') {
      if (norm === 'reenviar') {
        await connector.sendEmailOtp({ name: session.name || 'Cliente', email: session.email!, phone: session.phone });
        await this.sendText({ conversationId, phone: session.phone, text: `Pronto! Enviei um novo código de 6 dígitos para *${session.email}*.` });
        return;
      }
      const code = cleanText.replace(/\D/g, '');
      if (!/^\d{6}$/.test(code)) {
        await this.sendText({ conversationId, phone: session.phone, text: 'Digite apenas os *6 números* do código enviado no seu e-mail (ou *reenviar*).' });
        return;
      }
      try {
        const trial = await connector.confirmTrial({
          name: session.name || 'Cliente',
          email: session.email!,
          phone: session.phone,
          code
        });
        this.clearSession(conversationId);
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: [
            `✅ *E-mail confirmado! Seu teste grátis de ${trial.teste_dias} dias está liberado!*`,
            '',
            `🗓️ Válido até: *${formatDateBr(trial.vence_em)}*`,
            `🎙️ Incluso: todas as ferramentas + *${trial.teste_narrados} vídeo com narração*`,
            '',
            '👉 Abra este link para criar sua senha e entrar (vale por 7 dias e só uma vez):',
            trial.link_acesso,
            '',
            'Quando terminar o teste e quiser escolher seu plano (P1 R$ 29,90 · P2 R$ 49,90 · P3 R$ 69,90), é só mandar *Quasar* aqui!'
          ].join('\n')
        });
      } catch (err) {
        if (err instanceof AppConnectorError && err.motivo === 'codigo_errado') {
          await this.sendText({ conversationId, phone: session.phone, text: 'Código incorreto. Confira os 6 números no e-mail e tente novamente:' });
          return;
        }
        if (err instanceof AppConnectorError && (err.motivo === 'codigo_vencido' || err.motivo === 'codigo_bloqueado')) {
          await this.sendText({ conversationId, phone: session.phone, text: `${err.message} Digite *reenviar* para receber um novo código.` });
          return;
        }
        throw err;
      }
      return;
    }

    if (session.step === 'menu_cliente') {
      if (norm === '1' || norm.includes('plano') || norm.includes('assinar') || norm.includes('renovar')) {
        this.setSession(conversationId, { ...session, step: 'escolher_plano' });
        await this.sendText({ conversationId, phone: session.phone, text: planMenuText(connector.name) });
        return;
      }
      if (norm === '2' || norm.includes('credito') || norm.includes('revend')) {
        await this.enterCreditPurchaseFlow(appId, connector.name, conversationId, session.phone, {
          id: session.clientId!,
          nome: session.clientName || 'Revendedor',
          isReseller: Boolean(session.isReseller),
          mensalidadeEmDia: Boolean(session.mensalidadeEmDia),
          politicaAceita: Boolean(session.politicaAceita),
          allowedPlans: session.allowedResellerPlans?.length ? session.allowedResellerPlans : ['imagem']
        });
        return;
      }
      if (norm === '3' || norm.includes('link') || norm.includes('senha')) {
        const res = await connector.generateAccessLink(session.clientId!);
        this.clearSession(conversationId);
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: `🔗 Aqui está seu novo link de acesso ao *${connector.name}* (vale por 7 dias e só uma vez):\n${res.link_acesso}`
        });
        return;
      }
      await this.sendText({ conversationId, phone: session.phone, text: 'Digite *1* para planos, *2* para créditos de revenda, *3* para novo link ou *0* para falar com atendente.' });
      return;
    }

    if (session.step === 'aceitar_politica_revenda') {
      if (norm !== 'aceito') {
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: 'Para liberar a compra de créditos de revenda, responda exatamente *ACEITO* (ou digite *sair* para encerrar).'
        });
        return;
      }
      const res = await connector.acceptResellerPolicy({
        clientId: session.clientId!,
        version: RESELLER_POLICY_VERSION,
        phone: session.phone
      });
      this.appendPolicyAcceptance({
        appId,
        clientId: session.clientId!,
        clientName: session.clientName || 'Revendedor',
        phone: session.phone,
        conversationId,
        version: res.politica_versao || RESELLER_POLICY_VERSION,
        acceptedAt: res.politica_aceita_em || new Date(this.now()).toISOString()
      });
      const allowedPlans: PlanCode[] = session.allowedResellerPlans?.length ? session.allowedResellerPlans : ['imagem'];
      await this.sendText({
        conversationId,
        phone: session.phone,
        text: `✅ Aceite da *Política de Uso de Revendedores v${res.politica_versao || RESELLER_POLICY_VERSION}* registrado com sucesso!`
      });
      await this.enterCreditPurchaseFlow(appId, connector.name, conversationId, session.phone, {
        id: session.clientId!,
        nome: session.clientName || 'Revendedor',
        isReseller: true,
        mensalidadeEmDia: true,
        politicaAceita: true,
        allowedPlans
      });
      return;
    }

    if (session.step === 'escolher_plano_credito') {
      const offer = session.creditOffer ?? creditOfferFrom(await connector.getCatalog(), session.allowedResellerPlans ?? ['imagem']);
      let chosen: PlanCode | null = null;
      if (norm === '1' || norm === 'p1' || norm.includes('imagem')) chosen = 'imagem';
      else if (norm === '2' || norm === 'p2' || norm.includes('video')) chosen = 'video';
      else if (norm === '3' || norm === 'p3' || norm.includes('narrac')) chosen = 'narracao';

      if (!chosen || !offer.prices[chosen]) {
        await this.sendText({ conversationId, phone: session.phone, text: creditPlanMenuText(connector.name, offer) });
        return;
      }
      this.setSession(conversationId, { ...session, step: 'escolher_creditos', selectedCreditPlan: chosen, creditOffer: offer });
      await this.sendText({ conversationId, phone: session.phone, text: creditAmountText(offer, chosen) });
      return;
    }

    if (session.step === 'escolher_plano') {
      let plan: PlanCode | null = null;
      if (norm === '1' || norm === 'p1' || norm.includes('imagem')) plan = 'imagem';
      else if (norm === '2' || norm === 'p2' || norm.includes('video') || norm.includes('animac')) plan = 'video';
      else if (norm === '3' || norm === 'p3' || norm.includes('narrac') || norm.includes('audio')) plan = 'narracao';

      if (!plan) {
        await this.sendText({ conversationId, phone: session.phone, text: planMenuText(connector.name) });
        return;
      }
      const pix = await connector.createPix({ clientId: session.clientId!, type: 'plano', plan, months: 1 });
      this.clearSession(conversationId);
      await this.sendText({ conversationId, phone: session.phone, text: formatPixMessage(connector.name, pix) });
      return;
    }

    if (session.step === 'escolher_creditos') {
      const qty = Number(cleanText.replace(/\D/g, ''));
      const plan = session.selectedCreditPlan ?? 'imagem';
      const offer = session.creditOffer ?? creditOfferFrom(await connector.getCatalog(), [plan]);
      if (!Number.isInteger(qty) || qty < offer.min || qty > 100) {
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: `A compra mínima é de *${offer.min} créditos* (e máxima de 100 por pedido). Digite a quantidade desejada para *${CREDIT_PLAN_INFO[plan].rotulo}* (${creditPriceText(offer, plan)}):`
        });
        return;
      }
      const pix = await connector.createPix({ clientId: session.clientId!, type: 'creditos', plan, credits: qty });
      this.clearSession(conversationId);
      await this.sendText({ conversationId, phone: session.phone, text: formatPixMessage(connector.name, pix) });
    }
  }
}
