import { AlertCircle, BriefcaseBusiness, ChartNoAxesCombined, ChevronRight, Clock3, MessageCircle, MessagesSquare, PlayCircle, Users } from 'lucide-react';
import { ContactAvatar } from './ContactAvatar';
import './overview.css';
import { formatPhone, plainPreview } from './overview-format';

// Visão geral (14/12/2026, pedido do Pedro: "essa tela está horrível, desorganizada").
// Ordem de leitura: números do momento → conversas recentes (o que o atendente abre primeiro) e
// atalhos ao lado, discretos. Nada de faixas laranja: a cor da marca fica só no foco e nos links,
// e todo estado aparece em texto (regra de baixa visão: estado nunca só por cor, contraste AA).

export type OverviewConversation = {
  id: string; name: string; phone: string; lastMessage: string; time: string; unread: number;
  status?: 'queue' | 'in_progress' | 'waiting' | 'closed';
};
export type OverviewTarget = 'inbox' | 'kanban' | 'tasks' | 'contacts' | 'businesses' | 'reports';

const STATUS_LABEL: Record<NonNullable<OverviewConversation['status']>, string> = {
  queue: 'Na fila', in_progress: 'Em atendimento', waiting: 'Aguardando cliente', closed: 'Finalizado'
};

export function OverviewPage({ conversations, contactsCount, inProgress, waiting, connected, showReports, onNavigate, onOpenConversation }: {
  conversations: OverviewConversation[];
  contactsCount: number;
  inProgress: number;
  waiting: number;
  connected: boolean;
  showReports: boolean;
  onNavigate: (target: OverviewTarget) => void;
  onOpenConversation: (id: string) => void;
}) {
  const real = conversations.filter(c => c.id !== 'demo-1');
  const recent = real.slice(0, 6);
  const kpis = [
    { label: 'Conversas', value: real.length, action: 'Ver caixa de entrada', target: 'inbox' as const, Icon: MessagesSquare },
    { label: 'Em atendimento', value: inProgress, action: 'Abrir quadro', target: 'kanban' as const, Icon: PlayCircle },
    { label: 'Aguardando cliente', value: waiting, action: 'Ver pendências', target: 'tasks' as const, Icon: Clock3 },
    { label: 'Clientes cadastrados', value: contactsCount, action: 'Ver clientes', target: 'contacts' as const, Icon: Users }
  ];
  const shortcuts = [
    { label: 'Caixa de entrada', hint: 'Responder as conversas', target: 'inbox' as const, Icon: MessageCircle },
    { label: 'Negócios', hint: 'Funil de matrícula', target: 'businesses' as const, Icon: BriefcaseBusiness },
    { label: 'Clientes', hint: 'Fichas e histórico', target: 'contacts' as const, Icon: Users },
    ...(showReports ? [{ label: 'Visão 360 e BI', hint: 'Relatórios da equipe', target: 'reports' as const, Icon: ChartNoAxesCombined }] : [])
  ];

  // Fragmento: o App.tsx mantém o <section className="module-page"> e o painel comercial em volta.
  return <>
    {!connected && <div className="overview-alert" role="status"><AlertCircle size={20} aria-hidden="true"/><span><b>WhatsApp desconectado.</b> Mensagens novas não chegam até a conexão voltar.</span></div>}

    <div className="overview-kpis">
      {kpis.map(({ label, value, action, target, Icon }) =>
        <button type="button" key={label} className="overview-kpi" onClick={() => onNavigate(target)}>
          <span className="overview-kpi-label"><span className="overview-kpi-icon" aria-hidden="true"><Icon size={18}/></span>{label}</span>
          <strong>{value.toLocaleString('pt-BR')}</strong>
          <span className="overview-link">{action} <ChevronRight size={15} aria-hidden="true"/></span>
        </button>)}
    </div>

    <div className="overview-grid">
      <section className="overview-card" aria-labelledby="overview-recent-title">
        <header className="overview-card-head">
          <div><h2 id="overview-recent-title">Atendimentos recentes</h2><p>Clique em um contato para abrir a conversa.</p></div>
          <button type="button" className="overview-ghost" onClick={() => onNavigate('inbox')}>Ver todos <ChevronRight size={15} aria-hidden="true"/></button>
        </header>
        {recent.length ? <ul className="overview-recent">
          {recent.map(c => <li key={c.id}>
            <button type="button" className="overview-row" onClick={() => onOpenConversation(c.id)} aria-label={`Abrir conversa com ${c.name || formatPhone(c.phone)}${c.unread ? `, ${c.unread} mensagem(ns) nova(s)` : ''}`}>
              <ContactAvatar id={c.id} name={c.name || c.phone} size={42}/>
              <span className="overview-row-main">
                <span className="overview-row-top">
                  <b>{c.name || formatPhone(c.phone)}</b>
                  {c.status && <span className={'overview-status overview-status-' + c.status}>{STATUS_LABEL[c.status]}</span>}
                </span>
                <span className="overview-row-phone">{formatPhone(c.phone)}</span>
                <span className="overview-row-preview">{plainPreview(c.lastMessage) || 'Sem mensagens ainda'}</span>
              </span>
              <span className="overview-row-meta">
                <time>{c.time}</time>
                {c.unread > 0 && <span className="overview-unread">{c.unread} {c.unread === 1 ? 'nova' : 'novas'}</span>}
              </span>
              <ChevronRight className="overview-row-chevron" size={18} aria-hidden="true"/>
            </button>
          </li>)}
        </ul> : <p className="overview-empty">Nenhum atendimento ainda. As conversas do WhatsApp aparecem aqui assim que chegarem.</p>}
      </section>

      <nav className="overview-card overview-shortcuts" aria-labelledby="overview-shortcuts-title">
        <header className="overview-card-head"><div><h2 id="overview-shortcuts-title">Atalhos</h2><p>Ir direto para um módulo.</p></div></header>
        <ul>
          {shortcuts.map(({ label, hint, target, Icon }) => <li key={target}>
            <button type="button" className="overview-shortcut" onClick={() => onNavigate(target)}>
              <span className="overview-kpi-icon" aria-hidden="true"><Icon size={18}/></span>
              <span><b>{label}</b><small>{hint}</small></span>
              <ChevronRight size={17} aria-hidden="true"/>
            </button>
          </li>)}
        </ul>
      </nav>
    </div>
  </>;
}
