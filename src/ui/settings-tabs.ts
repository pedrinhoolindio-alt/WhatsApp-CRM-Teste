// Grupos da tela de Configurações. Cada grupo é uma aba: só o grupo escolhido
// aparece, para a tela não virar uma rolagem longa com tudo misturado.
export type SettingsTab = 'whatsapp' | 'companies' | 'brand' | 'team' | 'service' | 'times' | 'copilot' | 'audit';

export interface SettingsTabInfo {
  id: SettingsTab;
  label: string;
  hint: string;
  /** Só o administrador geral vê (contas, alertas, auditoria etc.). */
  adminOnly: boolean;
  /** Só o administrador geral (vale para o CRM inteiro): o administrador da empresa não vê. */
  generalOnly?: boolean;
  /** Frase curta no topo do painel (não repete o título dos blocos). */
  intro: string;
  /** Mexe em dados reais: no preview de demonstração mostra só um aviso. */
  realData: boolean;
}

export const SETTINGS_TABS: readonly SettingsTabInfo[] = [
  { id: 'whatsapp', label: 'WhatsApp', hint: 'Números conectados, ligar e desligar', intro: 'Os números de WhatsApp que recebem os atendimentos. Ligue, desligue ou adicione números quando quiser.', adminOnly: false, realData: false },
  { id: 'companies', label: 'Empresas', hint: 'Empresas que usam o CRM, cada uma com acesso separado', intro: 'Cada empresa tem os próprios atendentes e números de WhatsApp. Cada alteração fica registrada na auditoria.', adminOnly: true, generalOnly: true, realData: true },
  { id: 'brand', label: 'Sua empresa', hint: 'Nome e logo que aparecem no menu', intro: 'Nome e logo da empresa. A equipe da empresa vê os dois no menu do CRM.', adminOnly: true, realData: true },
  { id: 'team', label: 'Equipe e acessos', hint: 'Atendentes e o que cada um pode fazer', intro: 'Primeiro a equipe atual, depois o cadastro de um novo atendente. Cada alteração fica registrada na auditoria.', adminOnly: true, realData: true },
  { id: 'service', label: 'Atendimento', hint: 'Boas-vindas, menu e IA de pré-atendimento', intro: 'O que o CRM envia sozinho ao cliente. Cada alteração fica registrada na auditoria.', adminOnly: true, realData: false },
  { id: 'times', label: 'Tempos e alertas', hint: 'Horário, TME, TPR, TMA e espera pelo cliente', intro: 'Quando os tempos contam e quando os alertas aparecem. Cada alteração fica registrada na auditoria.', adminOnly: true, realData: true },
  { id: 'copilot', label: 'Copiloto', hint: 'Base de conhecimento das respostas sugeridas', intro: 'O que o Copiloto sabe sobre os cursos para sugerir respostas.', adminOnly: true, realData: true },
  { id: 'audit', label: 'Auditoria', hint: 'Quem fez o quê no CRM', intro: 'Quem fez o quê no CRM: contas, logins, atendimentos, envios e recusas de acesso. Só leitura; nunca guarda o texto das mensagens.', adminOnly: true, generalOnly: true, realData: true },
];

/**
 * Quem está vendo: true = administrador geral, 'company' = administrador da empresa (vê as abas
 * da própria empresa, sem Empresas e Auditoria), false = atendente.
 */
export type SettingsViewer = boolean | 'company';

export function visibleSettingsTabs(viewer: SettingsViewer): SettingsTabInfo[] {
  if (viewer === 'company') return SETTINGS_TABS.filter(tab => !tab.generalOnly);
  return SETTINGS_TABS.filter(tab => viewer || !tab.adminOnly);
}

/** Aba a abrir: a pedida, se a pessoa pode vê-la; senão a primeira visível. */
export function resolveSettingsTab(wanted: string | null | undefined, isAdmin: SettingsViewer): SettingsTab {
  const tabs = visibleSettingsTabs(isAdmin);
  return (tabs.find(tab => tab.id === wanted) ?? tabs[0]).id;
}

/** Navegação por teclado na lista de abas (setas, Home, End). */
export function nextSettingsTab(current: SettingsTab, key: string, isAdmin: SettingsViewer): SettingsTab | null {
  const ids = visibleSettingsTabs(isAdmin).map(tab => tab.id);
  const at = Math.max(0, ids.indexOf(current));
  if (key === 'ArrowDown' || key === 'ArrowRight') return ids[(at + 1) % ids.length];
  if (key === 'ArrowUp' || key === 'ArrowLeft') return ids[(at - 1 + ids.length) % ids.length];
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  return null;
}
