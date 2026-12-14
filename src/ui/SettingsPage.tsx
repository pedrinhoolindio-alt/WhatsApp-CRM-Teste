import { useRef, useState, type ReactNode } from 'react';
import { Bot, CheckCircle2, Clock3, MessageSquareText, ScrollText, Smartphone, Users, XCircle, type LucideIcon } from 'lucide-react';
import { AccountsAdmin } from './AccountsAdmin';
import { AuditViewer } from './AuditViewer';
import { KnowledgeSettings } from './KnowledgeSettings';
import { CustomerWaitSettings } from './SlaClocks';
import { ServiceMenuSettings } from './ServiceMenuSettings';
import { SlaSettings } from './SlaSettings';
import { WelcomeSettings } from './WelcomeSettings';
import { nextSettingsTab, resolveSettingsTab, visibleSettingsTabs, type SettingsTab } from './settings-tabs';

type ApiFetch = (url: string, init?: RequestInit) => Promise<Response>;

const ICONS: Record<SettingsTab, LucideIcon> = {
  whatsapp: Smartphone, team: Users, service: MessageSquareText, times: Clock3, copilot: Bot, audit: ScrollText,
};

const STORAGE_KEY = 'crm.settings.tab';

function readSavedTab(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

export function SettingsPage({ isAdmin, demo, connected, onConnect, onDisconnect, apiFetch }: {
  isAdmin: boolean;
  demo: boolean;
  connected: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  apiFetch: ApiFetch;
}) {
  const tabs = visibleSettingsTabs(isAdmin);
  const [tab, setTabState] = useState<SettingsTab>(() => resolveSettingsTab(readSavedTab(), isAdmin));
  const current = tabs.find(t => t.id === tab) ?? tabs[0];
  const buttons = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({});

  function setTab(next: SettingsTab, focus = false) {
    setTabState(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* navegador sem armazenamento: só não lembra a aba */ }
    if (focus) buttons.current[next]?.focus();
  }

  let body: ReactNode;
  if (demo && current.realData) {
    body = <div className="module-empty"><b>Indisponível na demonstração</b><span>Este preview apresenta somente o layout e dados fictícios. Contas, auditoria e integrações reais permanecem protegidas.</span></div>;
  } else if (current.id === 'whatsapp') {
    body = <div className="module-setting-row settings-connection">
      <span><b>Conexão WhatsApp</b><small>Estado atual da sessão do número de atendimento.</small></span>
      <strong className={connected ? 'is-on' : 'is-off'}>{connected ? <CheckCircle2 size={18} aria-hidden/> : <XCircle size={18} aria-hidden/>} {connected ? 'Conectado' : 'Desconectado'}</strong>
      {isAdmin && <button type="button" onClick={connected ? onDisconnect : onConnect}>{connected ? 'Desconectar' : 'Conectar'}</button>}
    </div>;
  } else if (current.id === 'team') {
    body = <AccountsAdmin/>;
  } else if (current.id === 'service') {
    body = <>
      <WelcomeSettings apiFetch={apiFetch}/>
      <div className="settings-subgroup"><ServiceMenuSettings apiFetch={apiFetch}/></div>
    </>;
  } else if (current.id === 'times') {
    body = <>
      <SlaSettings/>
      <div className="settings-subgroup"><CustomerWaitSettings apiFetch={apiFetch}/></div>
    </>;
  } else if (current.id === 'copilot') {
    body = <KnowledgeSettings apiFetch={apiFetch}/>;
  } else {
    body = <AuditViewer/>;
  }

  return (
    <section className="module-page settings-page">
      <div className="settings-layout">
        <div className="settings-tabs" role="tablist" aria-label="Grupos de configuração" aria-orientation="vertical">
          {tabs.map(t => {
            const Icon = ICONS[t.id];
            const selected = t.id === current.id;
            return <button key={t.id} ref={el => { buttons.current[t.id] = el; }} type="button" role="tab" id={`settings-tab-${t.id}`} aria-controls="settings-panel" aria-selected={selected} tabIndex={selected ? 0 : -1} className={selected ? 'on' : ''}
              onClick={() => setTab(t.id)}
              onKeyDown={e => { const next = nextSettingsTab(current.id, e.key, isAdmin); if (next) { e.preventDefault(); setTab(next, true); } }}>
              <Icon size={20} aria-hidden/>
              <span><b>{t.label}</b><small>{t.hint}</small></span>
            </button>;
          })}
        </div>
        <div className="module-section settings-panel" role="tabpanel" id="settings-panel" aria-labelledby={`settings-tab-${current.id}`} tabIndex={0}>
          <div className="settings-panel-head"><h2>{current.label}</h2><p>{current.hint}.{current.adminOnly ? ' Cada alteração fica registrada na auditoria.' : ''}</p></div>
          {body}
        </div>
      </div>
    </section>
  );
}
