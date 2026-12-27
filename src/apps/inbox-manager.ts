// Gerenciador de operação do WhatsApp no App:
// - Handoff humano / pausa do robô por conversa
// - Etiquetas (tags) e etapa do funil por conversa
// - Agendamento de mensagens com disparo automático e persistência segura (0600)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type FunnelStage =
  | 'novo'
  | 'teste'
  | 'negociacao'
  | 'cliente'
  | 'revendedor'
  | 'suporte'
  | 'perdido';

export const VALID_FUNNEL_STAGES: readonly FunnelStage[] = [
  'novo',
  'teste',
  'negociacao',
  'cliente',
  'revendedor',
  'suporte',
  'perdido'
] as const;

export type BotHandoffState = {
  paused: boolean;
  updatedAt: string;
  updatedBy: string;
  reason?: string;
};

export type ConversationMeta = {
  tags: string[];
  funnelStage: FunnelStage;
  updatedAt: string;
};

export type ScheduledMessage = {
  id: string;
  conversationId?: string;
  phone: string;
  text: string;
  sendAt: string;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  createdAt: string;
  createdBy: string;
  sentAt?: string;
  error?: string;
};

type PersistedInboxState = {
  botHandoff: Record<string, BotHandoffState>;
  meta: Record<string, ConversationMeta>;
  scheduled: ScheduledMessage[];
};

export type InboxManagerDeps = {
  stateFile: string;
  sendToPhone: (input: { phone: string; text: string; conversationId?: string }) => Promise<boolean>;
  now?: () => number;
  intervalMs?: number;
};

function sanitizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = String(raw ?? '').trim().slice(0, 32);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

export class AppInboxManager {
  private readonly stateFile: string;
  private readonly sendToPhone: InboxManagerDeps['sendToPhone'];
  private readonly now: () => number;
  private readonly intervalMs: number;
  private state: PersistedInboxState = { botHandoff: {}, meta: {}, scheduled: [] };
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;

  constructor(deps: InboxManagerDeps) {
    this.stateFile = deps.stateFile;
    this.sendToPhone = deps.sendToPhone;
    this.now = deps.now ?? (() => Date.now());
    this.intervalMs = deps.intervalMs ?? 30_000;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Partial<PersistedInboxState>;
      this.state = {
        botHandoff: parsed?.botHandoff && typeof parsed.botHandoff === 'object' ? parsed.botHandoff : {},
        meta: parsed?.meta && typeof parsed.meta === 'object' ? parsed.meta : {},
        scheduled: Array.isArray(parsed?.scheduled) ? parsed.scheduled : []
      };
    } catch {
      this.state = { botHandoff: {}, meta: {}, scheduled: [] };
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      console.error('[CRM][inbox] Falha ao persistir estado da caixa de entrada:', err);
    }
  }

  getBotState(conversationId: string): BotHandoffState {
    return this.state.botHandoff[conversationId] ?? {
      paused: false,
      updatedAt: '',
      updatedBy: ''
    };
  }

  isBotPaused(conversationId: string): boolean {
    return this.state.botHandoff[conversationId]?.paused === true;
  }

  setBotPaused(conversationId: string, paused: boolean, updatedBy: string, reason?: string): BotHandoffState {
    const next: BotHandoffState = {
      paused,
      updatedAt: new Date(this.now()).toISOString(),
      updatedBy: updatedBy.trim().slice(0, 80) || 'sistema',
      ...(reason ? { reason: reason.slice(0, 120) } : {})
    };
    this.state.botHandoff[conversationId] = next;
    this.persist();
    return next;
  }

  getMeta(conversationId: string): ConversationMeta {
    return this.state.meta[conversationId] ?? {
      tags: [],
      funnelStage: 'novo',
      updatedAt: ''
    };
  }

  setMeta(conversationId: string, input: { tags?: unknown; funnelStage?: string }): ConversationMeta {
    const current = this.getMeta(conversationId);
    const stageCandidate = typeof input.funnelStage === 'string' ? input.funnelStage.trim().toLowerCase() : current.funnelStage;
    const funnelStage = (VALID_FUNNEL_STAGES as readonly string[]).includes(stageCandidate)
      ? (stageCandidate as FunnelStage)
      : current.funnelStage;
    const next: ConversationMeta = {
      tags: input.tags !== undefined ? sanitizeTags(input.tags) : current.tags,
      funnelStage,
      updatedAt: new Date(this.now()).toISOString()
    };
    this.state.meta[conversationId] = next;
    this.persist();
    return next;
  }

  listScheduled(filterConversationId?: string): ScheduledMessage[] {
    const items = filterConversationId
      ? this.state.scheduled.filter((s) => s.conversationId === filterConversationId)
      : this.state.scheduled;
    return [...items].sort((a, b) => a.sendAt.localeCompare(b.sendAt));
  }

  scheduleMessage(input: {
    conversationId?: string;
    phone: string;
    text: string;
    sendAt: string;
    createdBy: string;
  }): ScheduledMessage {
    const digits = input.phone.replace(/\D/g, '');
    if (digits.length < 10) {
      throw new Error('Telefone inválido para agendamento.');
    }
    const cleanText = input.text.trim().slice(0, 4000);
    if (!cleanText) {
      throw new Error('Digite o texto da mensagem agendada.');
    }
    const when = Date.parse(input.sendAt);
    if (!Number.isFinite(when)) {
      throw new Error('Data/hora do agendamento inválida.');
    }
    const item: ScheduledMessage = {
      id: crypto.randomUUID(),
      conversationId: input.conversationId || undefined,
      phone: digits,
      text: cleanText,
      sendAt: new Date(when).toISOString(),
      status: 'pending',
      createdAt: new Date(this.now()).toISOString(),
      createdBy: input.createdBy.trim().slice(0, 80) || 'admin'
    };
    this.state.scheduled.push(item);
    // Mantém no máximo 500 registros recentes
    if (this.state.scheduled.length > 500) {
      this.state.scheduled = this.state.scheduled.slice(-500);
    }
    this.persist();
    return item;
  }

  cancelScheduled(id: string): boolean {
    const item = this.state.scheduled.find((s) => s.id === id && s.status === 'pending');
    if (!item) return false;
    item.status = 'cancelled';
    this.persist();
    return true;
  }

  async runDueScheduled(): Promise<{ processed: number; sent: number; failed: number }> {
    if (this.flushing) return { processed: 0, sent: 0, failed: 0 };
    this.flushing = true;
    let processed = 0;
    let sent = 0;
    let failed = 0;
    try {
      const nowMs = this.now();
      let dirty = false;
      for (const item of this.state.scheduled) {
        if (item.status !== 'pending') continue;
        if (Date.parse(item.sendAt) > nowMs) continue;
        processed++;
        dirty = true;
        try {
          const ok = await this.sendToPhone({
            phone: item.phone,
            text: item.text,
            conversationId: item.conversationId
          });
          if (ok) {
            item.status = 'sent';
            item.sentAt = new Date(this.now()).toISOString();
            sent++;
          } else {
            item.status = 'failed';
            item.error = 'WhatsApp desconectado ou número indisponível.';
            failed++;
          }
        } catch (err) {
          item.status = 'failed';
          item.error = err instanceof Error ? err.message.slice(0, 160) : 'Falha ao enviar.';
          failed++;
        }
      }
      if (dirty) this.persist();
      return { processed, sent, failed };
    } finally {
      this.flushing = false;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.runDueScheduled();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
