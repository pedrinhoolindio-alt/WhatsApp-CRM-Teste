import { useEffect, useMemo, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import {
  MessageCircle, Search, Send, Paperclip, MoreVertical, Phone, Video,
  CheckCheck, Wifi, WifiOff, Smartphone, RefreshCw, LogOut, Plus,
  PanelLeftClose, UserRound, QrCode, AlertCircle
} from 'lucide-react';

type Message = { id: string; fromMe: boolean; text: string; time: string };
type Conversation = {
  id: string; name: string; phone: string; whatsappName?: string; lastMessage: string;
  time: string; unread: number; online?: boolean; messages: Message[];
};

const initialConversations: Conversation[] = [
  { id: 'demo-1', name: 'Contato de demonstração', phone: '5585999990000', lastMessage: 'As mensagens recebidas aparecerão aqui.', time: 'Agora', unread: 0, messages: [
    { id: 'm1', fromMe: false, text: 'Olá! Esta é uma conversa de demonstração.', time: '10:30' },
    { id: 'm2', fromMe: true, text: 'Perfeito. Quando conectar o WhatsApp, suas conversas reais aparecerão aqui.', time: '10:31' }
  ] }
];

const socket: Socket = io({ autoConnect: true });

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const [activeId, setActiveId] = useState('demo-1');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [qr, setQr] = useState('');
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState('Desconectado');
  const [error, setError] = useState('');
  const [editingContact, setEditingContact] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [newContactOpen, setNewContactOpen] = useState(false);
  const [newContactName, setNewContactName] = useState('');
  const [newContactPhone, setNewContactPhone] = useState('');
  const [creatingConversation, setCreatingConversation] = useState(false);

  const active = conversations.find(c => c.id === activeId);
  useEffect(() => { setContactName(active?.name || ''); setContactPhone(active?.phone || ''); setEditingContact(false); }, [activeId]);

  const filtered = useMemo(() => conversations.filter(c =>
    c.name.toLowerCase().includes(search.toLowerCase()) || c.phone.includes(search)
  ), [conversations, search]);

  useEffect(() => {
    socket.on('whatsapp:status', (state: { connected: boolean; connecting: boolean }) => {
      setConnected(Boolean(state.connected));
      setConnecting(Boolean(state.connecting));
      if (state.connected) {
        setQr('');
        setStatus('Conectado');
      } else if (state.connecting) {
        setStatus('Conectando...');
      }
    });
    socket.on('whatsapp:qr', (value: string) => { setQr(value); setConnecting(false); setStatus('Leia o QR Code'); });
    socket.on('whatsapp:connected', () => { setConnected(true); setConnecting(false); setQr(''); setStatus('Conectado'); setError(''); });
    socket.on('whatsapp:disconnected', (reason: string) => { setConnected(false); setConnecting(false); setQr(''); setStatus('Desconectado'); if (reason) setError(reason); });
    socket.on('whatsapp:connecting', () => { setConnecting(true); setStatus('Conectando...'); });
    socket.on('whatsapp:error', (value: string) => { setError(value); setConnecting(false); });
    socket.on('whatsapp:message', (incoming: any) => {
      setConversations(prev => {
        const idx = prev.findIndex(c => c.id === incoming.chatId || (Boolean(incoming.phone) && Boolean(c.phone) && c.phone === incoming.phone));
        const msg: Message = { id: incoming.id, fromMe: incoming.fromMe, text: incoming.text || '[Mensagem não textual]', time: incoming.time };
        if (idx >= 0) {
          const copy = [...prev];
          const old = copy[idx];
          if (old.messages.some(m => m.id === msg.id)) return prev;
          copy[idx] = {
            ...old,
            id: incoming.chatId || old.id,
            name: incoming.name && (!old.name || old.name === old.phone || old.name === 'Contato do WhatsApp') ? incoming.name : old.name,
            whatsappName: incoming.contact?.whatsappName || old.whatsappName || '',
            lastMessage: msg.text,
            time: msg.time,
            unread: incoming.fromMe ? old.unread : old.unread + 1,
            messages: [...old.messages, msg]
          };
          return copy;
        }
        return [{ id: incoming.chatId, name: incoming.name || incoming.phone, phone: incoming.phone, whatsappName: incoming.contact?.whatsappName || '', lastMessage: msg.text, time: msg.time, unread: incoming.fromMe ? 0 : 1, messages: [msg] }, ...prev];
      });
    });
    socket.on('whatsapp:contact-updated', (update: any) => {
      setConversations(prev => prev.map(c => c.id === update.chatId ? { ...c, name: update.name, phone: update.phone ?? c.phone } : c));
    });
    socket.on('whatsapp:history', (items: any[]) => {
      if (Array.isArray(items) && items.length > 0) setConversations(prev => {
        const map = new Map(prev.map(c => [c.id, c]));
        items.forEach(item => map.set(item.id, { ...map.get(item.id), ...item }));
        return [...map.values()];
      });
    });
    return () => {
      socket.off('whatsapp:status');
      socket.off('whatsapp:qr'); socket.off('whatsapp:connected'); socket.off('whatsapp:disconnected');
      socket.off('whatsapp:connecting'); socket.off('whatsapp:error'); socket.off('whatsapp:message'); socket.off('whatsapp:contact-updated'); socket.off('whatsapp:history');
    };
  }, []);

  async function connect() {
    setError(''); setQr(''); setConnecting(true); setStatus('Solicitando conexão...');
    try {
      const response = await fetch('/api/whatsapp/connect', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível iniciar a conexão.');
      setStatus(data.status || 'Conectando...');
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha na conexão.'); setConnecting(false); }
  }

  async function disconnect() {
    try { await fetch('/api/whatsapp/disconnect', { method: 'POST' }); }
    catch { setError('Não foi possível encerrar a sessão.'); }
    setConnected(false); setQr(''); setStatus('Desconectado');
  }

  async function sendMessage() {
    if (!message.trim() || !active) return;
    const text = message.trim();
    setMessage('');
    try {
      const response = await fetch('/api/messages/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jid: active.id, to: active.phone, text })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Falha ao enviar mensagem.');
      const msg: Message = { id: data.id || String(Date.now()), fromMe: true, text, time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) };
      setConversations(prev => prev.map(c => c.id === active.id ? { ...c, lastMessage: text, time: msg.time, messages: [...c.messages, msg] } : c));
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao enviar.'); setMessage(text); }
  }

  async function startNewConversation() {
    const phone = newContactPhone.replace(/\D/g, '');
    if (phone.length < 10 || phone.length > 15) {
      setError('Informe o telefone com código do país e DDD. Exemplo: 5585999999999.');
      return;
    }
    if (!connected) {
      setError('Conecte o WhatsApp antes de iniciar uma conversa.');
      return;
    }
    setCreatingConversation(true);
    try {
      const response = await fetch('/api/contacts/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, name: newContactName.trim() })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível iniciar a conversa.');
      const conversation: Conversation = {
        id: data.jid,
        name: data.name || phone,
        phone,
        whatsappName: data.whatsappName || '',
        lastMessage: 'Conversa iniciada pelo CRM',
        time: 'Agora',
        unread: 0,
        messages: []
      };
      setConversations(prev => [conversation, ...prev.filter(c => c.id !== conversation.id && c.phone !== phone)]);
      setActiveId(conversation.id);
      setNewContactOpen(false);
      setNewContactName('');
      setNewContactPhone('');
      setMessage('');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao iniciar conversa.');
    } finally {
      setCreatingConversation(false);
    }
  }

  function beginEditContact() {
    if (!active) return;
    setContactName(active.name || '');
    setContactPhone(active.phone || '');
    setEditingContact(true);
    setError('');
  }

  async function saveContact() {
    if (!active) return;
    const idBeingEdited = active.id;
    const requestedPhone = contactPhone.trim() || active.phone || '';
    setSavingContact(true);
    try {
      const response = await fetch('/api/contacts/' + encodeURIComponent(idBeingEdited), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crmName: contactName.trim(), phone: requestedPhone })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível salvar o contato.');
      setConversations(prev => prev.map(item => item.id === idBeingEdited
        ? { ...item, name: data.name, phone: data.phone || item.phone }
        : item));
      setContactName(data.name);
      setContactPhone(data.phone || active.phone || '');
      setEditingContact(false);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar contato.');
    } finally {
      setSavingContact(false);
    }
  }

  function openConversation(id: string) {
    setActiveId(id);
    setConversations(prev => prev.map(c => c.id === id ? { ...c, unread: 0 } : c));
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-icon"><MessageCircle size={22}/></div><div><strong>Conversa<span>CRM</span></strong><small>PAINEL DE ATENDIMENTO</small></div></div>
        <div className="profile-row"><div className="avatar user-avatar"><UserRound size={20}/></div><div className="profile-copy"><b>Central de atendimento</b><small>Workspace de teste</small></div><MoreVertical size={18} className="muted"/></div>
        <div className="side-label">MENU PRINCIPAL</div>
        <button className="nav-item selected"><MessageCircle size={18}/> Conversas <span className="nav-count">{conversations.length}</span></button>
        <button className="nav-item" onClick={() => setError('Módulo de contatos previsto para a próxima etapa.')}><UserRound size={18}/> Contatos</button>
        <div className="side-bottom">
          <div className="connection-card">
            <div className="connection-title"><span className={connected ? 'dot green' : 'dot'}></span><b>WhatsApp</b><span className="connection-state">{connected ? 'Online' : 'Offline'}</span></div>
            <p>{connected ? 'Seu aparelho está conectado.' : 'Conecte seu aparelho para iniciar.'}</p>
            <button className={connected ? 'disconnect-btn' : 'connect-btn'} onClick={connected ? disconnect : connect} disabled={connecting}>
              {connecting ? <RefreshCw size={15} className="spin"/> : connected ? <LogOut size={15}/> : <Smartphone size={15}/>}
              {connecting ? 'Conectando...' : connected ? 'Desconectar' : 'Conectar WhatsApp'}
            </button>
          </div>
          <div className="user-footer"><div className="avatar small-avatar">P</div><div><b>Administrador</b><small>Plano de teste</small></div><MoreVertical size={17}/></div>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar"><div><div className="breadcrumb">Workspace <span>/</span> <b>Conversas</b></div><h1>Central de conversas</h1><p>Gerencie seus atendimentos em um só lugar.</p></div><div className="top-status"><span className={connected ? 'dot green' : 'dot'}></span>{status}</div></header>
        {error && <div className="error-banner"><AlertCircle size={17}/>{error}<button onClick={() => setError('')}>Fechar</button></div>}
        <section className="inbox">
          <div className="conversation-list">
            <div className="list-head"><div><h2>Caixa de entrada</h2><span>{conversations.length} conversas</span></div><button className="icon-button" title="Nova conversa" onClick={() => { setNewContactOpen(true); setError(''); }}><Plus size={19}/></button></div>
            <div className="search-box"><Search size={17}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar conversa..."/></div>
            <div className="filter-tabs"><button className="active">Todas</button><button onClick={() => setError('Filtro de não lidas será incluído na próxima etapa.')}>Não lidas</button></div>
            <div className="conversation-items">
              {filtered.map(c => <button key={c.id} className={'conversation-item ' + (activeId === c.id ? 'active' : '')} onClick={() => openConversation(c.id)}>
                <div className="avatar contact-avatar">{c.name.slice(0,1).toUpperCase()}</div><div className="conversation-copy"><div className="conversation-title"><b>{c.name}</b><time>{c.time}</time></div><div className="conversation-preview"><span>{c.lastMessage}</span>{c.unread > 0 && <i>{c.unread}</i>}</div></div>
              </button>)}
              {filtered.length === 0 && <div className="empty-list">Nenhuma conversa encontrada.</div>}
            </div>
          </div>

          <div className="chat-panel">
            {active ? <>
              <div className="chat-header"><div className="avatar contact-avatar">{active.name.slice(0,1).toUpperCase()}</div><div className="chat-person"><b>{active.name}</b><small>{active.phone}</small></div><div className="chat-actions"><button title="Chamada"><Phone size={18}/></button><button title="Vídeo"><Video size={18}/></button><button title="Mais opções"><MoreVertical size={19}/></button></div></div>
              <div className="messages-area">
                <div className="date-chip">HOJE</div>
                {active.messages.map(m => <div key={m.id} className={'message-row ' + (m.fromMe ? 'mine' : 'theirs')}><div className="message-bubble"><p>{m.text}</p><span>{m.time} {m.fromMe && <CheckCheck size={14}/>}</span></div></div>)}
              </div>
              <div className="composer"><button className="attach" title="Anexar arquivo"><Paperclip size={20}/></button><input value={message} onChange={e => setMessage(e.target.value)} onKeyDown={e => e.key === 'Enter' && sendMessage()} placeholder={connected ? 'Digite sua mensagem...' : 'Conecte o WhatsApp para enviar mensagens'} disabled={!connected}/><button className="send-button" onClick={sendMessage} disabled={!connected || !message.trim()} title="Enviar mensagem"><Send size={18}/></button></div>
              {!connected && <div className="connect-hint"><WifiOff size={13}/> Conecte o WhatsApp para enviar e receber mensagens reais.</div>}
            </> : <div className="no-chat"><MessageCircle size={44}/><h3>Selecione uma conversa</h3><p>Escolha uma conversa na lista para visualizar as mensagens.</p></div>}
          </div>

          <aside className="details-panel"><div className="details-title"><b>Detalhes</b><MoreVertical size={18}/></div><div className="details-empty"><div className="details-symbol"><UserRound size={23}/></div><b>{active?.name || 'Nenhum contato'}</b><small>{active?.phone || 'Selecione uma conversa'}</small></div><div className="detail-section"><span>CADASTRO DO CLIENTE</span>{editingContact && active ? <><input className="contact-edit-input" value={contactName} onChange={e => setContactName(e.target.value)} placeholder="Nome do cliente no CRM"/><input className="contact-edit-input" value={contactPhone} onChange={e => setContactPhone(e.target.value)} placeholder="Telefone com país e DDD (ex.: 5511999999999)" inputMode="tel"/><small className="contact-edit-hint">O telefone será validado no WhatsApp antes de salvar.</small><div className="contact-edit-actions"><button onClick={() => setEditingContact(false)}>Cancelar</button><button onClick={saveContact} disabled={savingContact}>{savingContact ? 'Salvando...' : 'Salvar'}</button></div></> : <button className="tag-add" type="button" onClick={beginEditContact} disabled={!active}><UserRound size={14}/> Editar contato</button>}<p><small>Nome no WhatsApp</small><b>{active?.whatsappName || 'O WhatsApp ainda não informou'}</b></p><p><small>Telefone</small><b>{active?.phone || 'Não identificado pelo WhatsApp'}</b></p><p><small>Origem</small><b>WhatsApp</b></p></div><div className="detail-section"><span>ETIQUETAS</span><button className="tag-add" onClick={() => setError('Etiquetas serão adicionadas em uma próxima etapa.')}><Plus size={14}/> Adicionar etiqueta</button></div></aside>
        </section>
        <footer className="app-footer"><span><span className="dot green"></span> MVP 0.1 · Ambiente de testes</span><span><Wifi size={13}/> Conexão protegida por sessão local</span></footer>
      </main>

      {newContactOpen && <div className="modal-backdrop"><div className="qr-modal new-contact-modal"><div className="qr-top"><div className="qr-icon"><UserRound size={22}/></div><button onClick={() => setNewContactOpen(false)}>×</button></div><h2>Nova conversa</h2><p>Informe os dados do cliente para iniciar um atendimento ativo pelo WhatsApp.</p><label className="new-contact-label">Nome do cliente (opcional)</label><input className="contact-edit-input" value={newContactName} onChange={e => setNewContactName(e.target.value)} placeholder="Ex.: Maria Silva"/><label className="new-contact-label">WhatsApp com país e DDD</label><input className="contact-edit-input" value={newContactPhone} onChange={e => setNewContactPhone(e.target.value)} placeholder="5585999999999" inputMode="tel"/><small className="contact-edit-hint">Use apenas números, incluindo 55 + DDD. O WhatsApp validará o destinatário.</small><button className="new-contact-submit" onClick={startNewConversation} disabled={creatingConversation}>{creatingConversation ? 'Validando número...' : 'Iniciar conversa'}</button></div></div>}
      {qr && <div className="modal-backdrop"><div className="qr-modal"><div className="qr-top"><div className="qr-icon"><QrCode size={22}/></div><button onClick={() => setQr('')}>×</button></div><h2>Conecte seu WhatsApp</h2><p>Abra o WhatsApp no celular, acesse <b>Aparelhos conectados</b> e escaneie este código.</p><div className="qr-image"><img src={qr} alt="QR Code para conectar WhatsApp"/></div><div className="qr-wait"><span className="dot green"></span> Aguardando leitura do QR Code</div><button className="cancel-qr" onClick={disconnect}>Cancelar conexão</button></div></div>}
    </div>
  );
}