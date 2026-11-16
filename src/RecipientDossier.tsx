import { useState } from 'react';
import { FileDown, Search, ShieldCheck, Clock3, MessageSquare, AlertCircle, LoaderCircle } from 'lucide-react';

type Dossier = {
  generatedAt: string;
  phone: string;
  contact: Record<string, any> | null;
  consents: Record<string, any>[];
  optOuts: Record<string, any>[];
  records: Array<Record<string, any>>;
};

function dateTime(value?: string | null) {
  if (!value) return 'Não registrado';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Não registrado' : date.toLocaleString('pt-BR');
}
function statusLabel(value?: string) {
  const labels: Record<string, string> = {
    pending: 'Pendente', processing: 'Em processamento', submitted: 'Submetida ao WhatsApp',
    sent: 'Enviada', delivered: 'Entregue', read: 'Lida', replied: 'Respondida',
    failed: 'Falha', unknown: 'Sem confirmação', cancelled: 'Cancelada',
    cancelled_optout: 'Cancelada por descadastramento', manual_review: 'Revisão manual'
  };
  return labels[String(value || '')] || 'Não informado';
}
function eventLabel(value?: string) {
  const labels: Record<string, string> = {
    queued: 'Incluída na fila', processing: 'Processamento iniciado', submitted: 'Submetida ao WhatsApp',
    sent: 'Envio confirmado', delivered: 'Entrega confirmada', read: 'Leitura confirmada',
    reply: 'Resposta recebida', failed: 'Falha registrada', unknown: 'Estado desconhecido',
    sender_disconnected: 'Remetente desconectado', sender_restricted: 'Restrição do remetente registrada',
    opt_out: 'Descadastramento solicitado', manual_review: 'Encaminhada para revisão',
    attachment_added: 'Anexo registrado'
  };
  return labels[String(value || '')] || String(value || 'Evento');
}

export default function RecipientDossier() {
  const [phone, setPhone] = useState('');
  const [dossier, setDossier] = useState<Dossier | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  async function search(event: React.FormEvent) {
    event.preventDefault();
    const digits = phone.replace(/\\D/g, '');
    if (digits.length < 10 || digits.length > 15) {
      setError('Informe o telefone com código do país e DDD.');
      return;
    }
    setLoading(true); setError(''); setDossier(null);
    try {
      const response = await fetch('/api/recipients/' + encodeURIComponent(digits) + '/dossier', { credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível consultar o histórico.');
      setDossier(data.dossier as Dossier);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar o dossiê.');
    } finally { setLoading(false); }
  }

  async function exportPdf() {
    if (!dossier) return;
    setExporting(true); setError('');
    try {
      const response = await fetch('/api/recipients/' + encodeURIComponent(dossier.phone) + '/dossier/exported', {
        method: 'POST', credentials: 'same-origin'
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível registrar a exportação.');
      window.print();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao preparar o PDF.');
    } finally { setExporting(false); }
  }

  const totalEvents = dossier?.records.reduce((sum, row) => sum + (Array.isArray(row.events) ? row.events.length : 0), 0) || 0;
  const totalDelivered = dossier?.records.filter(row => ['delivered', 'read', 'replied'].includes(String(row.status))).length || 0;
  const totalRead = dossier?.records.filter(row => ['read', 'replied'].includes(String(row.status))).length || 0;

  return <section className="module-page">
    <style>{`
      .dossier-card{background:var(--panel,#fff);border:1px solid var(--border,#dbe4e2);border-radius:16px;padding:20px;margin-top:18px}
      .dossier-search{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
      .dossier-search input{flex:1;min-width:220px;padding:12px 14px;border:1px solid var(--border,#cbd5e1);border-radius:10px;background:var(--surface,#fff);color:inherit}
      .dossier-search button,.dossier-export{display:inline-flex;align-items:center;gap:8px;border:0;border-radius:10px;padding:11px 16px;background:#176b58;color:#fff;font-weight:700}
      .dossier-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:16px 0}
      .dossier-stat{background:var(--surface,#f4f7f6);border-radius:12px;padding:14px}
      .dossier-stat small{display:block;color:var(--muted,#64748b);font-size:12px}
      .dossier-stat b{display:block;font-size:24px;margin-top:5px}
      .dossier-record{border:1px solid var(--border,#dbe4e2);border-radius:12px;padding:15px;margin-top:12px}
      .dossier-event{display:grid;grid-template-columns:170px 1fr;gap:12px;padding:9px 0;border-bottom:1px solid var(--border,#e2e8f0);font-size:13px}
      .dossier-event:last-child{border-bottom:0}
      .dossier-muted{color:var(--muted,#64748b);font-size:13px}
      .dossier-error{display:flex;gap:8px;align-items:center;color:#b42318;background:#fff1f0;padding:11px 13px;border-radius:10px;margin-top:14px}
      @media(max-width:600px){.dossier-event{grid-template-columns:1fr;gap:3px}}
      @media print{
        @page{size:A4;margin:14mm}
        body *{visibility:hidden!important}
        .dossier-print,.dossier-print *{visibility:visible!important}
        .dossier-print{position:absolute!important;left:0!important;top:0!important;width:100%!important;background:#fff!important;color:#111!important;padding:0!important;border:0!important}
        .no-print{display:none!important}
        .dossier-card,.dossier-record{break-inside:avoid;border-color:#bbb!important;background:#fff!important}
        .dossier-stat{background:#f3f4f6!important}
        .dossier-event{border-color:#ddd!important}
      }
    `}</style>
    <div className="module-welcome no-print">
      <div><h2>Dossiê individual do destinatário</h2><p>Consulte a trilha de evidências por telefone e gere uma cópia para arquivo.</p></div>
      <span className="module-live"><ShieldCheck size={15}/> Consulta auditada</span>
    </div>
    <div className="dossier-card no-print">
      <form className="dossier-search" onSubmit={search}>
        <input value={phone} onChange={event => setPhone(event.target.value)} inputMode="tel" placeholder="Telefone com DDI + DDD (ex.: 5585999999999)" aria-label="Telefone do destinatário"/>
        <button type="submit" disabled={loading}>{loading ? <LoaderCircle size={17} className="spin"/> : <Search size={17}/>} Consultar histórico</button>
      </form>
      {error && <div className="dossier-error"><AlertCircle size={17}/>{error}</div>}
    </div>
    {dossier && <div className="dossier-card dossier-print">
      <div style={{display:'flex',justifyContent:'space-between',gap:16,alignItems:'flex-start',flexWrap:'wrap'}}>
        <div><div className="dossier-muted">CONVERSACRM · DOCUMENTO DE AUDITORIA</div><h2 style={{margin:'6px 0'}}>Dossiê de comunicações</h2><div className="dossier-muted">Destinatário: {dossier.contact?.display_name || dossier.contact?.crm_name || dossier.contact?.whatsapp_name || 'Nome não cadastrado'} · {dossier.phone}</div></div>
        <button className="dossier-export no-print" onClick={exportPdf} disabled={exporting}>{exporting ? <LoaderCircle size={16} className="spin"/> : <FileDown size={16}/>} Exportar PDF</button>
      </div>
      <div className="dossier-muted" style={{marginTop:10}}>Gerado em {dateTime(dossier.generatedAt)} · {dossier.records.length} registro(s) de campanha</div>
      <div className="dossier-grid">
        <div className="dossier-stat"><small>Campanhas registradas</small><b>{dossier.records.length}</b></div>
        <div className="dossier-stat"><small>Entrega confirmada</small><b>{totalDelivered}</b></div>
        <div className="dossier-stat"><small>Leitura confirmada</small><b>{totalRead}</b></div>
        <div className="dossier-stat"><small>Eventos técnicos</small><b>{totalEvents}</b></div>
      </div>
      <div className="dossier-record">
        <h3 style={{marginTop:0}}>Consentimento e preferências</h3>
        {dossier.consents.length ? dossier.consents.map((consent,index)=><div key={String(consent.id || index)} className="dossier-event"><b>{consent.status === 'granted' ? 'Consentimento registrado' : 'Consentimento revogado'}</b><span>{dateTime(consent.granted_at || consent.revoked_at || consent.created_at)} · Origem: {consent.source || 'Não informada'} · Método: {consent.method || 'Não informado'}</span></div>) : <p className="dossier-muted">Nenhum registro de consentimento localizado no banco consultado.</p>}
        {dossier.optOuts.length > 0 && <p><b>Descadastramento:</b> {dossier.optOuts.map(item => dateTime(item.requested_at)).join(', ')}</p>}
      </div>
      <h3 style={{marginTop:22}}>Histórico das campanhas</h3>
      {dossier.records.length ? dossier.records.map((record,index)=><div className="dossier-record" key={String(record.id || index)}>
        <div style={{display:'flex',justifyContent:'space-between',gap:12,flexWrap:'wrap'}}><div><b>{record.campaign?.name || 'Campanha sem nome'}</b><div className="dossier-muted">Criada em {dateTime(record.campaign?.created_at)}</div></div><b>{statusLabel(record.status)}</b></div>
        <div className="dossier-grid">
          <div className="dossier-stat"><small>Remetente</small><b style={{fontSize:15}}>{record.sender?.phone || 'Não registrado'}</b></div>
          <div className="dossier-stat"><small>Submetida</small><b style={{fontSize:14}}>{dateTime(record.submitted_at || record.sent_at)}</b></div>
          <div className="dossier-stat"><small>Entregue</small><b style={{fontSize:14}}>{dateTime(record.delivered_at)}</b></div>
          <div className="dossier-stat"><small>Lida</small><b style={{fontSize:14}}>{dateTime(record.read_at)}</b></div>
        </div>
        <div><b>Conteúdo registrado no envio</b><p style={{whiteSpace:'pre-wrap',marginTop:6}}>{record.message_body_snapshot || 'Conteúdo não preservado.'}</p></div>
        <div className="dossier-muted">ID WhatsApp: {record.whatsapp_message_id || 'Não disponível'} · JID: {record.whatsapp_jid || 'Não disponível'} · Tentativas: {record.attempt_count ?? 0}</div>
        {record.failure_detail && <p className="dossier-muted">Ocorrência: {record.failure_code || 'Falha'} — {record.failure_detail}</p>}
        <h4>Eventos cronológicos</h4>
        {record.events?.length ? record.events.map((event: any,eventIndex: number)=><div className="dossier-event" key={String(event.id || eventIndex)}><span>{dateTime(event.occurred_at)}</span><span><b>{eventLabel(event.event_type)}</b>{event.provider_status ? ' · Status técnico: '+event.provider_status : ''}{event.payload_sha256 ? ' · SHA-256 do payload: '+event.payload_sha256 : ''}</span></div>) : <p className="dossier-muted">Nenhum evento técnico individual registrado.</p>}
        {record.documents?.map((document: any,docIndex: number)=><div key={String(document.id || docIndex)} className="dossier-muted">Documento: {document.file_name} · SHA-256: {document.sha256}</div>)}
      </div>) : <div className="dossier-record">Não há campanhas vinculadas a este telefone no banco consultado.</div>}
      <div className="dossier-record"><h3 style={{marginTop:0}}>Nota sobre interpretação das evidências</h3><p className="dossier-muted">Este documento reproduz os registros técnicos disponíveis no CRM na data de geração. “Enviada”, “entregue” e “lida” são estados distintos. A confirmação técnica de entrega ou leitura não identifica, por si só, quem utilizou o aparelho ou visualizou o conteúdo. Ausência de evento não comprova que a mensagem não tenha sido recebida.</p></div>
      <div className="dossier-muted" style={{marginTop:14}}>Fim do dossiê · Documento gerado pelo ConversaCRM</div>
    </div>}
  </section>;
}
