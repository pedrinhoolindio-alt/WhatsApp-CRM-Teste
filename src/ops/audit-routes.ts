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

function text(value: unknown, max = 128): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

export function auditRoutes({ audit, now = () => new Date() }: { audit: AuditLog; now?: () => Date }) {
  const router = express.Router();

  router.get('/api/admin/audit', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role !== 'admin') {
      audit.denied({ actor: { id: user?.id ?? 'desconhecido', kind: 'user' }, action: 'audit.view', target: { type: 'session', id: 'audit' } });
      return res.status(403).json({ error: 'Somente o administrador geral consulta a auditoria.' });
    }
    const current = now();
    const month = text(req.query.month, 7) ?? `${current.getUTCFullYear()}-${String(current.getUTCMonth() + 1).padStart(2, '0')}`;
    const action = text(req.query.action, 64);
    const result = text(req.query.result, 16);
    if (action && !(AUDIT_ACTIONS as readonly string[]).includes(action)) return res.status(400).json({ error: 'Ação desconhecida.' });
    if (result && !RESULTS.includes(result)) return res.status(400).json({ error: 'Resultado desconhecido.' });
    const page = Number(req.query.page ?? 1);
    const pageSize = Number(req.query.pageSize ?? 50);
    if (!Number.isFinite(page) || !Number.isFinite(pageSize)) return res.status(400).json({ error: 'Página inválida.' });
    try {
      const data = audit.query({ month, action, result, actorId: text(req.query.actorId), conversationId: text(req.query.conversationId), page, pageSize });
      return res.json({ ...data, months: audit.months(), actions: AUDIT_ACTIONS });
    } catch (error) {
      if (error instanceof RangeError) return res.status(400).json({ error: error.message });
      console.error('[CRM][audit] Falha ao consultar a auditoria.');
      return res.status(500).json({ error: 'Não foi possível ler a auditoria agora.' });
    }
  });

  return router;
}
