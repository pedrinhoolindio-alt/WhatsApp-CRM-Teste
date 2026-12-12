import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { currentUser } from '../../auth.js';
import { DIMENSIONS as BI_DIMENSIONS, KPI_CATALOG, kpiById, PERIODS, type BiPeriod, type BiSavedReport } from '../../ui/bi-engine.js';

const KPI_IDS = new Set(KPI_CATALOG.map(kpi => kpi.id));
// Mesmo catálogo de dimensões da tela (inclui "channel"), para não recusar relatórios válidos.
const DIMENSIONS = new Set<string>(BI_DIMENSIONS.map(item => item.id));
const PERIOD_IDS = new Set<BiPeriod>(PERIODS.map(item => item.id));
function isBiPeriod(value: unknown): value is BiPeriod {
  return typeof value === 'string' && PERIOD_IDS.has(value as BiPeriod);
}
const FILTERS = new Set(['owner', 'origin', 'course']);
const MAX_BYTES = 256 * 1024;

type Preferences = { execIds: string[]; savedReports: BiSavedReport[] };

function validIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= KPI_IDS.size
    && value.every(id => typeof id === 'string' && KPI_IDS.has(id) && !!kpiById(id))
    && new Set(value).size === value.length;
}
function validFilters(value: unknown): value is BiSavedReport['filters'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= 3 && entries.every(([key, item]) =>
    FILTERS.has(key) && typeof item === 'string' && item.length <= 160 && !/[\u0000-\u001f]/.test(item));
}
function validReport(value: unknown): value is BiSavedReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const allowed = ['id', 'name', 'kpis', 'dim', 'period', 'filters', 'view', 'createdAt', 'updatedAt', 'contract'];
  if (Object.keys(r).some(key => !allowed.includes(key))) return false;
  return typeof r.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(r.id)
    && typeof r.name === 'string' && r.name.trim().length > 0 && r.name.length <= 80
    && validIdList(r.kpis) && r.kpis.length > 0
    && typeof r.dim === 'string' && DIMENSIONS.has(r.dim)
    && isBiPeriod(r.period)
    && validFilters(r.filters)
    && (r.view === 'table' || r.view === 'bars')
    && typeof r.createdAt === 'string' && !Number.isNaN(Date.parse(r.createdAt))
    && typeof r.updatedAt === 'string' && !Number.isNaN(Date.parse(r.updatedAt))
    && r.contract === 1;
}
function normalize(raw: unknown): Preferences | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => key !== 'execIds' && key !== 'savedReports')) return null;
  if (!validIdList(input.execIds) || !Array.isArray(input.savedReports) || input.savedReports.length > 50) return null;
  if (!input.savedReports.every(validReport)) return null;
  const reportIds = new Set<string>();
  const reportNames = new Set<string>();
  for (const report of input.savedReports) {
    const key = report.name.trim().toLocaleLowerCase('pt-BR');
    if (reportIds.has(report.id) || reportNames.has(key)) return null;
    reportIds.add(report.id); reportNames.add(key);
  }
  return { execIds: [...input.execIds], savedReports: input.savedReports.map(report => ({ ...report, kpis: [...report.kpis], filters: { ...report.filters } })) };
}
function defaults(): Preferences { return { execIds: ['leads', 'matriculas', 'conversao', 'primeira_resposta', 'primeira_resposta_util', 'atendimentos', 'tarefas_atrasadas'], savedReports: [] }; }

export function biPreferencesRoutes(options: { dir: string }) {
  const router = express.Router();
  const fileFor = (userId: string) => path.join(options.dir, createHash('sha256').update(userId).digest('hex') + '.json');
  function read(file: string): Preferences {
    let descriptor: number;
    try { descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return defaults();
      throw error;
    }
    try {
      if (!fs.fstatSync(descriptor).isFile()) throw new Error('invalid_preferences_file');
      const parsed = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
      const value = normalize(parsed);
      if (!value) throw new Error('invalid_preferences');
      return value;
    } finally { fs.closeSync(descriptor); }
  }
  function write(file: string, value: Preferences) {
    fs.mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(options.dir, 0o700);
    const temp = path.join(options.dir, '.' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, JSON.stringify(value), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      fs.chmodSync(temp, 0o600);
      fs.renameSync(temp, file);
    } finally {
      try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch { /* limpeza best-effort */ }
    }
  }
  router.get('/api/bi/preferences', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const file = fileFor(currentUser(req).id);
    try { return res.json({ preferences: read(file), stored: fs.existsSync(file) }); }
    catch {
      console.error('[CRM][BI] Preferências salvas inválidas ou indisponíveis.');
      return res.status(503).json({ error: 'Não foi possível carregar as preferências do BI.' });
    }
  });
  router.put('/api/bi/preferences', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    const encoded = Buffer.byteLength(JSON.stringify(req.body ?? null), 'utf8');
    if (encoded > MAX_BYTES) return res.status(413).json({ error: 'Preferências do BI excedem o limite permitido.' });
    const value = normalize(req.body);
    if (!value) return res.status(400).json({ error: 'Preferências do BI inválidas.' });
    const file = fileFor(user.id);
    try {
      write(file, value);
      return res.json({ ok: true, preferences: value });
    } catch {
      console.error('[CRM][BI] Falha ao persistir preferências.');
      return res.status(503).json({ error: 'Não foi possível salvar as preferências do BI.' });
    }
  });
  return router;
}
