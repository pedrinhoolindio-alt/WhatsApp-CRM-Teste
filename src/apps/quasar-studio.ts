// Conector do Quasar Studio para o CRM Multi-App.
// Comunica servidor ↔ servidor com as Edge Functions `clientes` e `mercado-pago` do Supabase
// usando a chave compartilhada `QUASAR_CRM_API_KEY` (header `X-Quasar-Crm-Key`).
import crypto from 'node:crypto';
import {
  AppConnectorError,
  type AppCatalog,
  type AppClientLookup,
  type AppConnector,
  type AppExpiryReminderItem,
  type AppPixCharge,
  type AppTrialConfirmed,
  type PlanCode
} from './types.js';

export type QuasarConnectorOptions = {
  supabaseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const DEFAULT_SUPABASE_URL = 'https://hwstdgykminhggfrkwhn.supabase.co';

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function normalizeBrPhone(raw: string | undefined | null): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  const trimmed = (digits.length === 12 || digits.length === 13) && digits.startsWith('55')
    ? digits.slice(2)
    : digits.replace(/^0+/, '');
  if (trimmed.length === 10 && /^[6-9]/.test(trimmed[2])) {
    return trimmed.slice(0, 2) + '9' + trimmed.slice(2);
  }
  return trimmed;
}

export function createQuasarStudioConnector(options: QuasarConnectorOptions = {}): AppConnector {
  const baseUrl = (options.supabaseUrl ?? process.env.QUASAR_SUPABASE_URL ?? DEFAULT_SUPABASE_URL).trim().replace(/\/$/, '');
  const apiKey = (options.apiKey ?? process.env.QUASAR_CRM_API_KEY ?? '').trim();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function postFunction<T>(fnName: 'clientes' | 'mercado-pago', payload: Record<string, unknown>): Promise<T> {
    if (!apiKey) {
      throw new AppConnectorError(503, 'Integração do Quasar Studio não configurada (QUASAR_CRM_API_KEY).', 'nao_configurado');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}/functions/v1/${fnName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Quasar-Crm-Key': apiKey
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const data = await response.json().catch(() => ({})) as Record<string, unknown>;
      if (!response.ok) {
        throw new AppConnectorError(
          response.status,
          typeof data.erro === 'string' && data.erro ? data.erro : 'Falha ao comunicar com o Quasar Studio.',
          typeof data.motivo === 'string' ? data.motivo : undefined
        );
      }
      return data as T;
    } catch (err) {
      if (err instanceof AppConnectorError) throw err;
      throw new AppConnectorError(502, 'Não foi possível conectar ao Quasar Studio agora.', 'rede');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    id: 'quasar-studio',
    name: 'Quasar Studio',
    triggers: [
      'quasar',
      'quasar studio',
      'teste quasar',
      'testar quasar',
      'assinar quasar',
      'renovar quasar',
      'revenda quasar',
      'creditos quasar',
      'créditos quasar',
      'ja paguei',
      'já paguei'
    ],
    // Quasar Play é outro produto atendido no mesmo WhatsApp
    ignoreTriggers: ['quasar play'],
    isConfigured() {
      return Boolean(baseUrl && apiKey);
    },
    verifyWebhookKey(received: string) {
      return Boolean(apiKey) && constantTimeEqual(apiKey, received.trim());
    },
    async getCatalog(): Promise<AppCatalog> {
      return postFunction<AppCatalog>('clientes', { acao: 'crm_catalogo' });
    },
    async lookupClient(input: { email?: string; phone?: string }): Promise<AppClientLookup> {
      return postFunction<AppClientLookup>('clientes', {
        acao: 'crm_consultar',
        email: input.email?.trim().toLowerCase() || undefined,
        fone: input.phone ? normalizeBrPhone(input.phone) : undefined
      });
    },
    async sendEmailOtp(input: { name: string; email: string; phone: string }) {
      return postFunction<{ enviado: boolean; expira_em: string }>('clientes', {
        acao: 'crm_enviar_codigo',
        nome: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        fone: normalizeBrPhone(input.phone)
      });
    },
    async confirmTrial(input: { name: string; email: string; phone: string; code: string }): Promise<AppTrialConfirmed> {
      return postFunction<AppTrialConfirmed>('clientes', {
        acao: 'crm_confirmar_teste',
        nome: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        fone: normalizeBrPhone(input.phone),
        codigo: input.code.replace(/\D/g, '')
      });
    },
    async acceptResellerPolicy(input: { clientId: string; version: string; phone: string }) {
      return postFunction<{ id: string; politica_versao: string; politica_aceita_em: string }>('clientes', {
        acao: 'crm_aceitar_politica',
        id: input.clientId,
        versao: input.version,
        fone: normalizeBrPhone(input.phone)
      });
    },
    async generateAccessLink(clientId: string) {
      return postFunction<{ id: string; codigo_convite: string; link_acesso: string }>('clientes', {
        acao: 'crm_link',
        id: clientId
      });
    },
    async createPix(input: {
      clientId: string;
      type: 'plano' | 'creditos';
      plan?: PlanCode;
      months?: number;
      credits?: number;
    }): Promise<AppPixCharge> {
      return postFunction<AppPixCharge>('mercado-pago', {
        acao: 'criar_pix',
        cliente_id: input.clientId,
        tipo: input.type,
        plano: input.plan,
        meses: input.months,
        creditos: input.credits
      });
    },
    async checkAlreadyPaid(clientId: string) {
      return postFunction<{
        situacao: 'aberta' | 'paga' | 'vencida' | 'cancelada' | 'conferir' | 'nenhuma';
        tipo?: 'plano' | 'creditos';
        plano?: PlanCode;
        meses?: number;
        creditos?: number;
        vence_em?: string | null;
        expira_em?: string | null;
      }>('mercado-pago', {
        acao: 'ja_paguei',
        cliente_id: clientId
      });
    },
    async reconcilePayments() {
      return postFunction<{ ok: boolean; falhas: number; avisos: number }>('mercado-pago', {
        acao: 'conferir'
      });
    },
    async listExpiryReminders(): Promise<AppExpiryReminderItem[]> {
      const res = await postFunction<{ clientes: AppExpiryReminderItem[] }>('clientes', { acao: 'crm_avisos' });
      return Array.isArray(res.clientes) ? res.clientes : [];
    }
  };
}
