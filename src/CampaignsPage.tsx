import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Megaphone, Upload, Users, FileText, Image, Video, CalendarClock, Pause, Play, Trash2, Eye, ChevronLeft, ChevronRight, X, CheckCircle2, Clock3, Send } from 'lucide-react';

type ContactRow = { name: string; phone: string; [key: string]: string };
type CampaignDraft = {
  id: string; name: string; message: string; status: 'Rascunho' | 'Agendada' | 'Em andamento' | 'Pausada' | 'Concluída';
  recipients: number; createdAt: string; schedule: string; intervalSeconds: number; dailyLimit: number; attachments: string[];
};
const STORAGE_KEY = 'conversacrm-campaign-drafts-v1';
const emptyDrafts = (): CampaignDraft[] => {
  try { const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); return Array.isArray(value) ? value : []; } catch { return []; }
};
const cardStyle: React.CSSProperties = { background: 'var(--panel, #fff)', border: '1px solid var(--border, #e2e8f0)', borderRadius: 14, padding: 18 };
const fieldStyle: React.CSSProperties = { width: '100%', boxSizing: 'border-box', padding: '12px 13px', borderRadius: 9, border: '1px solid var(--border, #cbd5e1)', background: 'var(--panel, #fff)', color: 'inherit', font: 'inherit' };
const primaryStyle: React.CSSProperties = { border: 0, borderRadius: 9, padding: '11px 16px', background: '#2458e6', color: '#fff', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 8 };
const secondaryStyle: React.CSSProperties = { border: '1px solid var(--border, #cbd5e1)', borderRadius: 9, padding: '10px 14px', background: 'var(--panel, #fff)', color: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 8 };

export default function CampaignsPage() {
  const [drafts, setDrafts] = useState<CampaignDraft[]>(emptyDrafts);
  const [creating, setCreating] = useState(false);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [rows, setRows] = useState<ContactRow[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [nameColumn, setNameColumn] = useState('');
  const [phoneColumn, setPhoneColumn] = useState('');
  const [consentColumn, setConsentColumn] = useState('');
  const [schedule, setSchedule] = useState('');
  const [interval, setInterval] = useState('90');
  const [dailyLimit, setDailyLimit] = useState('25');
  const [attachments, setAttachments] = useState<File[]>([]);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const mediaRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/campaigns', { credentials: 'same-origin' })
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Não foi possível carregar as campanhas do servidor.');
        return data;
      })
      .then(data => {
        if (!active || !Array.isArray(data.campaigns)) return;
        const serverDrafts: CampaignDraft[] = data.campaigns.map((row: any) => {
          const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
          const statusMap: Record<string, CampaignDraft['status']> = {
            draft: 'Rascunho', queued: 'Agendada', active: 'Em andamento',
            paused: 'Pausada', completed: 'Concluída', cancelled: 'Concluída', failed: 'Concluída'
          };
          return {
            id: String(row.id), name: String(row.name || 'Campanha sem nome'),
            message: '', status: statusMap[String(row.status)] || 'Rascunho',
            recipients: Number(row.total_recipients || 0),
            createdAt: String(row.created_at || new Date().toISOString()),
            schedule: String(metadata.schedule || ''),
            intervalSeconds: Number(metadata.interval_seconds || 90),
            dailyLimit: Number(metadata.daily_limit || 25),
            attachments: Array.isArray(metadata.attachment_names) ? metadata.attachment_names.map(String) : []
          };
        });
        setDrafts(serverDrafts);
      })
      .catch(error => {
        if (active) setNotice(error instanceof Error ? error.message : 'Campanhas compartilhadas indisponíveis.');
      });
    return () => { active = false; };
  }, []);

  const acceptedRows = useMemo(() => rows.filter(row => {
    const phone = String(row[phoneColumn] || '').replace(/\D/g, '');
    const consent = consentColumn ? /^(sim|yes|true|1|autorizado|consentiu)$/i.test(String(row[consentColumn] || '').trim()) : false;
    return phone.length >= 10 && phone.length <= 15 && consent;
  }), [rows, phoneColumn, consentColumn]);

  function persist(next: CampaignDraft[]) {
    setDrafts(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { setNotice('Não foi possível salvar os rascunhos neste navegador.'); }
  }
  function reset() {
    setCreating(false); setStep(0); setName(''); setMessage(''); setRows([]); setHeaders([]); setNameColumn(''); setPhoneColumn(''); setConsentColumn(''); setSchedule(''); setInterval('90'); setDailyLimit('25'); setAttachments([]); setNotice(''); setPreview(false);
    if (fileRef.current) fileRef.current.value = '';
    if (mediaRef.current) mediaRef.current.value = '';
  }
  async function importCsv(file?: File) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.csv')) { setNotice('Nesta etapa, importe CSV. A leitura de Excel (.xlsx) precisa ser conectada ao leitor de planilhas do projeto.'); return; }
    const raw = await file.text();
    const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) { setNotice('A planilha precisa ter cabeçalho e pelo menos um contato.'); return; }
    const delimiter = (lines[0].match(/;/g) || []).length > (lines[0].match(/,/g) || []).length ? ';' : ',';
    const parse = (line: string) => {
      const out: string[] = []; let value = ''; let quoted = false;
      for (let i = 0; i < line.length; i++) { const ch = line[i]; if (ch === '"') { if (quoted && line[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; } else if (ch === delimiter && !quoted) { out.push(value.trim()); value = ''; } else value += ch; }
      out.push(value.trim()); return out;
    };
    const cols = parse(lines[0]);
    const data = lines.slice(1).map(line => { const values = parse(line); return Object.fromEntries(cols.map((col, i) => [col, values[i] || ''])) as ContactRow; });
    const find = (terms: string[]) => cols.find(col => terms.some(term => col.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(term)));
    setHeaders(cols); setRows(data);
    setNameColumn(find(['nome', 'cliente']) || '');
    setPhoneColumn(find(['telefone', 'celular', 'whatsapp', 'numero', 'fone']) || '');
    setConsentColumn(find(['consentimento', 'autorizacao', 'optin', 'aceite']) || '');
    setNotice(data.length + ' linhas lidas. Confira o mapeamento das colunas e a autorização de contato.');
  }
  async function saveDraft() {
    if (!name.trim()) { setNotice('Informe o nome da campanha.'); setStep(0); return; }
    if (!acceptedRows.length) { setNotice('Nenhum destinatário válido com consentimento foi encontrado.'); setStep(1); return; }
    setNotice('Salvando campanha no banco compartilhado...');
    const recipients = acceptedRows.map(row => ({
      phone: String(row[phoneColumn] || ''),
      name: nameColumn ? String(row[nameColumn] || '') : '',
      consent: true,
      variables: Object.fromEntries(headers.filter(header => ![nameColumn, phoneColumn, consentColumn].includes(header)).map(header => [header, row[header] ?? '']))
    }));
    try {
      const response = await fetch('/api/campaigns', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(), message, recipients,
          nameColumn, phoneColumn, consentColumn, schedule: schedule || null,
          intervalSeconds: Number(interval), dailyLimit: Number(dailyLimit),
          attachmentNames: attachments.map(file => file.name)
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Não foi possível salvar a campanha.');
      const row = data.campaign;
      const draft: CampaignDraft = {
        id: String(row.id), name: String(row.name || name.trim()), message,
        status: 'Rascunho', recipients: Number(row.total_recipients || acceptedRows.length),
        createdAt: String(row.created_at || new Date().toISOString()),
        schedule, intervalSeconds: Number(interval), dailyLimit: Number(dailyLimit),
        attachments: attachments.map(file => file.name)
      };
      const next = [draft, ...drafts.filter(item => item.id !== draft.id)];
      setDrafts(next);
      setCreating(false); setStep(0);
      setNotice('Rascunho salvo no Supabase. Nenhuma mensagem foi enviada. O upload dos arquivos e o acionamento do worker ainda não estão ativos.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Falha ao salvar a campanha no banco.');
    }
  }
  const steps = ['Identificação', 'Destinatários', 'Conteúdo', 'Agendamento', 'Revisão'];
  if (creating) return <section className="module-page" style={{ maxWidth: 1040, margin: '0 auto', width: '100%' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 22 }}>
      <div><button style={secondaryStyle} onClick={reset}><ChevronLeft size={16}/> Voltar às campanhas</button><h2 style={{ margin: '18px 0 5px' }}>Nova campanha</h2><p style={{ margin: 0, color: 'var(--muted, #64748b)' }}>Configure sua campanha em cinco etapas. Nada será disparado sem confirmação.</p></div>
      <span style={{ color: 'var(--muted, #64748b)', fontSize: 13 }}>Etapa {step + 1} de 5</span>
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5,minmax(0,1fr))', gap: 7, marginBottom: 22 }}>{steps.map((label, i) => <button key={label} onClick={() => setStep(i)} style={{ border: 0, borderRadius: 8, padding: '10px 5px', background: i === step ? '#2458e6' : 'var(--surface-secondary, #eef2f7)', color: i === step ? '#fff' : 'inherit', fontSize: 12, cursor: 'pointer' }}>{i + 1}. {label}</button>)}</div>
    <div style={{ ...cardStyle, minHeight: 330 }}>
      {step === 0 && <div style={{ maxWidth: 650 }}><h3>Identificação da campanha</h3><label>Nome da campanha</label><input style={{ ...fieldStyle, marginTop: 8 }} value={name} onChange={e => setName(e.target.value)} placeholder="Ex.: Divulgação de cursos — novembro"/><p style={{ color: 'var(--muted, #64748b)', fontSize: 13 }}>Use um nome que facilite localizar e acompanhar os resultados depois.</p></div>}
      {step === 1 && <div><h3>Destinatários</h3><p style={{ color: 'var(--muted, #64748b)' }}>Importe uma lista CSV e confira os campos. Só contatos com consentimento explícito entram na prévia válida.</p><input ref={fileRef} type="file" accept=".csv,text/csv" onChange={e => void importCsv(e.target.files?.[0])}/>{rows.length > 0 && <><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12, margin: '18px 0' }}><label>Coluna de nome<select style={{ ...fieldStyle, marginTop: 6 }} value={nameColumn} onChange={e => setNameColumn(e.target.value)}><option value="">Não informado</option>{headers.map(h => <option key={h}>{h}</option>)}</select></label><label>Coluna de telefone<select style={{ ...fieldStyle, marginTop: 6 }} value={phoneColumn} onChange={e => setPhoneColumn(e.target.value)}><option value="">Selecione</option>{headers.map(h => <option key={h}>{h}</option>)}</select></label><label>Coluna de consentimento<select style={{ ...fieldStyle, marginTop: 6 }} value={consentColumn} onChange={e => setConsentColumn(e.target.value)}><option value="">Selecione</option>{headers.map(h => <option key={h}>{h}</option>)}</select></label></div><div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}><b>{rows.length} linhas importadas</b><span style={{ color: '#16834b' }}>{acceptedRows.length} com telefone válido e consentimento</span><span style={{ color: '#b45309' }}>{rows.length - acceptedRows.length} pendentes/descartadas</span></div><div style={{ overflowX: 'auto', marginTop: 12 }}><table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}><thead><tr>{headers.slice(0, 4).map(h => <th key={h} style={{ textAlign: 'left', padding: 8, borderBottom: '1px solid var(--border, #ddd)' }}>{h}</th>)}</tr></thead><tbody>{rows.slice(0, 5).map((row, i) => <tr key={i}>{headers.slice(0, 4).map(h => <td key={h} style={{ padding: 8, borderBottom: '1px solid var(--border, #eee)' }}>{row[h]}</td>)}</tr>)}</tbody></table></div></>}</div>}
      {step === 2 && <div><h3>Conteúdo da mensagem</h3><textarea style={{ ...fieldStyle, minHeight: 150, resize: 'vertical' }} value={message} onChange={e => setMessage(e.target.value)} placeholder={"Olá, {{nome}}! Temos uma novidade para você..."}/><p style={{ color: 'var(--muted, #64748b)', fontSize: 13 }}>Variáveis disponíveis: {'{{nome}}'} e {'{{telefone}}'}. Outras colunas poderão ser mapeadas como variáveis na integração completa.</p><div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><input ref={mediaRef} type="file" multiple accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" onChange={e => setAttachments(Array.from(e.target.files || []))}/><span style={{ fontSize: 13, color: 'var(--muted, #64748b)' }}>Selecione imagens, vídeos e documentos. O upload para armazenamento e envio será habilitado antes de ativar disparos.</span></div>{attachments.map((file, i) => <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}><FileText size={16}/>{file.name}<button onClick={() => setAttachments(prev => prev.filter((_, index) => index !== i))} style={{ ...secondaryStyle, padding: 5 }}><X size={14}/></button></div>)}</div>}
      {step === 3 && <div style={{ maxWidth: 650 }}><h3>Agendamento e limites</h3><label>Início programado (opcional)</label><input style={{ ...fieldStyle, marginTop: 7 }} type="datetime-local" value={schedule} onChange={e => setSchedule(e.target.value)}/><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 16 }}><label>Intervalo entre mensagens (segundos)<input style={{ ...fieldStyle, marginTop: 7 }} type="number" min="60" value={interval} onChange={e => setInterval(e.target.value)}/></label><label>Limite diário<input style={{ ...fieldStyle, marginTop: 7 }} type="number" min="1" value={dailyLimit} onChange={e => setDailyLimit(e.target.value)}/></label></div><p style={{ color: 'var(--muted, #64748b)', fontSize: 13 }}>Os limites e o horário são gravados no banco como configuração do rascunho. O disparo agendado só será habilitado após a integração e os testes do worker.</p></div>}
      {step === 4 && <div><h3>Revisão da campanha</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}><div style={cardStyle}><small>Campanha</small><h3>{name || 'Sem nome'}</h3></div><div style={cardStyle}><small>Destinatários válidos</small><h3>{acceptedRows.length}</h3></div><div style={cardStyle}><small>Anexos</small><h3>{attachments.length}</h3></div></div><div style={{ ...cardStyle, marginTop: 12, whiteSpace: 'pre-wrap' }}>{message || 'Nenhuma mensagem definida.'}</div><p style={{ color: '#b45309', fontSize: 13 }}>A campanha será salva no banco compartilhado como rascunho. Nenhuma mensagem será enviada nesta etapa; os anexos ainda não serão enviados.</p></div>}
    </div>
    {notice && <p role="status" style={{ marginTop: 12, color: 'var(--muted, #64748b)' }}>{notice}</p>}
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginTop: 16 }}><button style={secondaryStyle} onClick={() => setStep(Math.max(0, step - 1))} disabled={step === 0}><ChevronLeft size={16}/> Anterior</button><div style={{ display: 'flex', gap: 8 }}>{step === 4 && <button style={secondaryStyle} onClick={() => setPreview(true)}><Eye size={16}/> Prévia</button>}{step < 4 ? <button style={primaryStyle} onClick={() => { if (step === 0 && !name.trim()) { setNotice('Informe o nome da campanha.'); return; } if (step === 1 && (!phoneColumn || !consentColumn)) { setNotice('Selecione as colunas de telefone e consentimento.'); return; } if (step === 2 && !message.trim()) { setNotice('Escreva o texto da campanha.'); return; } setNotice(''); setStep(step + 1); }}>Continuar <ChevronRight size={16}/></button> : <button style={primaryStyle} onClick={saveDraft}><CheckCircle2 size={16}/> Salvar rascunho</button>}</div></div>
    {preview && <div style={{ position: 'fixed', inset: 0, background: '#0008', zIndex: 1000, display: 'grid', placeItems: 'center', padding: 20 }}><div style={{ ...cardStyle, width: 'min(520px,100%)' }}><div style={{ display: 'flex', justifyContent: 'space-between' }}><h3>Prévia da mensagem</h3><button onClick={() => setPreview(false)} style={secondaryStyle}><X size={16}/></button></div><p style={{ whiteSpace: 'pre-wrap' }}>{message.replace(/{{\s*nome\s*}}/g, rows[0]?.[nameColumn] || 'Cliente')}</p>{attachments.map((file, i) => <p key={i}>📎 {file.name}</p>)}</div></div>}
  </section>;

  const total = drafts.length;
  const scheduled = drafts.filter(item => Boolean(item.schedule)).length;
  return <section className="module-page">
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 22 }}>
      <div><h2 style={{ margin: 0 }}>Campanhas</h2><p style={{ margin: '6px 0 0', color: 'var(--muted, #64748b)' }}>Crie, organize e acompanhe suas campanhas de WhatsApp.</p></div>
      <button style={primaryStyle} onClick={() => { setCreating(true); setNotice(''); }}><Plus size={17}/> Nova campanha</button>
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 12, marginBottom: 20 }}>
      {[{ label: 'Total de campanhas', value: total, icon: Megaphone }, { label: 'Com horário definido', value: scheduled, icon: CalendarClock }, { label: 'Rascunhos', value: drafts.filter(item => item.status === 'Rascunho').length, icon: FileText }, { label: 'Contatos nos rascunhos', value: drafts.reduce((sum, item) => sum + item.recipients, 0), icon: Users }].map(item => <div key={item.label} style={cardStyle}><item.icon size={20} color="#2458e6"/><div style={{ fontSize: 13, color: 'var(--muted, #64748b)', marginTop: 12 }}>{item.label}</div><strong style={{ display: 'block', fontSize: 26, marginTop: 3 }}>{item.value}</strong></div>)}
    </div>
    <div style={cardStyle}><h3 style={{ marginTop: 0 }}>Suas campanhas</h3>{drafts.length === 0 ? <div style={{ textAlign: 'center', padding: '46px 16px', color: 'var(--muted, #64748b)' }}><Megaphone size={36}/><h3 style={{ color: 'inherit' }}>Nenhuma campanha por aqui</h3><p>Comece criando sua primeira campanha de WhatsApp.</p><button style={primaryStyle} onClick={() => setCreating(true)}><Plus size={16}/> Nova campanha</button></div> : <div style={{ display: 'grid', gap: 10 }}>{drafts.map(item => <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: 13, border: '1px solid var(--border, #e2e8f0)', borderRadius: 10 }}><div><b>{item.name}</b><div style={{ fontSize: 12, color: 'var(--muted, #64748b)', marginTop: 4 }}>{item.recipients} contatos · {item.attachments.length} anexos · {new Date(item.createdAt).toLocaleDateString('pt-BR')}</div></div><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ fontSize: 12, padding: '5px 9px', borderRadius: 20, background: '#eef2ff', color: '#2458e6' }}>{item.status}</span><button style={secondaryStyle} title="Excluir rascunho" onClick={() => persist(drafts.filter(row => row.id !== item.id))}><Trash2 size={15}/></button></div></div>)}</div>}</div>
    <p style={{ marginTop: 12, color: 'var(--muted, #64748b)', fontSize: 12 }}>As campanhas são carregadas do banco compartilhado. O disparo e os relatórios de entrega serão ativados somente após concluir o worker e validar os eventos do WhatsApp.</p>
  </section>;
}
