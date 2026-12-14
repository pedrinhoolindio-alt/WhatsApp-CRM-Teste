// Grupos da tela de Configurações. Cada grupo é uma aba: só o grupo escolhido
// aparece, para a tela não virar uma rolagem longa com tudo misturado.
export type SettingsTab = 'whatsapp' | 'team' | 'service' | 'times' | 'copilot' | 'audit';

export interface SettingsTabInfo {
  id: SettingsTab;
  label: string;
  hint: string;
  /** Só o administrador geral vê (contas, alertas, auditoria etc.). */
  adminOnly: boolean;
  /** Mexe em dados reais: no preview de demonstração mostra só um aviso. */
  realData: boolean;
}

export const SETTINGS_TABS: readonly SettingsTabInfo[] = [
  { id: 'whatsapp', label: 'WhatsApp', hint: 'Conexão do número da faculdade', adminOnly: false, realData: false },
  { id: 'team', label: 'Equipe e acessos', hint: 'Atendentes e o que cada um pode fazer', adminOnly: true, realData: true },
  { id: 'service', label: 'Atendimento', hint: 'Mensagem automática de boas-vindas', adminOnly: true, realData: false },
  { id: 'times', label: 'Tempos e alertas', hint: 'Horário, TME, TPR, TMA e espera pelo cliente', adminOnly: true, realData: true },
  { id: 'copilot', label: 'Copiloto', hint: 'Base de conhecimento das respostas sugeridas', adminOnly: true, realData: true },
  { id: 'audit', label: 'Auditoria', hint: 'Quem fez o quê no CRM', adminOnly: true, realData: true },
];

export function visibleSettingsTabs(isAdmin: boolean): SettingsTabInfo[] {
  return SETTINGS_TABS.filter(tab => isAdmin || !tab.adminOnly);
}

/** Aba a abrir: a pedida, se a pessoa pode vê-la; senão a primeira visível. */
export function resolveSettingsTab(wanted: string | null | undefined, isAdmin: boolean): SettingsTab {
  const tabs = visibleSettingsTabs(isAdmin);
  return (tabs.find(tab => tab.id === wanted) ?? tabs[0]).id;
}

/** Navegação por teclado na lista de abas (setas, Home, End). */
export function nextSettingsTab(current: SettingsTab, key: string, isAdmin: boolean): SettingsTab | null {
  const ids = visibleSettingsTabs(isAdmin).map(tab => tab.id);
  const at = Math.max(0, ids.indexOf(current));
  if (key === 'ArrowDown' || key === 'ArrowRight') return ids[(at + 1) % ids.length];
  if (key === 'ArrowUp' || key === 'ArrowLeft') return ids[(at - 1 + ids.length) % ids.length];
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  return null;
}
