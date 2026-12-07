// Dublê de teste do Microsoft Graph (OneDrive + tabelas do Excel), em memória.
// NÃO é usado pelo servidor e não representa uma conexão real: existe só para testar
// o adaptador de planilhas sem rede e sem conta. Imita as regras do Excel que importam
// aqui: apóstrofo inicial vira "texto" e não é guardado; texto com "=" vira fórmula.
const TOKEN = 'token-de-teste';

export function createFakeGraph({ throttleFirst = 0 } = {}) {
  const tables = new Map(); // nome -> array de linhas (arrays de células)
  const files = new Map();  // id -> { path, data }
  const uploads = new Map(); // url -> { path, chunks, total }
  const log = [];
  let throttles = throttleFirst;
  let nextId = 1;

  const reply = (status, body, headers = {}) => ({
    status,
    headers: { get: name => headers[name] ?? null },
    text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => (body instanceof Uint8Array ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body)).buffer)
  });

  function storeCell(value) {
    if (typeof value !== 'string') return value;
    if (value.startsWith("'")) return value.slice(1);
    if (value.startsWith('=')) return { formula: value };
    if (/^\d+$/.test(value)) return Number(value); // Excel converteria em número
    return value;
  }
  const readCell = value => (value && typeof value === 'object' ? '#FORMULA' : value);

  async function fetch(url, init) {
    log.push({ method: init.method, url, headers: init.headers });
    const pre = url.startsWith('https://upload.fake/');
    if (!pre && init.headers.Authorization !== `Bearer ${TOKEN}`) return reply(401, { error: { code: 'InvalidAuthenticationToken' } });
    if (pre && init.headers.Authorization) return reply(401, { error: { code: 'unexpectedAuthHeader' } });
    if (throttles > 0) { throttles--; return reply(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '1' }); }

    const u = new URL(url);
    const path = decodeURIComponent(u.pathname);
    let m;
    if ((m = path.match(/\/workbook\/tables\/([^/]+)\/rows\/itemAt\(index=(\d+)\)$/)) && init.method === 'PATCH') {
      const rows = tables.get(m[1]) ?? [];
      const index = Number(m[2]);
      if (!rows[index]) return reply(404, { error: { code: 'ItemNotFound' } });
      rows[index] = JSON.parse(init.body).values[0].map(storeCell);
      return reply(200, {});
    }
    if ((m = path.match(/\/workbook\/tables\/([^/]+)\/rows$/))) {
      if (!tables.has(m[1])) tables.set(m[1], []);
      const rows = tables.get(m[1]);
      if (init.method === 'POST') { rows.push(JSON.parse(init.body).values[0].map(storeCell)); return reply(201, {}); }
      const top = Number(u.searchParams.get('$top') ?? 100);
      const skip = Number(u.searchParams.get('$skip') ?? 0);
      return reply(200, { value: rows.slice(skip, skip + top).map((row, i) => ({ index: skip + i, values: [row.map(readCell)] })) });
    }
    if ((m = path.match(/^\/v1\.0\/me\/drive\/items\/([^/]+)\/content$/)) && init.method === 'GET') {
      const file = files.get(m[1]);
      return file ? reply(200, file.data) : reply(404, { error: { code: 'itemNotFound' } });
    }
    if (path.endsWith(':/createUploadSession')) {
      const uploadUrl = `https://upload.fake/${nextId++}`;
      uploads.set(uploadUrl, { path: path.slice(0, -':/createUploadSession'.length), chunks: [] });
      return reply(200, { uploadUrl });
    }
    if (pre) {
      const up = uploads.get(url);
      const [, start, end, total] = init.headers['Content-Range'].match(/bytes (\d+)-(\d+)\/(\d+)/).map(Number);
      up.chunks.push(init.body);
      if (end + 1 < total) return reply(202, { nextExpectedRanges: [`${end + 1}-`] });
      const data = new Uint8Array(total); let offset = 0;
      for (const chunk of up.chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
      const id = 'item-' + nextId++;
      files.set(id, { path: up.path, data });
      return reply(201, { id });
    }
    if (path.endsWith(':/content') && init.method === 'PUT') {
      const filePath = path.slice(0, -':/content'.length);
      if ([...files.values()].some(f => f.path === filePath)) return reply(409, { error: { code: 'nameAlreadyExists' } });
      const id = 'item-' + nextId++;
      files.set(id, { path: filePath, data: new Uint8Array(init.body) });
      return reply(201, { id });
    }
    return reply(400, { error: { code: 'fakeRouteNotFound' } });
  }

  return { fetch, tables, files, log, token: TOKEN };
}
