import type { AiConfig } from './config.js';
import type { AiCompletionRequest, AiMessage, AiProvider, CopilotInput, CopilotSuggestion } from './contracts.js';
import { COPILOT_SYSTEM_INSTRUCTION, REPORT_ANALYST_INSTRUCTION } from './prompt.js';
import { polishCopilotText, readConversation, readingForPrompt } from './conversation-reading.js';
import { SDR_SYSTEM_INSTRUCTION } from './sdr.js';

export class AiDisabledError extends Error {
  constructor() {
    super('O Copiloto está desativado.');
    this.name = 'AiDisabledError';
  }
}

export class AiUnavailableError extends Error {
  constructor() {
    super('Nenhum provedor de IA está disponível ou configurado.');
    this.name = 'AiUnavailableError';
  }
}

function normalizeMessages(messages: AiMessage[]): AiMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('A conversa não possui mensagens para analisar.');
  return messages.slice(-20).map(message => {
    if (!message || (message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') {
      throw new Error('Contexto de conversa inválido.');
    }
    const content = message.content.trim().slice(0, 4000);
    if (!content) throw new Error('Contexto de conversa inválido.');
    return { role: message.role, content };
  });
}

const DEMO_SUGGESTION = 'Olá! Obrigado por entrar em contato. Para que eu possa orientar corretamente, poderia informar qual curso ou serviço deseja conhecer? Assim consigo direcionar seu atendimento com mais precisão.';

export function createCopilotService(input: {
  config: AiConfig;
  providers: { ollama: AiProvider; gemini: AiProvider };
  now?: () => Date;
  /** Base de conhecimento do negócio (produtos, objeções), já em texto. */
  /** Base de conhecimento da empresa (multiempresa; sem empresa = empresa 1). */
  knowledge?: (companyId?: string) => string;
}) {
  const now = input.now ?? (() => new Date());

  function candidates(): AiProvider[] {
    if (input.config.mode === 'ollama') return [input.providers.ollama];
    if (input.config.mode === 'gemini') return input.config.gemini.enabled ? [input.providers.gemini] : [];
    return [
      input.providers.ollama,
      ...(input.config.gemini.enabled ? [input.providers.gemini] : [])
    ];
  }

  return {
    async suggest(conversation: CopilotInput, signal?: AbortSignal): Promise<CopilotSuggestion> {
      if (!input.config.enabled) throw new AiDisabledError();

      // Modo de demonstração devolve texto fixo e não lê o contexto nem chama qualquer provedor.
      // É destinado apenas à homologação visual/funcional, não a atendimento real.
      if (input.config.demoMode) {
        if (signal?.aborted) throw new Error('Solicitação cancelada.');
        return {
          text: DEMO_SUGGESTION,
          provider: 'demo',
          model: 'resposta-fixa',
          createdAt: now().toISOString()
        };
      }

      const messages = normalizeMessages(conversation.messages);
      const base = input.knowledge?.(conversation.companyId).trim();
      const parts = [COPILOT_SYSTEM_INSTRUCTION];
      if (base) parts.push(`BASE DE CONHECIMENTO DO NEGÓCIO (informações oficiais e confiáveis, cadastradas pelo gestor; use-as para responder):\n${base}`);
      // A leitura vem por último: é o que o modelo deve ter mais "fresco" ao escrever.
      parts.push(readingForPrompt(readConversation(messages), { hasKnowledge: Boolean(base) }));
      const request: AiCompletionRequest = {
        systemInstruction: parts.join('\n\n'),
        messages,
        maxOutputTokens: 800,
        // Um pouco mais solto que o padrão para variar o jeito de escrever entre sugestões.
        temperature: 0.5
      };

      for (const provider of candidates()) {
        try {
          if (!await provider.isAvailable(signal)) continue;
          const text = await provider.generate(request, signal);
          if (!text.trim()) continue;
          return {
            text: polishCopilotText(text.trim()).slice(0, 4000),
            provider: provider.name,
            model: provider.model,
            createdAt: now().toISOString()
          };
        } catch {
          // Não registrar conteúdo, credenciais ou mensagens; no modo automático tenta o próximo provedor habilitado.
        }
      }
      throw new AiUnavailableError();
    },

    /**
     * Pré-atendimento (SDR): devolve o texto bruto do modelo (JSON pedido no prompt). Sem modo
     * demonstração: um texto fixo nunca deve ir ao cliente real. Quem chama valida a saída.
     */
    async sdr(messages: AiMessage[], context = '', signal?: AbortSignal, companyId?: string): Promise<string> {
      if (!input.config.enabled || input.config.demoMode) throw new AiDisabledError();
      const base = input.knowledge?.(companyId).trim();
      const request: AiCompletionRequest = {
        systemInstruction: `${SDR_SYSTEM_INSTRUCTION}\n\nBASE DE CONHECIMENTO (única fonte permitida):\n${base || '(vazia: passe para humano)'}${context ? `\n\n${context}` : ''}`,
        messages: normalizeMessages(messages),
        maxOutputTokens: 600,
        json: true
      };
      for (const provider of candidates()) {
        try {
          if (!await provider.isAvailable(signal)) continue;
          const text = await provider.generate(request, signal);
          if (text.trim()) return text;
          // Resposta vazia: tenta uma vez de novo no mesmo provedor antes do próximo.
          const retry = await provider.generate(request, signal);
          if (retry.trim()) return retry;
        } catch {
          // Sem registrar conteúdo; tenta o próximo provedor habilitado.
        }
      }
      throw new AiUnavailableError();
    },

    /**
     * Análise de um relatório do BI (Visão 360). Recebe só números agregados já em texto
     * (sem nomes de clientes, telefones ou mensagens). No modo demonstração devolve o
     * texto de reserva montado por regras, sem chamar provedor.
     */
    async analyzeReport(report: { report: string; fallback: string }, signal?: AbortSignal): Promise<CopilotSuggestion> {
      if (!input.config.enabled) throw new AiDisabledError();
      if (input.config.demoMode) {
        if (signal?.aborted) throw new Error('Solicitação cancelada.');
        return { text: report.fallback, provider: 'demo', model: 'analise-por-regras', createdAt: now().toISOString() };
      }
      const request: AiCompletionRequest = {
        systemInstruction: REPORT_ANALYST_INSTRUCTION,
        messages: [{ role: 'user', content: report.report.slice(0, 12000) }],
        maxOutputTokens: 900
      };
      for (const provider of candidates()) {
        try {
          if (!await provider.isAvailable(signal)) continue;
          const text = await provider.generate(request, signal);
          if (!text.trim()) continue;
          return { text: text.trim().slice(0, 6000), provider: provider.name, model: provider.model, createdAt: now().toISOString() };
        } catch {
          // Sem registrar conteúdo; tenta o próximo provedor habilitado.
        }
      }
      throw new AiUnavailableError();
    }
  };
}
