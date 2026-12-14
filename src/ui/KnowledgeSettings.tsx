import { useEffect, useRef, useState } from 'react';
import { mergeSenacKnowledge } from '../crm/senac-ce-modelo';

// Base de conhecimento do Copiloto: produtos de qualquer tipo, com preços, diferenciais e
// respostas para objeções. Cadastro individual ou em massa (planilha CSV).

type Product = {
  id: string; name: string; type: string; description: string; price: string; conditions: string;
  details: string; audience: string; differentials: string; objections: string; active: boolean;
};
type Base = { types: string[]; products: Product[]; notes: string };
type ApiFetch = (url: string, init?: RequestInit) => Promise<Response>;

const FIELDS: { key: keyof Product; label: string; column: string; long?: boolean; hint?: string }[] = [
  { key: 'name', label: 'Nome', column: 'nome' },
  { key: 'type', label: 'Tipo de produto', column: 'tipo' },
  { key: 'description', label: 'Descrição', column: 'descricao', long: true },
  { key: 'price', label: 'Preço', column: 'preco', hint: 'Ex.: R$ 850,00 à vista' },
  { key: 'conditions', label: 'Condições de pagamento', column: 'condicoes', long: true, hint: 'Parcelamento, descontos, bolsas...' },
  { key: 'details', label: 'Detalhes', column: 'detalhes', long: true, hint: 'Duração, carga horária, formato, local, horários' },
  { key: 'audience', label: 'Para quem é', column: 'publico', long: true },
  { key: 'differentials', label: 'Diferenciais', column: 'diferenciais', long: true },
  { key: 'objections', label: 'Objeções e respostas', column: 'objecoes', long: true, hint: 'Uma por linha. Ex.: "Está caro" => mostre o parcelamento e o retorno...' }
];

const emptyProduct = (type = ''): Product => ({ id: '', name: '', type, description: '', price: '', conditions: '', details: '', audience: '', differentials: '', objections: '', active: true });
const newId = () => `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function parseCsv(text: string): string[][] {
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const sep = (firstLine.match(/;/g)?.length || 0) >= (firstLine.match(/,/g)?.length || 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = []; let field = ''; let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some(cell => cell.trim())) rows.push(row);
  return rows;
}

const normalizeHeader = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

function downloadTemplate() {
  const header = FIELDS.map(f => f.column).join(';');
  const example = ['Técnico em Enfermagem', 'Curso', 'Curso técnico presencial', 'R$ 850,00 por mês', 'Até 12x no cartão; 10% de desconto à vista', '18 meses, noite, unidade Centro', 'Quem quer entrar na área da saúde', 'Estágio garantido; laboratórios próprios', '"Está caro" => mostre o parcelamento e o salário médio da área\n"Vou pensar" => pergunte qual dúvida ainda falta resolver']
    .map(cell => `"${cell.replace(/"/g, '""')}"`).join(';');
  const blob = new Blob(['﻿' + header + '\r\n' + example + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = 'modelo-produtos.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function KnowledgeSettings({ apiFetch }: { apiFetch: ApiFetch }) {
  const [base, setBase] = useState<Base>({ types: [], products: [], notes: '' });
  const [editing, setEditing] = useState<Product | null>(null);
  const [newType, setNewType] = useState('');
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    apiFetch('/api/admin/knowledge').then(r => r.json()).then(data => setBase({ types: data.types || [], products: data.products || [], notes: data.notes || '' })).catch(() => setStatus('Não foi possível carregar a base.'));
  }, []);

  async function persist(next: Base, message = 'Salvo.') {
    setBusy(true); setStatus('');
    try {
      const r = await apiFetch('/api/admin/knowledge', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Falha ao salvar.');
      setBase({ types: data.types || [], products: data.products || [], notes: data.notes || '' });
      setStatus(message);
      return true;
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Falha ao salvar.'); return false; }
    finally { setBusy(false); }
  }

  async function saveProduct() {
    if (!editing) return;
    if (!editing.name.trim()) { setStatus('Informe o nome do produto.'); return; }
    const product = { ...editing, id: editing.id || newId() };
    const exists = base.products.some(p => p.id === product.id);
    const products = exists ? base.products.map(p => p.id === product.id ? product : p) : [...base.products, product];
    if (await persist({ ...base, products }, exists ? 'Produto atualizado.' : 'Produto cadastrado.')) setEditing(null);
  }

  async function removeProduct(id: string) {
    const product = base.products.find(p => p.id === id);
    if (!product || !window.confirm(`Excluir "${product.name}" da base?`)) return;
    await persist({ ...base, products: base.products.filter(p => p.id !== id) }, 'Produto excluído.');
  }

  async function addType() {
    const name = newType.trim();
    if (!name || base.types.includes(name)) { setNewType(''); return; }
    if (await persist({ ...base, types: [...base.types, name] }, 'Tipo adicionado.')) setNewType('');
  }

  async function removeType(name: string) {
    if (base.products.some(p => p.type === name)) { setStatus(`Há produtos do tipo "${name}". Mude o tipo deles antes de remover.`); return; }
    await persist({ ...base, types: base.types.filter(t => t !== name) }, 'Tipo removido.');
  }

  async function importFile(file: File) {
    const rows = parseCsv(await file.text());
    if (rows.length < 2) { setStatus('A planilha está vazia. Use o modelo e salve como CSV.'); return; }
    const header = rows[0].map(normalizeHeader);
    const index = Object.fromEntries(FIELDS.map(f => [f.key, header.indexOf(normalizeHeader(f.column))]));
    if (index.name < 0) { setStatus('Não achei a coluna "nome". Use o modelo para baixar.'); return; }
    const products = [...base.products];
    let created = 0, updated = 0;
    for (const row of rows.slice(1)) {
      const item = emptyProduct();
      for (const f of FIELDS) { const i = index[f.key]; if (i >= 0) (item as any)[f.key] = (row[i] || '').trim(); }
      if (!item.name) continue;
      const at = products.findIndex(p => p.name.toLowerCase() === item.name.toLowerCase());
      if (at >= 0) {
        const merged = { ...products[at] };
        for (const f of FIELDS) if ((item as any)[f.key]) (merged as any)[f.key] = (item as any)[f.key];
        products[at] = merged; updated++;
      } else { products.push({ ...item, id: newId() }); created++; }
    }
    await persist({ ...base, products }, `Importação concluída: ${created} novo(s), ${updated} atualizado(s).`);
  }

  async function loadSenac() {
    if (!window.confirm('Carregar os cursos da Faculdade Senac Ceará (do site oficial) na base? Produtos com o mesmo nome são atualizados; nada é apagado.')) return;
    const merged = mergeSenacKnowledge(base);
    await persist(merged.base, `Faculdade Senac CE carregada: ${merged.created} novo(s), ${merged.updated} atualizado(s).`);
  }

  const visible = base.products.filter(p => !filter || p.type === filter);

  return (
    <div className="knowledge-settings">
      <div className="knowledge-head">
        <span><b>Base de conhecimento do Copiloto</b><small>Cadastre seus produtos, preços, diferenciais e as respostas para as objeções. O Copiloto usa isso para sugerir respostas.</small></span>
        <div className="knowledge-actions">
          <button type="button" onClick={() => setEditing(emptyProduct(base.types[0] || ''))} disabled={busy}>Novo produto</button>
          <button type="button" className="secondary" onClick={() => fileRef.current?.click()} disabled={busy}>Importar planilha (CSV)</button>
          <button type="button" className="secondary" onClick={downloadTemplate}>Baixar modelo</button>
          <button type="button" className="secondary" onClick={loadSenac} disabled={busy}>Carregar Faculdade Senac CE</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f); }}/>
        </div>
      </div>

      <div className="knowledge-types">
        <small>Tipos de produto:</small>
        {base.types.map(t => <span key={t} className="knowledge-chip">{t}<button type="button" title="Remover tipo" onClick={() => removeType(t)}>×</button></span>)}
        <input value={newType} onChange={e => setNewType(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void addType(); }} placeholder="Novo tipo"/>
        <button type="button" className="secondary" onClick={addType} disabled={busy || !newType.trim()}>Adicionar</button>
      </div>

      {editing && (
        <div className="knowledge-form">
          <div className="knowledge-grid">
            {FIELDS.map(f => (
              <label key={f.key} className={f.long ? 'wide' : ''}>
                <small>{f.label}</small>
                {f.key === 'type' ? (
                  <select value={editing.type} onChange={e => setEditing({ ...editing, type: e.target.value })}>
                    <option value="">Sem tipo</option>
                    {base.types.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                ) : f.long ? (
                  <textarea rows={f.key === 'objections' ? 5 : 3} value={editing[f.key] as string} placeholder={f.hint} onChange={e => setEditing({ ...editing, [f.key]: e.target.value })}/>
                ) : (
                  <input value={editing[f.key] as string} placeholder={f.hint} onChange={e => setEditing({ ...editing, [f.key]: e.target.value })}/>
                )}
              </label>
            ))}
            <label className="knowledge-active"><input type="checkbox" checked={editing.active} onChange={e => setEditing({ ...editing, active: e.target.checked })}/> Ativo (o Copiloto usa)</label>
          </div>
          <div className="knowledge-actions">
            <button type="button" onClick={saveProduct} disabled={busy}>{busy ? 'Salvando...' : 'Salvar produto'}</button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancelar</button>
          </div>
        </div>
      )}

      <div className="knowledge-list">
        <div className="knowledge-list-head">
          <small>{base.products.length} produto(s) cadastrado(s)</small>
          <select value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">Todos os tipos</option>
            {base.types.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        {visible.length === 0 ? <p className="knowledge-empty">Nenhum produto ainda. Cadastre um por vez ou importe a planilha.</p> : visible.map(p => (
          <div key={p.id} className={`knowledge-item${p.active ? '' : ' inactive'}`}>
            <span><b>{p.name}</b><small>{[p.type, p.price, p.active ? '' : 'inativo'].filter(Boolean).join(' · ')}</small></span>
            <button type="button" className="secondary" onClick={() => setEditing({ ...p })}>Editar</button>
            <button type="button" className="secondary danger" onClick={() => removeProduct(p.id)}>Excluir</button>
          </div>
        ))}
      </div>

      <label className="knowledge-notes">
        <small>Informações gerais (vale para todos os produtos: endereço, horários, políticas, tom de voz...)</small>
        <textarea rows={4} value={base.notes} onChange={e => setBase({ ...base, notes: e.target.value })}/>
        <button type="button" className="secondary" onClick={() => persist(base, 'Informações gerais salvas.')} disabled={busy}>Salvar informações gerais</button>
      </label>
      {status && <p className="knowledge-status">{status}</p>}
    </div>
  );
}
