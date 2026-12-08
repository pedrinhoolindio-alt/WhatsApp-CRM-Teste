// Caminhos da CLI de contas. new URL(...).pathname não serve no Windows (fica "/C:/..." e com
// "%20" no lugar de espaço); fileURLToPath converte para o caminho nativo.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Diretório de dados: CRM_DATA_DIR ou <raiz do projeto>/data, a partir da URL de um script em scripts/. */
export function dataDirFromScriptUrl(scriptUrl: string, env: { CRM_DATA_DIR?: string }, windows = process.platform === 'win32'): string {
  const p = windows ? path.win32 : path.posix;
  const root = p.resolve(p.dirname(fileURLToPath(scriptUrl, { windows })), '..');
  return env.CRM_DATA_DIR ? p.resolve(env.CRM_DATA_DIR) : p.join(root, 'data');
}
