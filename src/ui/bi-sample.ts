// Dados FICTÍCIOS para conhecer o BI da Visão 360 sem depender de dados reais.
// Gerados de forma determinística (mesma semente = mesmos números). Nenhum nome, telefone ou
// curso aqui corresponde a uma pessoa ou registro real.
import type { BiData, BiDeal, BiActivity, BiConversation } from './bi-engine';

const STAGES = ['lead_recebido', 'contato_realizado', 'interesse_qualificado', 'inscricao_iniciada', 'inscricao_concluida', 'selecao_aprovacao', 'matricula_confirmada'];
const STAGE_LABELS = ['Lead recebido', 'Contato realizado', 'Interesse qualificado', 'Inscrição iniciada', 'Inscrição concluída', 'Seleção/aprovação', 'Matrícula confirmada'];
const ORIGINS = [
  { id: 'instagram', label: 'Instagram' }, { id: 'site', label: 'Site / página de matrícula' },
  { id: 'whatsapp', label: 'WhatsApp' }, { id: 'telefone', label: 'Telefone' },
  { id: 'presencial', label: 'Atendimento presencial' }, { id: 'meta_lead_ads', label: 'Meta Lead Ads' }
];
const COURSES = ['Curso Exemplo A', 'Curso Exemplo B', 'Curso Exemplo C', 'Curso Exemplo D', 'Curso Exemplo E'];
const MEMBERS = [
  { id: 'ficticio-ana', name: 'Atendente Fictícia 1' },
  { id: 'ficticio-bruno', name: 'Atendente Fictício 2' },
  { id: 'ficticio-carla', name: 'Atendente Fictícia 3' }
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

export function sampleBiData(now: Date, seed = 2027): BiData {
  const rand = rng(seed);
  const pick = <T,>(list: T[]) => list[Math.floor(rand() * list.length)];
  const day = 86400000;
  const deals: BiDeal[] = [];
  const activities: BiActivity[] = [];
  const conversations: BiConversation[] = [];
  for (let i = 0; i < 220; i++) {
    // Mais leads recentes que antigos: crescimento leve ao longo de 120 dias.
    const ageDays = Math.floor(Math.pow(rand(), 1.25) * 120);
    const created = now.getTime() - ageDays * day - Math.floor(rand() * day);
    const owner = rand() < 0.08 ? null : pick(MEMBERS).id;
    const ownerBias = owner === 'ficticio-ana' ? 0.12 : owner === 'ficticio-carla' ? -0.06 : 0;
    const origin = pick(ORIGINS).id;
    const originBias = origin === 'site' || origin === 'presencial' ? 0.08 : origin === 'meta_lead_ads' ? -0.08 : 0;
    // Quanto mais antigo, mais chance de ter avançado no funil.
    const progress = Math.min(1, Math.max(0, rand() * 0.8 + Math.min(ageDays, 40) / 60 + ownerBias + originBias - 0.12));
    const stageIdx = Math.min(6, Math.floor(progress * 7.2));
    const history = STAGES.slice(0, stageIdx + 1).map((stage, k) => ({ stage, at: new Date(Math.min(now.getTime(), created + k * (1 + rand() * 4) * day)).toISOString() }));
    const id = `ficticio-negocio-${i + 1}`;
    const updatedAt = history[history.length - 1].at;
    deals.push({ id, name: `Interessado Fictício ${String(i + 1).padStart(3, '0')}`, course: rand() < 0.06 ? null : pick(COURSES), origin, stage: STAGES[stageIdx], ownerId: owner, createdAt: new Date(created).toISOString(), updatedAt, stageHistory: history });
    // Tarefas de follow-up.
    const nTasks = 1 + Math.floor(rand() * 3);
    for (let t = 0; t < nTasks; t++) {
      const due = created + (1 + t * 2 + rand() * 2) * day;
      const done = rand() < (ageDays > 14 ? 0.97 : 0.8) ? due + (rand() < 0.75 ? -rand() * day : rand() * 3 * day) : null;
      activities.push({ id: `${id}-tarefa-${t + 1}`, kind: 'task', title: `Follow-up fictício ${t + 1}`, dueAt: new Date(due).toISOString(), doneAt: done && done < now.getTime() ? new Date(done).toISOString() : null, assigneeId: owner, createdAt: new Date(created).toISOString() });
    }
    // Conversa de WhatsApp para parte dos leads.
    if (rand() < 0.7) {
      const replyMin = owner === 'ficticio-bruno' ? 20 + rand() * 160 : 3 + rand() * 45;
      const msgs = [{ fromMe: false, at: new Date(created).toISOString() }];
      if (rand() < 0.93) msgs.push({ fromMe: true, at: new Date(created + replyMin * 60000).toISOString() });
      conversations.push({ id: `ficticio-conversa-${i + 1}`, name: `Interessado Fictício ${String(i + 1).padStart(3, '0')}`, assignedTo: owner, status: stageIdx === 6 ? 'closed' : rand() < 0.25 ? 'waiting' : rand() < 0.2 ? 'queue' : 'in_progress', channel: origin === 'meta_lead_ads' ? 'Anúncio' : 'WhatsApp', messages: msgs });
    }
  }
  return { deals, activities, conversations, stages: STAGES.map((id, i) => ({ id, label: STAGE_LABELS[i] })), origins: ORIGINS, members: MEMBERS };
}
