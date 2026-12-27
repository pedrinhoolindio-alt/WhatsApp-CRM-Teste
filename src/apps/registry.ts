// Registro Multi-App do CRM: centraliza todos os apps conectados ao atendimento WhatsApp.
// Para plugar um novo app do Pedro no futuro, basta registrar um novo AppConnector aqui.
import type { AppConnector } from './types.js';

function normalizeTriggerText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class AppRegistry {
  private readonly connectors = new Map<string, AppConnector>();

  constructor(initial: AppConnector[] = []) {
    for (const connector of initial) this.register(connector);
  }

  register(connector: AppConnector): void {
    this.connectors.set(connector.id, connector);
  }

  get(appId: string): AppConnector | undefined {
    return this.connectors.get(appId);
  }

  list(): AppConnector[] {
    return [...this.connectors.values()];
  }

  matchTrigger(text: string): AppConnector | undefined {
    const normalized = normalizeTriggerText(text);
    if (!normalized) return undefined;
    for (const connector of this.connectors.values()) {
      if (!connector.isConfigured()) continue;
      const ignored = (connector.ignoreTriggers ?? []).some((word) => normalized.includes(normalizeTriggerText(word)));
      if (ignored && !normalized.includes(normalizeTriggerText(connector.name))) continue;
      for (const trigger of connector.triggers) {
        if (normalized.includes(normalizeTriggerText(trigger))) return connector;
      }
    }
    return undefined;
  }
}
