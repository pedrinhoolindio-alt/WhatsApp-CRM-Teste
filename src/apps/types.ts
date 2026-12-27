// Contratos genéricos Multi-App do CRM: permite plugar o Quasar Studio hoje
// e novos apps no futuro usando o mesmo motor de fluxo WhatsApp, PIX e disparos.

export type PlanCode = 'imagem' | 'video' | 'narracao';

export type AppCatalog = {
  app: string;
  teste_dias: number;
  teste_narrados: number;
  precos: Record<string, Record<string, number>>;
  preco_credito_centavos: number | null;
  // Preço de cada crédito por plano. Sem preço no Studio, aquele crédito não é vendido.
  precos_creditos_centavos?: Partial<Record<PlanCode, number>> | null;
  creditos_minimo_compra?: number;
  creditos_validade_dias?: number;
  pacotes_creditos: Array<{ creditos: number; centavos: number }>;
  creditos_por_mes: Record<string, number>;
};

export type AppClientRecord = {
  id: string;
  nome: string;
  email: string;
  fone: string | null;
  ativo: boolean;
  revendedor: boolean;
  eh_direto: boolean;
  revendedor_pai: string | null;
  plano: 'teste' | PlanCode;
  vence_em: string | null;
  creditos: number;
  creditos_por_plano?: Record<PlanCode, number>;
  creditos_valem_ate?: string | null;
  planos_revenda?: PlanCode[];
  mensalidade_em_dia?: boolean;
  politica_aceita?: boolean;
  politica_versao?: string | null;
  teste_videos: number;
  senha_criada: boolean;
  ultimo_acesso: string | null;
  link_ate: string | null;
  situacao: 'ativo' | 'teste' | 'vencido' | 'bloqueado';
};

export type AppClientLookup = {
  encontrado: boolean;
  ja_testou: boolean;
  cliente?: AppClientRecord;
};

export type AppTrialConfirmed = {
  id: string;
  codigo_convite: string;
  link_acesso: string;
  vence_em: string;
  teste_dias: number;
  teste_narrados: number;
};

export type AppPixCharge = {
  cobranca_id?: string;
  pagamento_id: string;
  status: string;
  valor_centavos: number;
  descricao: string;
  pix_copia_cola: string | null;
  qr_base64: string | null;
  ticket_url: string | null;
  expira_em: string;
};

export type AppExpiryReminderItem = {
  id: string;
  nome: string;
  email: string;
  fone: string | null;
  plano: 'teste' | PlanCode;
  revendedor: boolean;
  vence_em: string | null;
  teste_videos: number;
  dias_restantes: number | null;
  mensalidade_em_dia?: boolean;
  creditos?: number;
  creditos_por_plano?: Record<PlanCode, number>;
  // Validade do lote que vence primeiro e quantos créditos vencem nele
  creditos_valem_ate?: string | null;
  creditos_vencendo?: number;
  dias_creditos?: number | null;
  // Créditos que venceram nos últimos 3 dias
  creditos_vencidos?: number;
  creditos_vencidos_em?: string | null;
};

export type AppPaymentApprovedPayload = {
  evento: 'pagamento_aprovado';
  app?: string;
  tipo: 'plano' | 'creditos';
  origem?: string;
  pagamento_id: string;
  cliente_id?: string;
  nome: string;
  email?: string;
  fone: string | null;
  plano?: PlanCode;
  meses?: number;
  vence_em?: string | null;
  creditos?: number;
  saldo?: number;
  valor_centavos: number;
};

export type AppOwnerAlertMotivo =
  | 'valor_diferente'
  | 'pagamento_em_dobro'
  | 'sem_cadastro'
  | 'pagou_bloqueado'
  | 'devolucao'
  | 'devolucao_parcial'
  | 'contestacao';

export type AppOwnerAlertPayload = {
  evento: 'aviso_dono';
  motivo: AppOwnerAlertMotivo | string;
  pagamento_id: string;
  cobranca_id?: string;
  cliente_id?: string;
  nome?: string;
  email?: string;
  fone?: string | null;
  tipo?: 'plano' | 'creditos';
  plano?: PlanCode;
  meses?: number;
  creditos?: number;
  valor_centavos?: number;
  valor_esperado?: number;
};

export type AppAbuseAlertPayload = {
  evento: 'alerta_uso_indevido';
  app?: string;
  alerta_id: string;
  motivo: string;
  cliente_id?: string;
  nome?: string;
  email?: string | null;
  fone?: string | null;
  detalhe?: string | null;
};

export type AppWebhookPayload = AppPaymentApprovedPayload | AppOwnerAlertPayload | AppAbuseAlertPayload;
export type AppPaymentWebhookPayload = AppPaymentApprovedPayload;

export type AppChargeCheckResult = {
  situacao: 'aberta' | 'paga' | 'vencida' | 'cancelada' | 'conferir' | 'nenhuma';
  tipo?: 'plano' | 'creditos';
  plano?: PlanCode;
  meses?: number;
  creditos?: number;
  vence_em?: string | null;
  expira_em?: string | null;
};

export interface AppConnector {
  readonly id: string;
  readonly name: string;
  readonly triggers: readonly string[];
  /** Assuntos de outro produto com nome parecido: mensagem que fala deles não abre este fluxo. */
  readonly ignoreTriggers?: readonly string[];
  isConfigured(): boolean;
  verifyWebhookKey(received: string): boolean;
  getCatalog(): Promise<AppCatalog>;
  lookupClient(input: { email?: string; phone?: string }): Promise<AppClientLookup>;
  sendEmailOtp(input: { name: string; email: string; phone: string }): Promise<{ enviado: boolean; expira_em: string }>;
  confirmTrial(input: { name: string; email: string; phone: string; code: string }): Promise<AppTrialConfirmed>;
  acceptResellerPolicy(input: { clientId: string; version: string; phone: string }): Promise<{ id: string; politica_versao: string; politica_aceita_em: string }>;
  generateAccessLink(clientId: string): Promise<{ id: string; codigo_convite: string; link_acesso: string }>;
  createPix(input: {
    clientId: string;
    type: 'plano' | 'creditos';
    plan?: PlanCode;
    months?: number;
    credits?: number;
  }): Promise<AppPixCharge>;
  checkAlreadyPaid(clientId: string): Promise<AppChargeCheckResult>;
  reconcilePayments(): Promise<{ ok: boolean; falhas: number; avisos: number }>;
  listExpiryReminders(): Promise<AppExpiryReminderItem[]>;
}

export class AppConnectorError extends Error {
  status: number;
  motivo?: string;
  constructor(status: number, message: string, motivo?: string) {
    super(message);
    this.name = 'AppConnectorError';
    this.status = status;
    this.motivo = motivo;
  }
}
