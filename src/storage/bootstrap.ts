// Monta o armazenamento do servidor a partir da configuração.
import path from 'node:path';
import { createOneDriveRepositories } from './onedrive/repositories.js';
import { FlowFileTransport, FlowTableTransport, PowerAutomateClient, type FetchLike } from './onedrive/power-automate.js';
import { SpreadsheetMirror, type MirrorSnapshot } from './spreadsheet-mirror.js';
import type { StorageConfig } from './config.js';

export type StorageRuntime = {
  config: StorageConfig;
  /** Presente só com CRM_STORAGE_BACKEND=planilhas. */
  mirror: SpreadsheetMirror | null;
  /** Repositórios das planilhas (só com CRM_STORAGE_BACKEND=planilhas); usados na leitura da partida. */
  repositories: ReturnType<typeof createOneDriveRepositories> | null;
};

export function createStorageRuntime(
  config: StorageConfig,
  deps: { dataDir: string; snapshot: () => MirrorSnapshot; fetch?: FetchLike; log?: (message: string) => void }
): StorageRuntime {
  if (config.backend === 'legacy') return { config, mirror: null, repositories: null };
  const client = new PowerAutomateClient({ url: config.flowUrl, fetch: deps.fetch });
  const repositories = createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) });
  const mirror = new SpreadsheetMirror({
    repositories,
    organizationId: config.organizationId,
    stateFile: path.join(deps.dataDir, 'planilhas-espelho.json'),
    snapshot: deps.snapshot,
    intervalMs: config.syncIntervalMs,
    log: deps.log
  });
  return { config, mirror, repositories };
}
