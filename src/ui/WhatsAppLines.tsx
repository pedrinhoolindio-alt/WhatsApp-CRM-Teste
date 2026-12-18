import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, PauseCircle, Plus, QrCode, XCircle } from 'lucide-react';
import { formatLinePhone, lineStatusLabel, type LineStatus } from './whatsapp-lines-view';

type ApiFetch = (url: string, init?: RequestInit) => Promise<Response>;

type Line = {
  id: string;
  name: string;
  enabled: boolean;
  phone: string;
  status: LineStatus;
  qr: string | null;
  companyId?: string;
  companyName?: string;
};

type CompanyOption = { id: string; name: string; active: boolean };

const ICONS: Record<LineStatus, typeof CheckCircle2> = {
  connected: CheckCircle2, qr: QrCode, connecting: Loader2, off: PauseCircle, disconnected: XCircle,
};

/**
 * Vários números de WhatsApp (Configurações > WhatsApp, só administrador). Cada número liga e
 * desliga sozinho. Desligar não desfaz o pareamento; remover sai do WhatsApp e apaga a sessão.
 * Estado sempre em texto e ícone, nunca só por cor.
 */
/** general: administrador geral (escolhe a empresa do número). O da empresa cadastra só na dele. */
export function WhatsAppLines({ apiFetch, general = true }: { apiFetch: ApiFetch; general?: boolean }) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [max, setMax] = useState(10);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState('');
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [newCompany, setNewCompany] = useState('');
  const alive = useRef(true);

  async function load() {
    try {
      const response = await apiFetch('/api/whatsapp/lines');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível carregar os números.');
      if (!alive.current) return;
      setLines(data.lines);
      setMax(data.max ?? 10);
      setLoadError('');
    } catch (error) {
      if (alive.current) setLoadError(error instanceof Error ? error.message : 'Não foi possível carregar os números.');
    }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    // Multiempresa: com mais de uma empresa, cada número novo escolhe a sua.
    if (general) apiFetch('/api/admin/companies').then(r => r.ok ? r.json() : null).then(data => {
      if (alive.current && Array.isArray(data?.companies)) setCompanies(data.companies.map((c: CompanyOption) => ({ id: c.id, name: c.name, active: c.active })));
    }).catch(() => undefined);
    // Estado ao vivo (QR, conectando, conectado) sem precisar recarregar a página.
    const timer = setInterval(load, 3000);
    return () => { alive.current = false; clearInterval(timer); };
  }, []);

  async function act(key: string, url: string, init: RequestInit, done: string) {
    setBusy(key); setMessage('');
    try {
      const response = await apiFetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Não foi possível concluir.');
      setMessage(done);
      await load();
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Não foi possível concluir.');
      return false;
    } finally { setBusy(''); }
  }

  async function add() {
    const name = newName.trim();
    if (!name) { setMessage('Dê um nome ao número (ex.: Vendas, Suporte).'); return; }
    const companyId = manyCompanies ? (newCompany || activeCompanies[0]?.id) : undefined;
    if (await act('add', '/api/whatsapp/lines', { method: 'POST', body: JSON.stringify({ name, ...(companyId ? { companyId } : {}) }) }, `Número "${name}" cadastrado. Leia o QR Code abaixo com o celular desse número.`)) setNewName('');
  }

  async function saveName() {
    if (!renaming) return;
    if (await act('rename-' + renaming.id, `/api/whatsapp/lines/${encodeURIComponent(renaming.id)}`, { method: 'PATCH', body: JSON.stringify({ name: renaming.name }) }, 'Nome salvo.')) setRenaming(null);
  }

  const manyCompanies = companies.length > 1;
  const activeCompanies = companies.filter(company => company.active);

  if (!lines) {
    return <div className="cfg-card wa-lines" role="status">{loadError || 'Carregando números...'}</div>;
  }

  return (
    <div className="cfg-stack wa-lines">
      <p className="cfg-help">Cada cliente é respondido pelo mesmo número em que escreveu. <b>Desligar</b> para de receber e enviar por aquele número, mas guarda o pareamento: para voltar, é só <b>Ligar</b>, sem QR Code. <b>Remover</b> desconecta o número do WhatsApp de vez.</p>
      {message && <p className="wa-lines-message" role="status">{message}</p>}
      {loadError && <p className="wa-lines-message" role="alert">{loadError}</p>}
      <ul className="wa-lines-list" aria-label="Números de WhatsApp">
        {lines.map(line => {
          const Icon = ICONS[line.status] ?? XCircle;
          const on = line.status === 'connected' || line.status === 'qr' || line.status === 'connecting';
          const titleId = `wa-line-${line.id}`;
          return (
            <li key={line.id} className={`cfg-card wa-line is-${line.status}`} aria-labelledby={titleId}>
              <div className="wa-line-head">
                <div>
                  {renaming?.id === line.id ? (
                    <label className="cfg-field">
                      <span>Nome do número</span>
                      <input value={renaming.name} maxLength={40} autoFocus onChange={e => setRenaming({ id: line.id, name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') void saveName(); if (e.key === 'Escape') setRenaming(null); }}/>
                    </label>
                  ) : <h3 id={titleId}>{line.name}</h3>}
                  <p className="wa-line-phone">{line.phone ? formatLinePhone(line.phone) : 'Número ainda não pareado'}</p>
                  {manyCompanies && line.companyName && <p className="wa-line-company">Empresa: <b>{line.companyName}</b></p>}
                </div>
                <strong className={`wa-line-status is-${line.status}`}><Icon size={20} aria-hidden className={line.status === 'connecting' ? 'wa-spin' : undefined}/> {lineStatusLabel(line.status)}</strong>
              </div>

              {line.status === 'qr' && line.qr && (
                <div className="wa-line-qr">
                  <img src={line.qr} alt={`QR Code para conectar o número ${line.name}`}/>
                  <ol>
                    <li>Abra o WhatsApp no celular deste número.</li>
                    <li>Toque em <b>Aparelhos conectados</b> e depois em <b>Conectar aparelho</b>.</li>
                    <li>Aponte a câmera para este código.</li>
                  </ol>
                </div>
              )}

              <div className="cfg-actions">
                {renaming?.id === line.id ? <>
                  <button type="button" onClick={saveName} disabled={busy !== ''}>Salvar nome</button>
                  <button type="button" className="cfg-secondary" onClick={() => setRenaming(null)}>Cancelar</button>
                </> : confirmRemove === line.id ? <>
                  <span className="wa-confirm-text">Remover "{line.name}"? O número sai do CRM e é desconectado do WhatsApp.</span>
                  <button type="button" className="cfg-danger" disabled={busy !== ''} onClick={async () => { if (await act('remove-' + line.id, `/api/whatsapp/lines/${encodeURIComponent(line.id)}`, { method: 'DELETE' }, `Número "${line.name}" removido.`)) setConfirmRemove(''); }}>Sim, remover</button>
                  <button type="button" className="cfg-secondary" onClick={() => setConfirmRemove('')}>Não remover</button>
                </> : <>
                  {on
                    ? <button type="button" aria-pressed="true" disabled={busy !== ''} onClick={() => act('off-' + line.id, `/api/whatsapp/lines/${encodeURIComponent(line.id)}/off`, { method: 'POST' }, `Número "${line.name}" desligado.`)}>{busy === 'off-' + line.id ? 'Desligando...' : 'Desligar'}</button>
                    : <button type="button" aria-pressed="false" disabled={busy !== ''} onClick={() => act('on-' + line.id, `/api/whatsapp/lines/${encodeURIComponent(line.id)}/on`, { method: 'POST' }, `Ligando "${line.name}"...`)}>{busy === 'on-' + line.id ? 'Ligando...' : 'Ligar'}</button>}
                  <button type="button" className="cfg-secondary" onClick={() => { setConfirmRemove(''); setRenaming({ id: line.id, name: line.name }); }}>Renomear</button>
                  <button type="button" className="cfg-danger" onClick={() => { setRenaming(null); setConfirmRemove(line.id); }}>Remover</button>
                </>}
              </div>
            </li>
          );
        })}
      </ul>

      <section className="cfg-card" aria-labelledby="wa-add-title">
        <div className="cfg-card-head">
          <h3 id="wa-add-title">Adicionar número</h3>
          <p>{lines.length >= max ? `O CRM aceita até ${max} números. Remova um para adicionar outro.` : 'Dê um nome (ex.: Vendas, Suporte, Unidade Centro). Em seguida aparece o QR Code para ler com o celular do número.'}</p>
        </div>
        <div className="cfg-row cfg-grow">
          <label className="cfg-field">
            <span>Nome do número</span>
            <input value={newName} maxLength={40} disabled={lines.length >= max} onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void add(); }} placeholder="Ex.: Vendas"/>
          </label>
          {manyCompanies && <label className="cfg-field">
            <span>Empresa</span>
            <select value={newCompany || activeCompanies[0]?.id || ''} disabled={lines.length >= max} onChange={e => setNewCompany(e.target.value)} data-testid="new-line-company">
              {activeCompanies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
            </select>
          </label>}
          <button type="button" onClick={add} disabled={busy !== '' || lines.length >= max}><Plus size={18} aria-hidden/> {busy === 'add' ? 'Adicionando...' : 'Adicionar número'}</button>
        </div>
      </section>
    </div>
  );
}
