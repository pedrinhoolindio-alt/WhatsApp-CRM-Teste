import { companyOfId } from '../crm/company-scope.js';
import express from 'express';
import { currentUser, type CrmUser } from '../auth.js';
import type { StoredConversation } from '../crm/types.js';
import type { CopilotSuggestion } from './contracts.js';
import { AiDisabledError, AiUnavailableError } from './service.js';
import { buildReportText, rulesAnalysis, validateReportPayload, type ReportContext } from './report-analysis.js';
import { beginAudit } from '../crm/audited.js';
import type { AuditLog } from '../ops/audit-log.js';

type AccessControl = {
  access(user: CrmUser, conversation: StoredConversation): 'full' | 'preview' | 'none';
};

type CopilotService = {
  suggest(input: { messages: Array<{ role: 'user' | 'assistant'; content: string }>; companyId?: string }, signal?: AbortSignal): Promise<CopilotSuggestion>;
  analyzeReport?(input: { report: string; fallback: string }, signal?: AbortSignal): Promise<CopilotSuggestion>;
};

export function copilotRoutes(deps: {
  conversations: Map<string, StoredConversation>;
  access: AccessControl;
  service: CopilotService;
  getUser?: (req: express.Request) => CrmUser;
  /** Análise pronta: o servidor guarda o calor do negócio e a etapa da conversa. */
  onAnalysis?: (conversationId: string, text: string) => void;
  /** BI da Visão 360: quem pode pedir análise de relatório (só o administrador geral). */
  canViewReports?: (user: CrmUser) => boolean;
  /** Resolve rótulos do cruzamento (contas, cursos) sem confiar no navegador. */
  reportContext?: ReportContext | ((user: CrmUser) => ReportContext);
  audit?: AuditLog;
}) {
  const router = express.Router();
  const activeByConversation = new Set<string>();
  const activeByUser = new Map<string, number>();
  const getUser = deps.getUser ?? currentUser;
  const maxActivePerUser = 2;

  router.post('/api/ai/suggest', async (req, res) => {
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId.trim() : '';
    if (!conversationId || conversationId.length > 200) {
      return res.status(400).json({ error: 'Informe uma conversa válida.' });
    }

    const user = getUser(req);
    const conversation = deps.conversations.get(conversationId);
    // 404 uniforme: não revela se existe conversa fora do escopo do usuário.
    if (!conversation || deps.access.access(user, conversation) !== 'full') {
      return res.status(404).json({ error: 'Conversa não encontrada.' });
    }

    // Conteúdo, papel e histórico vêm exclusivamente do armazenamento em memória do servidor.
    // O cliente só pode indicar qual conversa quer usar; mensagens enviadas no body são ignoradas.
    const messages = conversation.messages
      .slice(-20)
      .filter(message => typeof message.text === 'string' && message.text.trim().length > 0)
      .map(message => ({
        role: message.fromMe ? 'assistant' as const : 'user' as const,
        content: message.text.trim().slice(0, 4000)
      }));

    if (messages.length === 0) return res.status(400).json({ error: 'A conversa não possui mensagens de texto para analisar.' });

    const userId = user.id;
    const activeForUser = activeByUser.get(userId) ?? 0;
    if (activeByConversation.has(conversationId)) {
      return res.status(409).json({ error: 'Já existe uma sugestão em andamento para esta conversa.' });
    }
    if (activeForUser >= maxActivePerUser) {
      return res.status(429).json({ error: 'Limite de solicitações simultâneas atingido. Tente novamente.' });
    }

    activeByConversation.add(conversationId);
    activeByUser.set(userId, activeForUser + 1);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      // Revalida o escopo imediatamente antes de chamar o provedor.
      const currentConversation = deps.conversations.get(conversationId);
      if (!currentConversation || deps.access.access(getUser(req), currentConversation) !== 'full') {
        return res.status(404).json({ error: 'Conversa não encontrada.' });
      }
      const suggestion = await deps.service.suggest({ messages, companyId: companyOfId(conversationId) }, controller.signal);
      if (controller.signal.aborted || res.destroyed) return;

      // Permissões podem mudar enquanto o provedor está gerando. Nunca entregar
      // uma sugestão com base em uma autorização que já foi revogada.
      const latestConversation = deps.conversations.get(conversationId);
      if (!latestConversation || deps.access.access(getUser(req), latestConversation) !== 'full') {
        return res.status(404).json({ error: 'Conversa não encontrada.' });
      }

      try { deps.onAnalysis?.(conversationId, suggestion.text); } catch { /* o calor é extra; a sugestão segue */ }
      // Resposta apenas para revisão humana. Esta rota nunca envia mensagens ao WhatsApp.
      return res.json({ suggestion });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      if (error instanceof AiDisabledError) {
        return res.status(503).json({ error: 'O Copiloto está desativado neste ambiente.' });
      }
      if (error instanceof AiUnavailableError) {
        return res.status(503).json({ error: 'O serviço de sugestões está indisponível no momento.' });
      }
      return res.status(502).json({ error: 'Não foi possível gerar uma sugestão. Tente novamente.' });
    } finally {
      activeByConversation.delete(conversationId);
      const remaining = (activeByUser.get(userId) ?? 1) - 1;
      if (remaining > 0) activeByUser.set(userId, remaining);
      else activeByUser.delete(userId);
    }
  });

  // Análise por IA de um relatório do BI (Visão 360). O corpo é um payload ESTRUTURADO
  // (ids de KPI, números e chaves de dimensão) validado por allowlist em report-analysis.ts;
  // campo extra ou texto livre é recusado. O texto que vai ao provedor é montado aqui, no
  // servidor. Cada análise e cada PDF ficam na auditoria (sem números nem nomes, só o tipo).
  // Com a IA desligada ou fora do ar, devolve a análise por regras (provider 'regras').
  const activeReportByUser = new Set<string>();
  router.post('/api/ai/report-analysis', async (req, res) => {
    const user = getUser(req);
    if (!deps.canViewReports?.(user) || !deps.service.analyzeReport || !deps.reportContext) return res.status(403).json({ error: 'Sua conta não vê relatórios.' });
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'report' && k !== 'purpose')) return res.status(400).json({ error: 'Relatório inválido para análise.' });
    const purpose = body.purpose === 'pdf' ? 'pdf' : body.purpose === 'screen' ? 'screen' : null;
    if (!purpose) return res.status(400).json({ error: 'Informe se a análise é para a tela ou para o PDF.' });
    const reportContext = typeof deps.reportContext === 'function' ? deps.reportContext(user) : deps.reportContext;
    if (!reportContext) return res.status(503).json({ error: 'Contexto do relatório indisponível.' });
    const checked = validateReportPayload(body.report, reportContext);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    if (activeReportByUser.has(user.id)) return res.status(429).json({ error: 'Já existe uma análise em andamento. Aguarde.' });
    const step = beginAudit(deps.audit, res, user, {
      action: purpose === 'pdf' ? 'reports.export_pdf' : 'reports.ai_analysis',
      target: { type: 'report', id: 'visao360' },
      details: { period: checked.value.period, kpis: checked.value.kpis.map(k => k.id), dimension: checked.value.breakdown?.dim ?? 'nenhuma', sample: checked.value.sample }
    });
    if (!step) return; // auditoria indisponível: 503 já respondido (falha fechada)
    activeReportByUser.add(user.id);
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    const fallback = rulesAnalysis(checked.value);
    const now = new Date().toISOString();
    try {
      let analysis: CopilotSuggestion | { text: string; provider: 'regras'; model: string; createdAt: string };
      try {
        analysis = await deps.service.analyzeReport({ report: buildReportText(checked.value, reportContext), fallback }, controller.signal);
      } catch (error) {
        if (!(error instanceof AiDisabledError) && !(error instanceof AiUnavailableError)) throw error;
        analysis = { text: fallback, provider: 'regras', model: error instanceof AiDisabledError ? 'ia-desligada' : 'ia-indisponivel', createdAt: now };
      }
      if (controller.signal.aborted || res.destroyed) { step.error('aborted'); return; }
      if (!deps.canViewReports(getUser(req))) { step.error('revoked'); return res.status(403).json({ error: 'Sua conta não vê relatórios.' }); }
      step.ok({ provider: analysis.provider });
      return res.json({ analysis });
    } catch {
      step.error('provider_failed');
      if (controller.signal.aborted || res.destroyed) return;
      return res.json({ analysis: { text: fallback, provider: 'regras', model: 'falha-no-provedor', createdAt: now } });
    } finally {
      activeReportByUser.delete(user.id);
    }
  });

  return router;
}
