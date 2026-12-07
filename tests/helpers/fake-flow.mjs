// Dublê de teste do fluxo "CRM - Armazenamento" do Power Automate, em memória.
// NÃO é usado pelo servidor e não representa uma conexão real: existe só para testar o
// adaptador de planilhas sem rede e sem conta. Imita o que importa do conector Excel
// Online (Business): linhas como objetos por nome de coluna; apóstrofo inicial vira
// "texto" e não é guardado; texto com "=" viraria fórmula; texto só com dígitos viraria número.
export const FAKE_FLOW_URL = 'https://fluxo.exemplo.invalid/workflows/teste/triggers/manual/paths/invoke?sig=assinatura-ficticia';

// Opções para simular falhas:
// - supportsFind: false imita o fluxo antigo, sem a ação "find" (responde 400 acao_invalida);
// - failWhen(body): devolve 500 sem executar a ação (fluxo fora do ar);
// - dropReplyWhen(body): executa a ação e "perde" a resposta (conexão cai depois da gravação).
export function createFakeFlow({ throttleFirst = 0, supportsFind = true, failWhen = null, dropReplyWhen = null } = {}) {
  const tables = new Map();
  const files = new Map();
  const calls = [];
  let throttles = throttleFirst;
  let nextId = 1;

  const reply = (status, body, headers = {}) => ({
    status,
    headers: { get: name => headers[name] ?? null },
    text: async () => (body === undefined ? '' : JSON.stringify(body))
  });
  function store(value) {
    if (typeof value !== 'string') return value;
    if (value.startsWith("'")) return value.slice(1);
    if (value.startsWith('=')) return { formula: value };
    if (/^\d+$/.test(value)) return Number(value);
    return value;
  }
  const read = value => (value && typeof value === 'object' ? '#FORMULA' : value);

  async function fetch(url, init) {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url !== FAKE_FLOW_URL) return reply(401, { error: { code: 'DirectApiAuthorizationRequired' } });
    if (throttles > 0) { throttles--; return reply(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '1' }); }
    if (failWhen?.(body)) return reply(500, { error: 'falha_no_fluxo' });
    const result = perform(body);
    if (dropReplyWhen?.(body)) throw new Error('conexão perdida');
    return result;
  }

  function perform(body) {
    const rows = () => { if (!tables.has(body.table)) tables.set(body.table, []); return tables.get(body.table); };
    switch (body.action) {
      case 'list':
        return reply(200, { rows: rows().map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, read(v)]))) });
      case 'add':
        rows().push(Object.fromEntries(Object.entries(body.row).map(([k, v]) => [k, store(v)])));
        return reply(200, { ok: true });
      case 'update': {
        const list = rows();
        const index = list.findIndex(row => String(row.rowKey) === body.key);
        if (index < 0) return reply(404, { error: { code: 'RowNotFound' } });
        list[index] = Object.fromEntries(Object.entries(body.row).map(([k, v]) => [k, store(v)]));
        return reply(200, { ok: true });
      }
      case 'upload': {
        // Como o OneDrive real (teste de 07/12/2026): mesmo nome substitui o conteúdo e mantém o id.
        const same = [...files.entries()].find(([, f]) => f.name === body.name);
        if (same) { same[1].data = Buffer.from(body.contentBase64, 'base64'); return reply(200, { id: same[0] }); }
        const id = 'item-' + nextId++;
        files.set(id, { name: body.name, data: Buffer.from(body.contentBase64, 'base64') });
        return reply(200, { id });
      }
      case 'find': {
        if (!supportsFind) return reply(400, { error: 'acao_invalida' });
        const entry = [...files.entries()].find(([, f]) => f.name === body.name);
        return entry ? reply(200, { id: entry[0], size: entry[1].data.length }) : reply(404, { error: 'nao_encontrado' });
      }
      case 'download': {
        const file = files.get(body.itemId);
        return file ? reply(200, { contentBase64: file.data.toString('base64') }) : reply(404, {});
      }
      default:
        return reply(400, { error: 'acao_invalida' });
    }
  }
  return { fetch, tables, files, calls };
}
