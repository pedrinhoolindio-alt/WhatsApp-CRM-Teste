// F1.8 (ADR-002, seção 7): textos da tela de consulta da auditoria, sem React, para testar.

export type AuditRow = {
  id: string; at: string; actor: { id: string; kind: string }; action: string;
  target: { type: string; id: string }; phase: 'intent' | 'outcome'; result: string;
  requestId: string; conversationId?: string; details?: Record<string, unknown>;
};

export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'accounts.access': 'Acesso à gestão de contas',
  'accounts.reauth': 'Confirmação de senha',
  'accounts.create': 'Conta criada',
  'accounts.rename': 'Nome da conta alterado',
  'accounts.permissions': 'Permissões alteradas',
  'accounts.deactivate': 'Conta desativada',
  'accounts.reactivate': 'Conta reativada',
  'accounts.reset_password': 'Nova senha temporária',
  'accounts.revoke_sessions': 'Sessões encerradas',
  'accounts.unlock': 'Espera de tentativas zerada',
  'accounts.company_admin': 'Administrador da empresa alterado',
  'companies.create': 'Empresa cadastrada',
  'companies.rename': 'Nome da empresa alterado',
  'companies.deactivate': 'Empresa suspensa',
  'companies.reactivate': 'Empresa reativada',
  'companies.brand': 'Nome ou logo da empresa alterado',
  'auth.login': 'Login',
  'auth.logout': 'Saída',
  'auth.password_change': 'Troca de senha',
  'conversations.claim': 'Conversa assumida',
  'conversations.assign': 'Conversa transferida',
  'conversations.status': 'Status alterado',
  'conversations.observations.update': 'Observações internas atualizadas',
  'messages.send': 'Mensagem enviada',
  'messages.send_media': 'Arquivo enviado',
  'whatsapp.connect': 'WhatsApp conectado',
  'whatsapp.disconnect': 'WhatsApp desconectado',
  'whatsapp.line_add': 'Número de WhatsApp cadastrado',
  'whatsapp.line_update': 'Número de WhatsApp renomeado',
  'whatsapp.line_on': 'Número de WhatsApp ligado',
  'whatsapp.line_off': 'Número de WhatsApp desligado',
  'whatsapp.line_remove': 'Número de WhatsApp removido',
  'access.denied': 'Acesso recusado',
  'audit.view': 'Consulta à auditoria',
  'kanban.migrate': 'Kanban antigo migrado',
  'settings.update': 'Horário ou limites dos alertas alterados',
  'deals.create': 'Negócio criado',
  'deals.update': 'Negócio alterado',
  'deals.stage': 'Etapa do negócio alterada',
  'deals.sale': 'Venda registrada no negócio',
  'activities.create': 'Atividade registrada',
  'activities.update': 'Atividade alterada',
  'activities.delete': 'Nota excluída',
  'activities.cadence': 'Cadência de follow-up criada',
  'reports.ai_analysis': 'Análise de relatório por IA',
  'reports.export_pdf': 'Relatório baixado em PDF'
});

export const AUDIT_RESULT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  pending: 'Iniciada', ok: 'Concluída', denied: 'Recusada', error: 'Falhou', unknown: 'Incerta (queda antes do fim)'
});

export const actionLabel = (action: string) => AUDIT_ACTION_LABELS[action] ?? action;
export const resultLabel = (result: string) => AUDIT_RESULT_LABELS[result] ?? result;

/** Nome de quem fez: administrador geral, conta conhecida ou o id. */
export function actorLabel(actor: { id: string; kind: string }, names: Record<string, string>): string {
  if (actor.kind === 'admin') return names[actor.id] ? `${names[actor.id]} (administrador)` : 'Administrador';
  return names[actor.id] ?? actor.id;
}

/** Detalhes em texto curto, só com os campos que a auditoria guarda (lista fechada no servidor). */
export function detailsText(row: AuditRow, names: Record<string, string>): string {
  const d = row.details ?? {};
  const who = (id: unknown) => (typeof id === 'string' ? names[id] ?? id : id === null ? 'fila' : '');
  const parts: string[] = [];
  if ('statusBefore' in d || 'statusAfter' in d) parts.push(`status ${d.statusBefore ?? '?'} → ${d.statusAfter ?? '?'}`);
  if ('assignedBefore' in d || 'assignedAfter' in d) parts.push(`responsável ${who(d.assignedBefore) || 'fila'} → ${who(d.assignedAfter) || 'fila'}`);
  if (Array.isArray(d.permissionsAfter)) parts.push(`permissões: ${(d.permissionsAfter as string[]).length}`);
  if (typeof d.active === 'boolean') parts.push(d.active ? 'ativa' : 'inativa');
  if (typeof d.kind === 'string' && row.action === 'messages.send_media') parts.push(`tipo ${d.kind}`);
  if (typeof d.route === 'string') parts.push(`rota ${d.route}`);
  if (typeof d.cardsSuggestion === 'number') parts.push(`cartões: ${d.cardsSame ?? 0} iguais, ${d.cardsSuggestion} sugestões, ${d.cardsUnmatched ?? 0} sem par`);
  if ('stageBefore' in d || 'stageAfter' in d) parts.push(`etapa ${d.stageBefore ?? '?'} → ${d.stageAfter ?? '?'}`);
  if ('ownerBefore' in d || 'ownerAfter' in d) parts.push(`responsável ${who(d.ownerBefore) || 'ninguém'} → ${who(d.ownerAfter) || 'ninguém'}`);
  if (typeof d.done === 'boolean') parts.push(d.done ? 'marcada como feita' : 'reaberta');
  if (Array.isArray(d.changed)) parts.push(`alterado: ${(d.changed as string[]).join(', ')}`);
  if (typeof d.code === 'string') parts.push(`código ${d.code}`);
  if (typeof d.messageId === 'string') parts.push(`mensagem ${d.messageId}`);
  return parts.join(' · ');
}

/** Monta a URL da consulta só com filtros preenchidos. */
export function auditQueryUrl(filters: { month?: string; action?: string; result?: string; actorId?: string; conversationId?: string; page?: number; pageSize?: number }): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '' && value !== null) params.set(key, String(value));
  const query = params.toString();
  return '/api/admin/audit' + (query ? '?' + query : '');
}
