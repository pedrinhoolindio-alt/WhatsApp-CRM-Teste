// Chamadas da tela às rotas de notas e atividades (PR 5b, issue #128). O servidor confere
// acesso ao cliente, autor/responsável e versão em cada mudança.
import type { UiActivity } from './activities-view';

async function api(input: string, init: RequestInit = {}) {
  const response = await fetch(input, { ...init, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; current?: UiActivity };

export async function loadActivities(clientKey?: string): Promise<Result<UiActivity[]>> {
  const { response, data } = await api('/api/activities' + (clientKey ? `?client=${encodeURIComponent(clientKey)}` : ''));
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível carregar as notas e atividades.' };
  return { ok: true, value: Array.isArray(data.activities) ? data.activities : [] };
}

export type NewActivity = { kind: 'task' | 'note'; title: string; body?: string | null; dueAt?: string | null; dealId?: string | null; assigneeId?: string };

export async function createActivity(clientKey: string, body: NewActivity): Promise<Result<UiActivity>> {
  const { response, data } = await api(`/api/clients/${encodeURIComponent(clientKey)}/activities`, { method: 'POST', body: JSON.stringify(body) });
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível salvar.' };
  return { ok: true, value: data.activity };
}

export async function createCadence(clientKey: string, dealId: string | null, assigneeId?: string): Promise<Result<UiActivity[]>> {
  const { response, data } = await api(`/api/clients/${encodeURIComponent(clientKey)}/cadence`, { method: 'POST', body: JSON.stringify({ dealId, ...(assigneeId ? { assigneeId } : {}) }) });
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível criar a cadência.' };
  return { ok: true, value: Array.isArray(data.activities) ? data.activities : [] };
}

export async function setDone(item: UiActivity, done: boolean): Promise<Result<UiActivity>> {
  const { response, data } = await api(`/api/activities/${encodeURIComponent(item.id)}`, { method: 'PUT', body: JSON.stringify({ expectedVersion: item.version, done }) });
  if (response.status === 409 && data.activity) return { ok: false, error: data.error, current: data.activity };
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível atualizar.' };
  return { ok: true, value: data.activity };
}

export async function updateActivity(item: UiActivity, fields: { title?: string; body?: string | null; dueAt?: string | null }, assigneeId?: string): Promise<Result<UiActivity>> {
  const { response, data } = await api(`/api/activities/${encodeURIComponent(item.id)}`, { method: 'PUT', body: JSON.stringify({ expectedVersion: item.version, fields, ...(assigneeId !== undefined ? { assigneeId } : {}) }) });
  if (response.status === 409 && data.activity) return { ok: false, error: data.error, current: data.activity };
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível salvar.' };
  return { ok: true, value: data.activity };
}

export async function deleteNote(item: UiActivity): Promise<Result<true>> {
  const { response, data } = await api(`/api/activities/${encodeURIComponent(item.id)}`, { method: 'DELETE', body: JSON.stringify({ expectedVersion: item.version }) });
  if (response.status === 409 && data.activity) return { ok: false, error: data.error, current: data.activity };
  if (!response.ok) return { ok: false, error: data.error || 'Não foi possível excluir.' };
  return { ok: true, value: true };
}
