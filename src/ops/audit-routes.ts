// F1.8 (ADR-002, seção 7): consulta da auditoria, só para o administrador geral
// (capacidade audit.view, que nenhuma caixa concede). Somente leitura: GET /api/admin/audit.
//
// Filtros: month (AAAA-MM, padrão = mês atual em UTC), action, result, actorId,
// conversationId, page, pageSize (até 200). Eventos do mais novo para o mais antigo.
// Recusa a quem não é o administrador geral: 403 e uma linha `audit.view` denied.
import express from 'express';
import { currentUser } from '../auth.js';
import { AUDIT_ACTIONS, type AuditLog } from './audit-log.js';

const RESULTS = ['pending', 'ok', 'denied', 'error', 'unknown'];

class BadQuery extends Error {}

/**
 * Valor de um filtro: ausente/vazio = undefined; string única até `max` caracteres. Nunca trunca:
 * parâmetro repetido (array), objeto ou texto longo demais é recusado (400).
 */
function param(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadQuery('Parâmetro inválido.');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw new BadQuery('Parâmetro longo demais.');
  return trimmed;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function auditRoutes({ audit, now = () => new Date() }: { audit: AuditLog; now?: () => Date }) {
  const router = express.Router();

  router.get('/api/admin/audit', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role !== 'admin' || user.kind === 'user') {
      audit.denied({ actor: { id: user?.id ?? 'desconhecido', kind: 'user' }, action: 'audit.view', target: { type: 'session', id: 'audit' } });
      return res.status(403).json({ error: 'Somente o administrador geral consulta a auditoria.' });
    }
    let month: string, action: string | undefined, result: string | undefined, actorId: string | undefined, conversationId: string | undefined, page: number, pageSize: number;
    try {
      const current = now();
      month = param(req.query.month, 7) ?? `${current.getUTCFullYear()}-${String(current.getUTCMonth() + 1).padStart(2, '0')}`;
      if (!MONTH.test(month)) throw new BadQuery('Mês inválido. Use AAAA-MM.');
      action = param(req.query.action, 64);
      result = param(req.query.result, 16);
      actorId = param(req.query.actorId, 128);
      conversationId = param(req.query.conversationId, 128);
      if (action && !(AUDIT_ACTIONS as readonly string[]).includes(action)) throw new BadQuery('Ação desconhecida.');
      if (result && !RESULTS.includes(result)) throw new BadQuery('Resultado desconhecido.');
      const rawPage = param(req.query.page, 6);
      const rawSize = param(req.query.pageSize, 3);
      if ((rawPage && !/^\d+$/.test(rawPage)) || (rawSize && !/^\d+$/.test(rawSize))) throw new BadQuery('Página inválida.');
      page = Number(rawPage ?? 1);
      pageSize = Number(rawSize ?? 50);
    } catch (error) {
      if (error instanceof BadQuery) return res.status(400).json({ error: error.message });
      throw error;
    }
    try {
      const data = audit.query({ month, action, result, actorId, conversationId, page, pageSize });
      return res.json({ ...data, months: audit.months(), actions: AUDIT_ACTIONS });
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).json({ error: error.message });
      console.error('[CRM][audit] Falha ao consultar a auditoria.');
      return res.status(500).json({ error: 'Não foi possível ler a auditoria agora.' });
    }
  });

  return router;
}
