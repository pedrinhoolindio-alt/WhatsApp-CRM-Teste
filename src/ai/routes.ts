import express from 'express';
import { currentUser, type CrmUser } from '../auth.js';
import type { StoredConversation } from '../crm/types.js';
import type { CopilotSuggestion } from './contracts.js';
import { AiDisabledError, AiUnavailableError } from './service.js';

type AccessControl = {
  access(user: CrmUser, conversation: StoredConversation): 'full' | 'preview' | 'none';
};

type CopilotService = {
  suggest(input: { messages: Array<{ role: 'user' | 'assistant'; content: string }> }, signal?: AbortSignal): Promise<CopilotSuggestion>;
  analyzeReport?(input: { report: string; fallback: string }, signal?: AbortSignal): Promise<CopilotSuggestion>;
};

export function copilotRoutes(deps: {
  conversations: Map<string, StoredConversation>;
  access: AccessControl;
  service: CopilotService;
  getUser?: (req: express.Request) => CrmUser;
  /** Análise pronta: o servidor guarda o calor do negócio e a etapa da conversa. */
  onAnalysis?: (conversationId: string, text: string) => void;
  /** BI da Visão 360: quem pode pedir análise de relatório (reports.view). */
  canViewReports?: (user: CrmUser) => boolean;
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
      const suggestion = await deps.service.suggest({ messages }, controller.signal);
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

  // Análise por IA de um relatório do BI (Visão 360). O corpo traz só números agregados em
  // texto, montados pela tela a partir dos dados que a própria conta já vê; nenhum nome de
  // cliente, telefone ou mensagem. A rota não grava nada e não envia nada ao WhatsApp.
  const activeReportByUser = new Set<string>();
  const reportPeriods = new Set(['7d', '30d', '90d', 'mes', 'ano', 'tudo']);
  const reportKpis = new Set(['leads', 'matriculas', 'conversao', 'qualificacao', 'abertos', 'atendimentos', 'primeira_resposta', 'aguardando', 'tarefas_concluidas', 'tarefas_prazo', 'tarefas_atrasadas']);
  const safeMetricNumber = (value: unknown): value is number | null =>
    value === null || (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000_000);
  function normalizeReportPayload(value: unknown): { period: string; metrics: Array<{ id: string; current: number | null; previous: number | null; numerator: number | null; denominator: number | null }> } | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const input = value as Record<string, unknown>;
    if (Object.keys(input).some(key => !['period', 'metrics'].includes(key))) return null;
    if (typeof input.period !== 'string' || !reportPeriods.has(input.period)) return null;
    if (!Array.isArray(input.metrics) || input.metrics.length < 1 || input.metrics.length > 20) return null;
    const seen = new Set<string>();
    const metrics: Array<{ id: string; current: number | null; previous: number | null; numerator: number | null; denominator: number | null }> = [];
    for (const item of input.metrics) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const metric = item as Record<string, unknown>;
      if (Object.keys(metric).some(key => !['id', 'current', 'previous', 'numerator', 'denominator'].includes(key))) return null;
      if (typeof metric.id !== 'string' || !reportKpis.has(metric.id) || seen.has(metric.id)) return null;
      if (!safeMetricNumber(metric.current) || !safeMetricNumber(metric.previous)) return null;
      const numerator = metric.numerator === undefined ? null : metric.numerator;
      const denominator = metric.denominator === undefined ? null : metric.denominator;
      if (!safeMetricNumber(numerator) || !safeMetricNumber(denominator)) return null;
      seen.add(metric.id);
      metrics.push({ id: metric.id, current: metric.current, previous: metric.previous, numerator, denominator });
    }
    return { period: input.period, metrics };
  }

  router.post('/api/ai/report-analysis', async (req, res) => {
    const user = getUser(req);
    if (!deps.canViewReports?.(user) || !deps.service.analyzeReport) return res.status(403).json({ error: 'Sua conta não vê relatórios.' });
    const payload = normalizeReportPayload(req.body);
    if (!payload) return res.status(400).json({ error: 'Envie somente indicadores agregados válidos para análise.' });
    // O servidor monta o contexto a partir de uma allowlist. Nenhum texto, rótulo de dimensão,
    // nome, telefone, mensagem ou campo livre recebido do navegador é encaminhado ao provedor.
    const report = [
      `period=${payload.period}`,
      ...payload.metrics.map(metric => `${metric.id}: current=${metric.current}; previous=${metric.previous}; numerator=${metric.numerator}; denominator=${metric.denominator}`)
    ].join('\n');
    const fallback = 'Análise demonstrativa baseada somente nos indicadores agregados enviados.';
    if (activeReportByUser.has(user.id)) return res.status(429).json({ error: 'Já existe uma análise em andamento. Aguarde.' });
    activeReportByUser.add(user.id);
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const analysis = await deps.service.analyzeReport({ report, fallback }, controller.signal);
      if (controller.signal.aborted || res.destroyed) return;
      if (!deps.canViewReports(getUser(req))) return res.status(403).json({ error: 'Sua conta não vê relatórios.' });
      return res.json({ analysis });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      if (error instanceof AiDisabledError) return res.status(503).json({ error: 'A IA está desativada neste ambiente.', code: 'ai_disabled' });
      if (error instanceof AiUnavailableError) return res.status(503).json({ error: 'O serviço de IA está indisponível no momento.', code: 'ai_unavailable' });
      return res.status(502).json({ error: 'Não foi possível gerar a análise. Tente novamente.' });
    } finally {
      activeReportByUser.delete(user.id);
    }
  });

  return router;
}
