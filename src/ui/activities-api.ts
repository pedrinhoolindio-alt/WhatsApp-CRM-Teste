// Chamadas da tela às rotas de atividades (PR 5b). O servidor confere permissão e versão.
import type { UiActivity } from './activities-view';

async function api(input: string, init: RequestInit = {}) {
  const response = await fetch(input, { ...init, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; current?: UiActivity };

export async function loadActivities(dealId?: string): Promise<Result<UiActivity[]>> {
  const { response, data } = await api('/api/activities' + (dealId ? `?dealId=${encodeURIComponent(dealId)}` : ''));
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível carregar as atividades.' };
  return { ok: true, value: Array.isArray(data.activities) ? data.activities : [] };
}

export async function createActivity(dealId: string, body: { kind: 'task' | 'note'; title: string; body?: string | null; dueAt?: string | null }): Promise<Result<UiActivity>> {
  const { response, data } = await api(`/api/deals/${encodeURIComponent(dealId)}/activities`, { method: 'POST', body: JSON.stringify(body) });
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível salvar.' };
  return { ok: true, value: data.activity };
}

export async function createCadence(dealId: string): Promise<Result<UiActivity[]>> {
  const { response, data } = await api(`/api/deals/${encodeURIComponent(dealId)}/cadence`, { method: 'POST', body: JSON.stringify({}) });
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível criar a cadência.' };
  return { ok: true, value: Array.isArray(data.activities) ? data.activities : [] };
}

export async function setDone(item: UiActivity, done: boolean): Promise<Result<UiActivity>> {
  const { response, data } = await api(`/api/activities/${encodeURIComponent(item.id)}`, { method: 'PUT', body: JSON.stringify({ expectedVersion: item.version, done }) });
  if (response.status === 409 && data.activity) return { ok: false, error: data.error, current: data.activity };
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível atualizar.' };
  return { ok: true, value: data.activity };
}
