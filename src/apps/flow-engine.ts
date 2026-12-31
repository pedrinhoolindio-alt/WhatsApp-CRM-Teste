// Motor conversacional Multi-App no WhatsApp:
// Conduz automaticamente pedido de teste (3 dias + 1 vídeo narrado) com validação de WhatsApp real + OTP de e-mail,
// assinatura de planos (P1 R$ 29,90 / P2 R$ 49,90 / P3 R$ 69,90), compra de créditos de revenda (R$ 10,00) via PIX
// e geração de novo link — respeitando rigorosamente o isolamento de clientes de revendedores.
import fs from 'node:fs';
import path from 'node:path';
import type { AppRegistry } from './registry.js';
import { AppConnectorError, type AppPixCharge, type PlanCode } from './types.js';

export type FlowStep =
  | 'pedir_nome'
  | 'pedir_email'
  | 'pedir_otp'
  | 'menu_cliente'
  | 'escolher_plano'
  | 'escolher_creditos';

export type FlowSession = {
  appId: string;
  step: FlowStep;
  phone: string;
  updatedAt: number;
  name?: string;
  email?: string;
  clientId?: string;
  clientName?: string;
  lastOtpSentAt?: number;
};

export type SendTextFn = (input: { conversationId: string; phone: string; text: string }) => Promise<boolean>;

export type AppFlowEngineDeps = {
  enabled: boolean;
  registry: AppRegistry;
  stateFile: string;
  sendText: SendTextFn;
  sessionTtlMs?: number;
  maxSessions?: number;
  otpResendCooldownMs?: number;
  now?: () => number;
};

const DEFAULT_MAX_SESSIONS = 2_000;
const DEFAULT_OTP_RESEND_COOLDOWN_MS = 60_000;
const ESCAPE_WORDS = new Set(['sair', 'cancelar', 'parar', 'atendente', 'humano', '0']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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
  linhas.push('', 'Assim que o pagamento for confirmado pelo Mercado Pago, seu acesso é liberado automaticamente e eu te aviso aqui! ✅');
  return linhas.join('\n');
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

function clientMenuText(appName: string, nome: string, resumoStatus: string): string {
  return [
    `Olá, *${nome}*! Aqui está a situação da sua conta no *${appName}*:`,
    `📌 ${resumoStatus}`,
    '',
    'Como posso ajudar agora?',
    '*1* — Assinar ou renovar plano (P1 R$ 29,90 · P2 R$ 49,90 · P3 R$ 69,90)',
    '*2* — Comprar créditos de revenda (R$ 10,00 cada · 1 crédito = 1 cliente/mês)',
    '*3* — Gerar novo link de acesso',
    '*0* — Falar com atendente'
  ].join('\n');
}

export class AppFlowEngine {
  private readonly enabled: boolean;
  private readonly registry: AppRegistry;
  private readonly stateFile: string;
  private readonly sendText: SendTextFn;
  private readonly sessionTtlMs: number;
  private readonly maxSessions: number;
  private readonly otpResendCooldownMs: number;
  private readonly now: () => number;
  private readonly sessions = new Map<string, FlowSession>();

  constructor(deps: AppFlowEngineDeps) {
    this.enabled = deps.enabled;
    this.registry = deps.registry;
    this.stateFile = deps.stateFile;
    this.sendText = deps.sendText;
    this.sessionTtlMs = deps.sessionTtlMs ?? 30 * 60_000;
    this.maxSessions = Math.max(1, deps.maxSessions ?? DEFAULT_MAX_SESSIONS);
    this.otpResendCooldownMs = Math.max(0, deps.otpResendCooldownMs ?? DEFAULT_OTP_RESEND_COOLDOWN_MS);
    this.now = deps.now ?? (() => Date.now());
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Record<string, FlowSession>;
      const cutoff = this.now() - this.sessionTtlMs;
      for (const [key, session] of Object.entries(raw || {})) {
        if (session && typeof session.updatedAt === 'number' && session.updatedAt >= cutoff) {
          this.sessions.set(key, session);
        }
      }
      this.pruneSessions(this.now());
    } catch {
      // Estado volátil de conversa: se estiver corrompido, recomeça limpo.
    }
  }

  private pruneSessions(at: number): void {
    const cutoff = at - this.sessionTtlMs;
    for (const [key, session] of this.sessions) {
      if (session.updatedAt < cutoff) this.sessions.delete(key);
    }
    while (this.sessions.size > this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      const obj = Object.fromEntries(this.sessions.entries());
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      console.error('[CRM][apps] Falha ao persistir estado de fluxo:', err);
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
    const at = this.now();
    this.sessions.delete(conversationId);
    this.sessions.set(conversationId, { ...session, updatedAt: at });
    this.pruneSessions(at);
    this.persist();
  }

  private clearSession(conversationId: string): void {
    if (this.sessions.delete(conversationId)) this.persist();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async handleIncomingText(input: { conversationId: string; phone: string; text: string }): Promise<{ handled: boolean }> {
    if (!this.enabled) return { handled: false };
    const cleanText = input.text.trim();
    if (!cleanText) return { handled: false };

    const active = this.getActiveSession(input.conversationId);
    const norm = normalizeInput(cleanText);

    if (active && ESCAPE_WORDS.has(norm)) {
      this.clearSession(input.conversationId);
      await this.sendText({
        conversationId: input.conversationId,
        phone: input.phone,
        text: 'Tudo certo! Encerrei o atendimento automático por aqui. Se precisar de um atendente humano, pode escrever sua dúvida que já te respondemos.'
      });
      return { handled: true };
    }

    if (!active) {
      const connector = this.registry.matchTrigger(cleanText);
      if (!connector) return { handled: false };
      await this.startFlow(connector.id, input.conversationId, input.phone, norm);
      return { handled: true };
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

  private async startFlow(appId: string, conversationId: string, phone: string, normTrigger: string): Promise<void> {
    const connector = this.registry.get(appId);
    if (!connector) return;

    let lookup;
    try {
      lookup = await connector.lookupClient({ phone });
    } catch (err) {
      const msg = err instanceof AppConnectorError ? err.message : 'Não consegui consultar seu cadastro agora. Tente novamente em instantes.';
      await this.sendText({ conversationId, phone, text: msg });
      return;
    }

    // Regra absoluta: clientes de revendedores são cobrados e atendidos exclusivamente pelo revendedor deles.
    if (lookup.encontrado && lookup.cliente && !lookup.cliente.eh_direto) {
      const rev = lookup.cliente.revendedor_pai ? ` (*${lookup.cliente.revendedor_pai}*)` : '';
      await this.sendText({
        conversationId,
        phone,
        text: `Olá, *${lookup.cliente.nome}*! O seu acesso ao *${connector.name}* é administrado diretamente pelo seu revendedor${rev}. Para planos, renovação ou suporte de acesso, fale diretamente com ele.`
      });
      return;
    }

    if (lookup.encontrado && lookup.cliente) {
      const c = lookup.cliente;
      const statusTexto = c.situacao === 'bloqueado'
        ? 'Acesso pausado'
        : c.situacao === 'vencido'
          ? (c.plano === 'teste' ? 'Teste de 3 dias encerrado' : `Plano vencido em ${formatDateBr(c.vence_em)}`)
          : c.situacao === 'teste'
            ? `Em teste grátis até ${formatDateBr(c.vence_em)} (${c.teste_videos > 0 ? 'vídeo narrado já usado' : '1 vídeo narrado disponível'})`
            : `Plano *${c.plano}* ativo até ${formatDateBr(c.vence_em)}${c.revendedor ? ` · Saldo: ${c.creditos} créditos` : ''}`;

      if (normTrigger.includes('revenda') || normTrigger.includes('credito')) {
        this.setSession(conversationId, { appId, step: 'escolher_creditos', phone, clientId: c.id, clientName: c.nome, updatedAt: this.now() });
        await this.sendText({
          conversationId,
          phone,
          text: `No modo *Revendedor do ${connector.name}*, cada crédito custa *R$ 10,00* e vale *1 cliente/mês* para você vender como quiser.\n\nQuantos créditos você quer comprar agora? (Ex.: *5*, *10*, *20* ou *50*)`
        });
        return;
      }

      if (normTrigger.includes('assinar') || normTrigger.includes('renovar')) {
        this.setSession(conversationId, { appId, step: 'escolher_plano', phone, clientId: c.id, clientName: c.nome, updatedAt: this.now() });
        await this.sendText({ conversationId, phone, text: planMenuText(connector.name) });
        return;
      }

      this.setSession(conversationId, { appId, step: 'menu_cliente', phone, clientId: c.id, clientName: c.nome, updatedAt: this.now() });
      await this.sendText({ conversationId, phone, text: clientMenuText(connector.name, c.nome, statusTexto) });
      return;
    }

    if (lookup.ja_testou) {
      await this.sendText({
        conversationId,
        phone,
        text: `Este número de WhatsApp já utilizou o teste grátis de 3 dias do *${connector.name}*.\n\nSe quiser ativar um plano (P1 R$ 29,90 · P2 R$ 49,90 · P3 R$ 69,90) ou virar revendedor (crédito R$ 10,00), responda aqui que um atendente finaliza seu cadastro!`
      });
      return;
    }

    // Novo lead: inicia teste grátis de 3 dias + 1 vídeo narrado com validação de WhatsApp real + OTP de e-mail
    this.setSession(conversationId, { appId, step: 'pedir_nome', phone, updatedAt: this.now() });
    await this.sendText({
      conversationId,
      phone,
      text: [
        `Olá! Vamos liberar o seu *teste grátis de 3 dias* no *${connector.name}* 🚀`,
        'Você terá acesso a todas as ferramentas + *1 vídeo com narração*.',
        '',
        'Seu telefone já foi confirmado por este WhatsApp. Para começar, digite o seu *nome completo*:'
      ].join('\n')
    });
  }

  private async advanceFlow(
    appId: string,
    session: FlowSession,
    conversationId: string,
    cleanText: string,
    norm: string
  ): Promise<void> {
    const connector = this.registry.get(appId)!;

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
      this.setSession(conversationId, { ...session, step: 'pedir_otp', email, lastOtpSentAt: this.now() });
      await this.sendText({
        conversationId,
        phone: session.phone,
        text: `Enviei um *código de 6 dígitos* para *${email}* 📧\n\nConfira a caixa de entrada (e o spam) e digite os *6 números* aqui.\n_(Se não chegar, digite *reenviar* após 1 minuto.)_`
      });
      return;
    }

    if (session.step === 'pedir_otp') {
      if (norm === 'reenviar') {
        const elapsed = session.lastOtpSentAt ? this.now() - session.lastOtpSentAt : this.otpResendCooldownMs;
        if (elapsed < this.otpResendCooldownMs) {
          const waitSec = Math.max(1, Math.ceil((this.otpResendCooldownMs - elapsed) / 1000));
          await this.sendText({
            conversationId,
            phone: session.phone,
            text: `Aguarde *${waitSec} segundos* antes de pedir um novo código para *${session.email}*.`
          });
          return;
        }
        await connector.sendEmailOtp({ name: session.name || 'Cliente', email: session.email!, phone: session.phone });
        this.setSession(conversationId, { ...session, lastOtpSentAt: this.now() });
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
            `Quando terminar o teste e quiser escolher um plano (P1 R$ 29,90 · P2 R$ 49,90 · P3 R$ 69,90) ou comprar créditos de revenda (R$ 10,00), é só mandar *Quasar* aqui!`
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
        this.setSession(conversationId, { ...session, step: 'escolher_creditos' });
        await this.sendText({
          conversationId,
          phone: session.phone,
          text: `No modo *Revendedor*, cada crédito custa *R$ 10,00* e equivale a *1 cliente/mês* para você vender pelo preço que quiser.\n\nQuantos créditos deseja comprar agora? (Ex.: *5*, *10*, *20* ou *50*)`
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
      if (!Number.isInteger(qty) || qty < 1 || qty > 1000) {
        await this.sendText({ conversationId, phone: session.phone, text: 'Digite apenas a quantidade de créditos desejada (ex.: *5*, *10*, *20* ou *50* — cada crédito custa R$ 10,00):' });
        return;
      }
      const pix = await connector.createPix({ clientId: session.clientId!, type: 'creditos', credits: qty });
      this.clearSession(conversationId);
      await this.sendText({ conversationId, phone: session.phone, text: formatPixMessage(connector.name, pix) });
    }
  }
}
