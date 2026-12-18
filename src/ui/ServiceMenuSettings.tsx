import { useEffect, useState } from 'react';
import { menuText, normalizeMenu, type ServiceMenu, type ServiceMenuOption } from '../crm/service-menu';
import { SENAC_CE_MENU } from '../crm/senac-ce-modelo';

type ApiFetch = (url: string, init?: RequestInit) => Promise<Response>;

// Menu de atendimento: opções numeradas enviadas junto com a boas-vindas e respondidas
// automaticamente enquanto o atendimento está na Sala de Espera e ninguém assumiu.
export function ServiceMenuSettings({ apiFetch }: { apiFetch: ApiFetch }) {
  const [menu, setMenu] = useState<ServiceMenu>(normalizeMenu({}));
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiFetch('/api/admin/service-menu').then(r => r.json()).then(data => setMenu({ ...normalizeMenu(data), enabled: data.enabled === true })).catch(() => setStatus('Não foi possível carregar o menu.'));
  }, []);
  const setOption = (index: number, patch: Partial<ServiceMenuOption>) => setMenu(m => ({ ...m, options: m.options.map((o, i) => i === index ? { ...o, ...patch } : o) }));
  const removeOption = (index: number) => setMenu(m => ({ ...m, options: m.options.filter((_, i) => i !== index).map((o, i) => ({ ...o, key: String(i + 1) })) }));
  const addOption = () => setMenu(m => ({ ...m, options: [...m.options, { key: String(m.options.length + 1), label: '', reply: '', handoff: false }] }));
  function loadSenac() {
    if (menu.options.length && !window.confirm('Trocar as opções atuais pelo modelo da Faculdade Senac Ceará? Nada é salvo até você clicar em Salvar.')) return;
    setMenu({ ...SENAC_CE_MENU, enabled: menu.enabled, options: SENAC_CE_MENU.options.map(o => ({ ...o })) });
    setStatus('Modelo carregado. Revise e clique em Salvar.');
  }
  async function save() {
    setBusy(true); setStatus('');
    try {
      const r = await apiFetch('/api/admin/service-menu', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(menu) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Falha ao salvar.');
      setMenu({ ...normalizeMenu(data), enabled: data.enabled === true });
      setStatus(data.enabled ? 'Salvo. O menu vai para cada novo atendimento.' : 'Salvo. Menu desligado.');
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Falha ao salvar.'); }
    finally { setBusy(false); }
  }
  return (
    <div className="welcome-settings service-menu-settings">
      <span><b>Menu de atendimento</b><small>Vai junto com a boas-vindas quando um cliente abre um novo atendimento. Enquanto ninguém assume a conversa, o CRM responde sozinho ao número que o cliente digitar (até 8 respostas). Texto que não é opção recebe uma ajuda uma vez só; depois a mensagem espera o atendente. Quando alguém assume ou responde, o menu para.</small></span>
      <label className="welcome-toggle"><input type="checkbox" checked={menu.enabled} onChange={e => setMenu(m => ({ ...m, enabled: e.target.checked }))}/> Ligado</label>
      <label className="welcome-toggle"><input type="checkbox" checked={menu.aiSdr} onChange={e => setMenu(m => ({ ...m, aiSdr: e.target.checked }))}/> IA de pré-atendimento depois do menu</label>
      <small className="service-menu-hint">Ligada: quando o cliente escreve algo que não é número do menu, a IA conversa com ele usando só a base de conhecimento, faz as perguntas de qualificação (curso, ensino médio, Enem, turno, desconto), diz a forma de ingresso e passa para um atendente no fechamento ou quando não souber responder. O resumo fica nas observações do atendimento. Sem IA configurada, o cliente é passado direto para um atendente.</small>
      <label className="service-menu-field">Pergunta antes das opções<input value={menu.intro} maxLength={300} onChange={e => setMenu(m => ({ ...m, intro: e.target.value }))}/></label>
      <ol className="service-menu-options">
        {menu.options.map((o, i) => (
          <li key={i}>
            <div className="service-menu-row">
              <strong aria-hidden="true">{i + 1}</strong>
              <label className="service-menu-field">Opção {i + 1}<input value={o.label} maxLength={80} onChange={e => setOption(i, { label: e.target.value })} placeholder="Ex.: Cursos de graduação"/></label>
              <label className="welcome-toggle"><input type="checkbox" checked={o.handoff} onChange={e => setOption(i, { handoff: e.target.checked })}/> Passa para atendente</label>
              <button type="button" className="secondary danger" onClick={() => removeOption(i)} aria-label={`Remover opção ${i + 1}`}>Remover</button>
            </div>
            <label className="service-menu-field">Resposta automática<textarea rows={3} maxLength={1500} value={o.reply} onChange={e => setOption(i, { reply: e.target.value })}/></label>
          </li>
        ))}
      </ol>
      <label className="service-menu-field">Rodapé depois de cada resposta<input value={menu.footer} maxLength={300} onChange={e => setMenu(m => ({ ...m, footer: e.target.value }))}/></label>
      <label className="service-menu-field">Quando o cliente digita algo que não é opção<input value={menu.fallback} maxLength={300} onChange={e => setMenu(m => ({ ...m, fallback: e.target.value }))}/></label>
      {menu.options.length > 0 && <details className="service-menu-preview"><summary>Ver como o cliente recebe</summary><pre>{menuText(menu)}</pre></details>}
      <div className="welcome-actions">
        <button type="button" onClick={save} disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
        <button type="button" className="secondary" onClick={addOption} disabled={busy || menu.options.length >= 9}>Adicionar opção</button>
        <button type="button" className="secondary" onClick={loadSenac} disabled={busy}>Carregar modelo Faculdade Senac CE</button>
        {status && <small role="status">{status}</small>}
      </div>
    </div>
  );
}
