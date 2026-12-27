// Agendador de disparos automáticos de vencimento/recuperação + formatador de recibos de pagamento.
// Atua EXCLUSIVAMENTE nos clientes diretos do dono retornados por `listExpiryReminders()` (`de IS NULL`),
// com deduplicação persistida em disco para nunca disparar duas vezes o mesmo aviso no mesmo ciclo.
import fs from 'node:fs';
import path from 'node:path';
import type { AppRegistry } from './registry.js';
import type {
  AppAbuseAlertPayload,
  AppExpiryReminderItem,
  AppOwnerAlertPayload,
  AppPaymentWebhookPayload,
  PlanCode
} from './types.js';

export type SendReminderTextFn = (input: { phone: string; text: string }) => Promise<boolean>;

export type ReminderSchedulerDeps = {
  enabled: boolean;
  reconcileEnabled?: boolean;
  registry: AppRegistry;
  stateFile: string;
  sendToPhone: SendReminderTextFn;
  intervalMs?: number;
  reconcileIntervalMs?: number;
  now?: () => number;
};

const PLAN_LABELS: Record<PlanCode, string> = {
  imagem: 'P1 · Imagem',
  video: 'P2 · Vídeo com animação',
  narracao: 'P3 · Vídeo com narração'
};

const OWNER_ALERT_LABELS: Record<string, string> = {
  valor_diferente: 'Valor pago diferente do esperado',
  pagamento_em_dobro: 'Pagamento em dobro detectado',
  sem_cadastro: 'Pagamento recebido sem cadastro correspondente',
  pagou_bloqueado: 'Cliente bloqueado realizou um pagamento',
  devolucao: 'Pagamento devolvido (estorno total)',
  devolucao_parcial: 'Devolução parcial registrada',
  contestacao: 'Contestação / mediação aberta no Mercado Pago'
};

const ABUSE_ALERT_LABELS: Record<string, string> = {
  auto_uso: 'Tentativa de auto-uso de crédito (própria conta, mesmo telefone/e-mail ou outro revendedor)',
  duplicado: 'Tentativa de ativar cliente duplicado já ativo no período',
  so_dono_revenda: 'Tentativa de cadastrar sub-revendedor sem permissão',
  plano_nao_liberado: 'Tentativa de ativar plano não liberado para a revenda',
  credito_vencido: 'Tentativa de usar créditos vencidos (validade de 90 dias encerrada)',
  mensalidade_vencida: 'Tentativa de vender/cadastrar cliente com mensalidade própria vencida'
};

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

export function formatOwnerAlertMessage(appName: string, event: AppOwnerAlertPayload): string {
  const motivoTexto = OWNER_ALERT_LABELS[event.motivo] ?? event.motivo;
  const linhas = [
    `⚠️ *Alerta administrativo — ${appName}*`,
    `*Motivo:* ${motivoTexto}`,
    `*Pagamento MP:* ${event.pagamento_id}`
  ];
  if (event.nome) linhas.push(`*Cliente:* ${event.nome}${event.email ? ` (${event.email})` : ''}`);
  if (typeof event.valor_centavos === 'number' && event.valor_centavos > 0) {
    linhas.push(`*Valor:* ${formatMoneyBr(event.valor_centavos)}${typeof event.valor_esperado === 'number' ? ` (esperado: ${formatMoneyBr(event.valor_esperado)})` : ''}`);
  }
  if (event.motivo === 'devolucao' || event.motivo === 'contestacao') {
    linhas.push('', 'Se esta cobrança era de créditos de revenda, o saldo correspondente foi estornado automaticamente no banco.');
  } else {
    linhas.push('', 'Confira no painel administrativo do Quasar Studio antes de liberar ou estornar.');
  }
  return linhas.join('\n');
}

export function formatAbuseAlertForOwner(appName: string, event: AppAbuseAlertPayload): string {
  const motivoTexto = ABUSE_ALERT_LABELS[event.motivo] ?? event.motivo;
  const linhas = [
    `🚨 *Alerta de revenda bloqueada — ${appName}*`,
    `*Revendedor:* ${event.nome || 'Não identificado'}${event.email ? ` (${event.email})` : ''}`,
    `*Motivo:* ${motivoTexto}`
  ];
  if (event.detalhe) linhas.push(`*Detalhe:* ${event.detalhe}`);
  linhas.push('', 'A operação foi bloqueada automaticamente pelo sistema. Confira o histórico no painel admin do Quasar Studio.');
  return linhas.join('\n');
}

export function formatAbuseAlertForReseller(appName: string, event: AppAbuseAlertPayload): string {
  const motivoTexto = ABUSE_ALERT_LABELS[event.motivo] ?? event.motivo;
  const linhas = [
    `⚠️ *Aviso da sua revenda — ${appName}*`,
    '',
    `Uma operação na sua conta foi bloqueada automaticamente pela Política de Uso de Revendedores:`,
    `*Motivo:* ${motivoTexto}`
  ];
  if (event.motivo === 'mensalidade_vencida') {
    linhas.push('', 'Para destravar suas vendas e novos cadastros imediatamente, responda *Renovar Quasar* aqui para gerar o PIX da sua mensalidade.');
  } else {
    linhas.push('', 'Em caso de dúvida, fale com a equipe da Quasar IA por aqui.');
  }
  return linhas.join('\n');
}

export function formatPaymentApprovedMessage(appName: string, event: AppPaymentWebhookPayload): string {
  if (event.tipo === 'creditos') {
    const qtd = event.creditos ?? 0;
    const planoTxt = event.plano ? ` (${PLAN_LABELS[event.plano]})` : '';
    return [
      `✅ *Pagamento confirmado — ${appName}!*`,
      '',
      `Olá, *${event.nome}*! Recebemos seu PIX de *${formatMoneyBr(event.valor_centavos)}*.`,
      `🪙 *+${qtd} ${qtd === 1 ? 'crédito' : 'créditos'} de revenda${planoTxt}* adicionados à sua conta (validade de 90 dias).`,
      `💼 Saldo total atual: *${event.saldo ?? qtd} créditos*.`,
      '',
      'Você já pode ativar seus clientes direto no seu painel!'
    ].join('\n');
  }

  const label = event.plano ? PLAN_LABELS[event.plano] : 'Plano';
  return [
    `✅ *Pagamento confirmado — ${appName}!*`,
    '',
    `Olá, *${event.nome}*! Recebemos seu PIX de *${formatMoneyBr(event.valor_centavos)}*.`,
    `🚀 *${label}* liberado com sucesso!`,
    `🗓️ Válido até: *${formatDateBr(event.vence_em)}*.`,
    '',
    'Bom trabalho nos seus banners! Qualquer dúvida, é só chamar aqui.'
  ].join('\n');
}

export function classifyReminderStage(item: AppExpiryReminderItem): { stage: string; text: string } | null {
  if (item.dias_restantes === null || item.dias_restantes === undefined || !item.vence_em) return null;
  const firstName = (item.nome || 'Cliente').trim().split(/\s+/)[0];
  if (item.plano === 'teste') {
    if (item.dias_restantes === 1) {
      return {
        stage: 'teste_dia2',
        text: [
          `Olá, *${firstName}*! 👋 Seu teste grátis do *Quasar Studio* entra no último dia (vence em *${formatDateBr(item.vence_em)}*).`,
          '',
          'Se estiver curtindo, você já pode garantir seu acesso sem interrupção:',
          '• *P1 · Imagem:* R$ 29,90/mês',
          '• *P2 · Vídeo com animação:* R$ 49,90/mês',
          '• *P3 · Vídeo com narração:* R$ 69,90/mês',
          '',
          'Responda *Assinar Quasar* para gerar seu PIX na hora!'
        ].join('\n')
      };
    }
    if (item.dias_restantes <= 0 && item.dias_restantes >= -2) {
      return {
        stage: 'teste_encerrou',
        text: [
          `Olá, *${firstName}*! Seu teste grátis de 3 dias no *Quasar Studio* chegou ao fim.`,
          '',
          'Para continuar gerando seus banners sem perder nada, escolha seu plano:',
          '• *P1 · Imagem:* R$ 29,90/mês',
          '• *P2 · Vídeo com animação:* R$ 49,90/mês',
          '• *P3 · Vídeo com narração:* R$ 69,90/mês',
          '',
          'Mande *Assinar Quasar* aqui para receber o PIX e ativar na hora!'
        ].join('\n')
      };
    }
    return null;
  }

  // Assinante com plano pago (somente clientes diretos do dono)
  if (item.dias_restantes === 3 || item.dias_restantes === 1) {
    const quando = item.dias_restantes === 1 ? 'amanhã' : `em ${item.dias_restantes} dias`;
    const extraRev = item.revendedor
      ? ' Mantenha em dia para continuar comprando tokens e ativando clientes sem bloqueio.'
      : '';
    return {
      stage: `plano_aviso_${item.dias_restantes}d`,
      text: `Olá, *${firstName}*! Passando para avisar que seu plano do *Quasar Studio* vence ${quando} (*${formatDateBr(item.vence_em)}*).${extraRev} Responda *Renovar Quasar* para gerar o PIX e manter seu acesso ativo sem interrupção.`
    };
  }
  if (item.dias_restantes <= 0 && item.dias_restantes >= -2) {
    if (item.revendedor) {
      return {
        stage: 'revenda_mensalidade_vencida',
        text: [
          `⚠️ Olá, *${firstName}*! Sua mensalidade do *Quasar Studio* venceu em *${formatDateBr(item.vence_em)}*.`,
          '',
          'Conforme a Política de Uso de Revendedores, suas *vendas, compras de tokens e novos cadastros de clientes foram bloqueados automaticamente* (clientes já ativos continuam funcionando normalmente).',
          '',
          'Responda *Renovar Quasar* agora para gerar o PIX e destravar sua revenda na hora!'
        ].join('\n')
      };
    }
    return {
      stage: 'plano_vencido',
      text: `Olá, *${firstName}*! Seu plano do *Quasar Studio* venceu em *${formatDateBr(item.vence_em)}*. Responda *Renovar Quasar* para gerar o PIX e reativar automaticamente na hora!`
    };
  }
  return null;
}

export function classifyResellerCreditAlerts(item: AppExpiryReminderItem): Array<{ stage: string; cycle: string; text: string }> {
  if (!item.revendedor) return [];
  const alerts: Array<{ stage: string; cycle: string; text: string }> = [];
  const firstName = (item.nome || 'Parceiro').trim().split(/\s+/)[0];
  const saldo = Number(item.creditos ?? 0);

  if (saldo > 0 && item.creditos_valem_ate && typeof item.dias_creditos === 'number') {
    const cycle = item.creditos_valem_ate.slice(0, 10);
    // Cada compra tem a própria validade: avisa só os créditos que vencem primeiro
    const vencendo = Number(item.creditos_vencendo ?? saldo);
    if (item.dias_creditos === 30 || item.dias_creditos === 15 || item.dias_creditos === 7) {
      alerts.push({
        stage: `tokens_vencendo_${item.dias_creditos}d`,
        cycle,
        text: [
          `⏳ Olá, *${firstName}*! Dos seus créditos de revenda do *Quasar Studio*, *${vencendo}* vencem em *${item.dias_creditos} dias* (*${formatDateBr(item.creditos_valem_ate)}*).`,
          '',
          'Lembre-se: tokens têm validade de 90 dias e não possuem devolução. Aproveite o prazo para ativar seus clientes ou responda *Créditos Quasar* para fazer nova aquisição (mínimo de 10 tokens).'
        ].join('\n')
      });
    }
  }

  const vencidos = Number(item.creditos_vencidos ?? 0);
  if (vencidos > 0 && item.creditos_vencidos_em) {
    alerts.push({
      stage: 'tokens_vencidos',
      cycle: item.creditos_vencidos_em.slice(0, 10),
      text: `⚠️ Olá, *${firstName}*! *${vencidos}* dos seus créditos de revenda no *Quasar Studio* venceram em *${formatDateBr(item.creditos_vencidos_em)}* (validade de 90 dias).${saldo > 0 ? ` Você ainda tem *${saldo}* válidos.` : ' Para continuar ativando clientes, responda *Créditos Quasar* (compra mínima de 10 tokens).'}`
    });
  }

  if (saldo > 0 && saldo <= 2 && item.mensalidade_em_dia !== false) {
    // Uma vez por compra: sem isso, o mesmo aviso sairia todo dia enquanto o saldo estivesse baixo
    const lote = (item.creditos_valem_ate ?? '').slice(0, 10);
    alerts.push({
      stage: 'tokens_saldo_baixo',
      cycle: lote,
      text: `🪙 Olá, *${firstName}*! Seu saldo de revenda no *Quasar Studio* está baixo (*${saldo} ${saldo === 1 ? 'crédito restante' : 'créditos restantes'}*). Responda *Créditos Quasar* para repor agora (mínimo de 10 tokens) e não perder vendas!`
    });
  }

  return alerts;
}

export class AppReminderScheduler {
  private readonly enabled: boolean;
  private readonly reconcileEnabled: boolean;
  private readonly registry: AppRegistry;
  private readonly stateFile: string;
  private readonly sendToPhone: SendReminderTextFn;
  private readonly intervalMs: number;
  private readonly reconcileIntervalMs: number;
  private readonly now: () => number;
  private readonly sentKeys = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private reconciling = false;

  constructor(deps: ReminderSchedulerDeps) {
    this.enabled = deps.enabled;
    this.reconcileEnabled = deps.reconcileEnabled ?? deps.enabled;
    this.registry = deps.registry;
    this.stateFile = deps.stateFile;
    this.sendToPhone = deps.sendToPhone;
    this.intervalMs = deps.intervalMs ?? 30 * 60_000;
    this.reconcileIntervalMs = deps.reconcileIntervalMs ?? 5 * 60_000;
    this.now = deps.now ?? (() => Date.now());
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Record<string, number>;
      const cutoff = this.now() - 35 * 864e5;
      for (const [key, at] of Object.entries(raw || {})) {
        if (typeof at === 'number' && at >= cutoff) this.sentKeys.set(key, at);
      }
    } catch {
      // Reinicia histórico de deduplicação se inválido.
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.sentKeys.entries()), null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      console.error('[CRM][reminders] Falha ao persistir deduplicação de avisos:', err);
    }
  }

  markSent(key: string): boolean {
    if (this.sentKeys.has(key)) return false;
    this.sentKeys.set(key, this.now());
    this.persist();
    return true;
  }

  hasSent(key: string): boolean {
    return this.sentKeys.has(key);
  }

  start(): void {
    if (this.enabled && !this.timer) {
      this.timer = setInterval(() => {
        void this.runOnce();
      }, this.intervalMs);
      this.timer.unref();
    }
    if (this.reconcileEnabled && !this.reconcileTimer) {
      this.reconcileTimer = setInterval(() => {
        void this.reconcileOnce();
      }, this.reconcileIntervalMs);
      this.reconcileTimer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }

  async reconcileOnce(targetAppId?: string): Promise<{ apps: number; falhas: number; avisos: number }> {
    if (this.reconciling) return { apps: 0, falhas: 0, avisos: 0 };
    this.reconciling = true;
    let apps = 0;
    let falhas = 0;
    let avisos = 0;
    try {
      const connectors = targetAppId
        ? [this.registry.get(targetAppId)].filter((c): c is NonNullable<typeof c> => Boolean(c))
        : this.registry.list();
      for (const connector of connectors) {
        if (!connector.isConfigured()) continue;
        try {
          const r = await connector.reconcilePayments();
          apps++;
          falhas += Number(r.falhas || 0);
          avisos += Number(r.avisos || 0);
        } catch (err) {
          falhas++;
          console.error('[CRM][reconcile] Falha ao conferir pagamentos abertos:', err);
        }
      }
      return { apps, falhas, avisos };
    } finally {
      this.reconciling = false;
    }
  }

  async runOnce(targetAppId?: string): Promise<{ checked: number; sent: number; skipped: number }> {
    if (this.running) return { checked: 0, sent: 0, skipped: 0 };
    this.running = true;
    let checked = 0;
    let sent = 0;
    let skipped = 0;
    try {
      const connectors = targetAppId
        ? [this.registry.get(targetAppId)].filter((c): c is NonNullable<typeof c> => Boolean(c))
        : this.registry.list();
      for (const connector of connectors) {
        if (!connector.isConfigured()) continue;
        const items = await connector.listExpiryReminders();
        for (const item of items) {
          checked++;
          if (!item.fone) { skipped++; continue; }
          let anyDispatched = false;
          const classified = classifyReminderStage(item);
          if (classified && item.vence_em) {
            const dedupeKey = `${connector.id}:${item.id}:${item.vence_em.slice(0, 10)}:${classified.stage}`;
            if (!this.hasSent(dedupeKey)) {
              const ok = await this.sendToPhone({ phone: item.fone, text: classified.text });
              if (ok) {
                this.markSent(dedupeKey);
                sent++;
                anyDispatched = true;
              }
            }
          }
          for (const creditAlert of classifyResellerCreditAlerts(item)) {
            const dedupeKey = `${connector.id}:${item.id}:${creditAlert.cycle}:${creditAlert.stage}`;
            if (this.hasSent(dedupeKey)) continue;
            const ok = await this.sendToPhone({ phone: item.fone, text: creditAlert.text });
            if (ok) {
              this.markSent(dedupeKey);
              sent++;
              anyDispatched = true;
            }
          }
          if (!anyDispatched) skipped++;
        }
      }
      return { checked, sent, skipped };
    } finally {
      this.running = false;
    }
  }
}
