import { readAiConfig } from '../src/ai/config.ts';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function safeModelList(payload) {
  return Array.isArray(payload?.models)
    ? payload.models
        .map(model => typeof model?.name === 'string' ? model.name : '')
        .filter(Boolean)
    : [];
}

/**
 * Diagnóstico somente de leitura: consulta /api/tags do Ollama.
 * Nunca chama /api/chat, nunca gera texto e nunca imprime chaves.
 */
export async function runCopilotDiagnostics({ env = process.env, fetcher = fetch } = {}) {
  const config = readAiConfig(env);
  const url = new URL(config.ollama.baseUrl);
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  const allowRemote = env.CRM_AI_DIAGNOSTICS_ALLOW_REMOTE === 'true';
  const report = {
    copilotEnabled: config.enabled,
    providerMode: config.mode,
    geminiEnabled: config.gemini.enabled,
    ollama: {
      baseUrl: url.origin,
      loopback,
      reachable: false,
      model: config.ollama.model,
      modelInstalled: false,
      installedModels: [],
      error: null
    },
    safeToPilot: false,
    generationPerformed: false
  };

  if (!loopback && !allowRemote) {
    report.ollama.error = 'URL fora do computador local; diagnóstico remoto bloqueado. Use CRM_AI_DIAGNOSTICS_ALLOW_REMOTE=true somente em rede confiável.';
    return report;
  }

  try {
    const response = await fetcher(new URL('/api/tags', config.ollama.baseUrl), {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(Math.min(config.ollama.timeoutMs, 5000))
    });
    if (!response.ok) {
      report.ollama.error = `Ollama respondeu HTTP ${response.status}.`;
      return report;
    }
    const payload = await response.json();
    report.ollama.reachable = true;
    report.ollama.installedModels = safeModelList(payload);
    report.ollama.modelInstalled = report.ollama.installedModels.some(name =>
      name === config.ollama.model || name.startsWith(config.ollama.model + ':')
    );
    if (!report.ollama.modelInstalled) {
      report.ollama.error = 'Servidor Ollama acessível, mas o modelo configurado não está instalado.';
    }
  } catch (error) {
    report.ollama.error = error?.name === 'TimeoutError' || error?.name === 'AbortError'
      ? 'Tempo limite ao consultar o Ollama.'
      : 'Não foi possível conectar ao Ollama local.';
  }

  report.safeToPilot = config.enabled
    && config.mode !== 'gemini'
    && report.ollama.reachable
    && report.ollama.modelInstalled;
  return report;
}

function printReport(report) {
  const mark = value => value ? 'OK' : 'PENDENTE';
  console.log('Diagnóstico do Copiloto (somente leitura)');
  console.log(`Copiloto habilitado: ${report.copilotEnabled ? 'SIM' : 'NÃO (padrão seguro)'}`);
  console.log(`Provedor: ${report.providerMode}`);
  console.log(`Gemini habilitado: ${report.geminiEnabled ? 'SIM' : 'NÃO'}`);
  console.log(`Ollama acessível: ${mark(report.ollama.reachable)}`);
  console.log(`Modelo ${report.ollama.model} instalado: ${mark(report.ollama.modelInstalled)}`);
  if (report.ollama.error) console.log(`Observação: ${report.ollama.error}`);
  console.log(`Pronto para piloto: ${mark(report.safeToPilot)}`);
  console.log('Geração de IA executada: NÃO');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await runCopilotDiagnostics();
  printReport(report);
  if (!report.ollama.reachable || !report.ollama.modelInstalled) process.exitCode = 1;
}
