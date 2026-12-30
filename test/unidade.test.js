// Testes sem rede, com fonte e cache falsos. Uso: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarApp } from '../src/index.js';
import { criarCliente, ErroFonte } from '../src/comexstat.js';
import { ErroEntrada, municipioComexParaIbge, municipioIbgeParaComex, ufParaComex } from '../src/codigos.js';
import { validar } from '../src/validacao.js';
import * as validacao from '../src/validacao.js';

function clienteFalso() {
  const chamadas = [];
  return {
    chamadas,
    async obter(caminho, { corpo = null } = {}) {
      chamadas.push({ caminho, corpo });
      if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
      if (caminho.startsWith('/tables/cities')) return { success: true, data: [{ id: '3170701', text: 'Varginha - MG' }, { id: '3450308', text: 'São Paulo - SP' }] };
      if (caminho.startsWith('/general')) return { success: true, data: { list: [
        { year: '2025', country: 'Estados Unidos', metricFOB: '150', metricKG: '10' },
        { year: '2025', country: 'Alemanha', metricFOB: '300', metricKG: '20' },
      ] } };
      if (caminho.startsWith('/cities')) return { success: true, data: { list: [
        { year: '2025', noMunMinsgUf: 'São Paulo - SP', metricFOB: '5', metricKG: '1' },
        { year: '2025', noMunMinsgUf: 'Varginha - MG', metricFOB: '9', metricKG: '2' },
      ] } };
      throw new Error(`caminho inesperado: ${caminho}`);
    },
  };
}

async function rpc(app, mensagem, cabecalhos = {}) {
  const r = await app.fetch(new Request('https://transformai.app.br/mcp/comexstat', {
    method: 'POST', body: JSON.stringify(mensagem), headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...cabecalhos },
  }));
  return { status: r.status, corpo: r.status === 202 ? null : await r.json() };
}

const HORA = 3_600_000;
const TRINTA_DIAS = 30 * 24 * HORA;
const DATA_INICIAL = '2026-11-18T12:00:00.000Z';
const CAMINHO_COMERCIO = '/general?language=pt';
const CONSULTA = { fluxo: 'exportacao', de: '2025-01', ate: '2025-12' };

function ambienteCache(t, fetch) {
  let agora = Date.parse(DATA_INICIAL);
  t.mock.method(Date, 'now', () => agora);
  // Mantém as entradas além do max-age para também exercitar o limite de idade do cliente.
  const entradas = new Map();
  const cache = {
    async match(chave) { return entradas.get(chave.url)?.clone(); },
    async put(chave, resposta) { entradas.set(chave.url, resposta.clone()); },
  };
  return { cliente: criarCliente({ cache, fetch }), entradas, avancar: (ms) => { agora += ms; } };
}

async function chamarFerramenta(app, nome, args) {
  return (await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nome, arguments: args } })).corpo.result;
}

test('cache: usa a resposta fresca sem consultar a fonte pelas primeiras 6 horas', async (t) => {
  const data = { success: true, data: { list: [] } };
  const fonte = t.mock.fn(async () => Response.json(data));
  const { cliente, avancar, entradas } = ambienteCache(t, fonte);
  const opcoes = { corpo: { flow: 'export' }, aoUsarCopia: t.mock.fn() };
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO, opcoes), data);
  avancar(6 * HORA - 1);
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO, opcoes), data);
  assert.equal(fonte.mock.callCount(), 1);
  assert.equal(opcoes.aoUsarCopia.mock.callCount(), 0);
  assert.equal([...entradas.values()][0].headers.get('Cache-Control'), `public, max-age=${TRINTA_DIAS / 1000}`);
});

test('cache: uma entrada antiga sem data ainda vale enquanto estiver no cache', async (t) => {
  const fonte = t.mock.fn(async () => Response.json({ data: 1 }));
  const { cliente, entradas } = ambienteCache(t, fonte);
  await cliente.obter(CAMINHO_COMERCIO);
  const [chave] = entradas.keys();
  entradas.set(chave, Response.json({ data: 2 }, { headers: { 'Cache-Control': 'public, max-age=21600' } }));
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO), { data: 2 });
  assert.equal(fonte.mock.callCount(), 1);
});

test('cache: renova a cópia vencida quando a fonte responde', async (t) => {
  let versao = 1;
  const fonte = t.mock.fn(async () => Response.json({ data: versao }));
  const { cliente, avancar } = ambienteCache(t, fonte);
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO), { data: 1 });
  avancar(6 * HORA);
  versao = 2;
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO), { data: 2 });
  avancar(6 * HORA - 1);
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO), { data: 2 });
  assert.equal(fonte.mock.callCount(), 2);
});

test('MCP: indica as cópias vencidas na procedência em caso de 503 ou erro de rede', async (t) => {
  const respostas = clienteFalso();
  let indisponivel = false;
  const { cliente, avancar } = ambienteCache(t, async (url, { body }) => {
    if (indisponivel) {
      if (body) throw new TypeError('rede indisponível');
      return new Response(null, { status: 503 });
    }
    return Response.json(await respostas.obter(new URL(url).pathname));
  });
  const app = criarApp({ cliente });
  const normal = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  avancar(HORA);
  indisponivel = true;
  const parcial = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  const aviso = (caminho) => `O serviço do Comex Stat não respondeu com sucesso à requisição ${caminho}. Esta parte da resposta usa a cópia armazenada em ${DATA_INICIAL} (UTC).`;
  const avisoDatas = aviso('/general/dates/updated?language=pt');
  assert.deepEqual(parcial.procedencia.observacoes, [...normal.procedencia.observacoes, avisoDatas]);

  avancar(5 * HORA);
  const resposta = await chamarFerramenta(app, 'consultar_comercio', CONSULTA);
  const saida = resposta.structuredContent;
  assert.deepEqual(saida.totais, normal.totais);
  assert.equal(saida.procedencia.dados_atualizados_em, normal.procedencia.dados_atualizados_em);
  assert.deepEqual(saida.procedencia.observacoes.slice(normal.procedencia.observacoes.length).sort(), [aviso(CAMINHO_COMERCIO), avisoDatas].sort());
  assert.deepEqual(JSON.parse(resposta.content[0].text), saida);
});

test('cache: usa a cópia se o tempo limite for atingido durante a leitura da resposta', async (t) => {
  const { cliente, avancar } = ambienteCache(t, async (_url, { signal }) => ({
    ok: true,
    async json() {
      signal?.throwIfAborted();
      return { data: 1 };
    },
  }));
  await cliente.obter(CAMINHO_COMERCIO);
  avancar(6 * HORA);
  const timeout = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new DOMException('Tempo limite atingido', 'TimeoutError')));
  const aoUsarCopia = t.mock.fn();
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO, { aoUsarCopia }), { data: 1 });
  assert.deepEqual(timeout.mock.calls[0].arguments, [15_000]);
  assert.deepEqual(aoUsarCopia.mock.calls[0].arguments, [DATA_INICIAL]);
});

test('MCP: sem cópia para o mesmo corpo, mantém o erro da fonte', async (t) => {
  const respostas = clienteFalso();
  let indisponivel = false;
  const { cliente } = ambienteCache(t, async (url, { body }) => {
    if (indisponivel && body) return new Response(null, { status: 503 });
    return Response.json(await respostas.obter(new URL(url).pathname));
  });
  const app = criarApp({ cliente });
  assert.ok((await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent);
  indisponivel = true;
  const r = await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, fluxo: 'importacao' });
  assert.equal(r.isError, true);
  assert.equal(r.content[0].text, 'O Comex Stat respondeu 503 para POST /general?language=pt.');
});

test('cache: aceita cópia de até 30 dias e recusa cópia mais antiga', async (t) => {
  let indisponivel = false;
  const { cliente, avancar } = ambienteCache(t, async () => indisponivel ? new Response(null, { status: 503 }) : Response.json({ data: 1 }));
  await cliente.obter(CAMINHO_COMERCIO);
  indisponivel = true;
  avancar(TRINTA_DIAS);
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO), { data: 1 });
  avancar(1);
  await assert.rejects(cliente.obter(CAMINHO_COMERCIO), ErroFonte);
});

test('MCP: indica o uso da tabela de municípios vencida a cada consulta', async (t) => {
  const respostas = clienteFalso();
  let indisponivel = false;
  const { cliente, avancar } = ambienteCache(t, async (url) => {
    const caminho = new URL(url).pathname;
    if (indisponivel && caminho === '/tables/cities') return new Response(null, { status: 503 });
    return Response.json(await respostas.obter(caminho));
  });
  const app = criarApp({ cliente });
  const args = { ...CONSULTA, detalhar_por: ['municipio'] };
  const normal = (await chamarFerramenta(app, 'consultar_municipios', args)).structuredContent;
  avancar(24 * HORA);
  indisponivel = true;
  for (let i = 0; i < 2; i++) {
    const saida = (await chamarFerramenta(app, 'consultar_municipios', args)).structuredContent;
    assert.deepEqual(saida.linhas, normal.linhas);
    assert.match(saida.procedencia.observacoes.at(-1), /\/tables\/cities\?.*cópia armazenada em 2026-11-18T12:00:00\.000Z/);
  }
});

test('REST: a atualização ganha procedência quando usa uma cópia', async (t) => {
  const respostas = clienteFalso();
  let indisponivel = false;
  const { cliente, avancar } = ambienteCache(t, async (url) => indisponivel
    ? new Response(null, { status: 503 })
    : Response.json(await respostas.obter(new URL(url).pathname)));
  const app = criarApp({ cliente });
  const consultar = () => app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/atualizacao'));
  const normal = await (await consultar()).json();
  assert.equal(normal.procedencia, undefined);
  avancar(HORA);
  indisponivel = true;
  const resposta = await consultar();
  assert.equal(resposta.status, 200);
  const { dados_gerais, procedencia } = await resposta.json();
  assert.deepEqual(dados_gerais, normal.dados_gerais);
  assert.equal(procedencia.observacoes.length, 2);
  assert.ok(procedencia.observacoes.every((aviso) => aviso.includes(DATA_INICIAL)));
});

test('códigos: UF e município do IBGE para o Comex Stat e de volta', () => {
  assert.equal(ufParaComex('MG'), '33');
  assert.equal(ufParaComex('sp'), '41');
  assert.equal(ufParaComex('AC'), '12');
  assert.equal(municipioIbgeParaComex('3550308'), '3450308'); // São Paulo
  assert.equal(municipioIbgeParaComex('5208707'), '5308707'); // Goiânia
  assert.equal(municipioIbgeParaComex('5300108'), '5400108'); // Brasília
  assert.equal(municipioIbgeParaComex('3170701'), '3170701'); // Varginha (MG não muda)
  assert.equal(municipioComexParaIbge('3450308'), '3550308');
  assert.equal(municipioComexParaIbge('5308707'), '5208707');
  assert.equal(municipioComexParaIbge('5400108'), '5300108');
});

test('MCP: initialize negocia a versão e lista as cinco ferramentas', async () => {
  const app = criarApp({ cliente: clienteFalso() });
  const ini = await rpc(app, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(ini.corpo.result.protocolVersion, '2025-06-18');
  assert.equal(ini.corpo.result.serverInfo.name, 'transformai-comexstat');
  assert.ok(ini.corpo.result.capabilities.tools);
  const desconhecida = await rpc(app, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.equal(desconhecida.corpo.result.protocolVersion, '2025-11-25');
  assert.equal((await rpc(app, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const lista = await rpc(app, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
  assert.deepEqual(lista.corpo.result.tools.map((t) => t.name), ['atualizacao', 'buscar_produto', 'buscar_pais', 'consultar_comercio', 'consultar_municipios']);
  assert.equal((await rpc(app, { jsonrpc: '2.0', id: 4, method: 'resources/list' })).corpo.error.code, -32601);
});

test('consultar_comercio: traduz UF, manda SH4 como texto e devolve procedência', async () => {
  const cliente = clienteFalso();
  const app = criarApp({ cliente });
  const r = await rpc(app, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'consultar_comercio', arguments: { fluxo: 'exportacao', de: '2025-01', ate: '2025-12', uf: ['MG'], sh4: ['0901'], detalhar_por: ['pais'] } } });
  const res = r.corpo.result;
  assert.notEqual(res.isError, true);
  const enviado = cliente.chamadas.find((c) => c.caminho.startsWith('/general?')).corpo;
  assert.deepEqual(enviado, { flow: 'export', monthDetail: false, period: { from: '2025-01', to: '2025-12' }, filters: [{ filter: 'heading', values: ['0901'] }, { filter: 'state', values: ['33'] }], details: ['country'], metrics: ['metricFOB', 'metricKG'] });
  const s = res.structuredContent;
  assert.equal(s.linhas[0].pais, 'Alemanha', 'ordenado por FOB');
  assert.equal(s.linhas[0].fob_usd, 300);
  assert.equal(s.totais.fob_usd, 450);
  assert.equal(s.procedencia.dados_atualizados_em, '2026-11-06');
  assert.equal(s.procedencia.ultimo_mes_disponivel, '2026-10');
  assert.deepEqual(s.procedencia.consulta.corpo, enviado);
  assert.match(s.procedencia.traducoes[0].para, /state 33/);
  assert.equal(JSON.parse(res.content[0].text).totais.fob_usd, 450);
});

test('descoberta progressiva: maiores categorias por padrão, série em ordem, completo quando pedido', async () => {
  const app = criarApp({ cliente: clienteFalso() });
  const chamar = async (args) => (await rpc(app, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'consultar_comercio', arguments: { fluxo: 'exportacao', de: '2025-01', ate: '2025-12', detalhar_por: ['pais'], ...args } } })).corpo.result.structuredContent;
  const resumo = await chamar({ limite: 1 });
  assert.deepEqual(resumo.linhas.map((l) => l.pais), ['Alemanha']);
  assert.equal(resumo.totais.fob_usd, 450, 'os totais são sempre do conjunto inteiro');
  assert.deepEqual(resumo.outros, { categorias: 1, linhas: 1, fob_usd: 150, kg: 10 });
  assert.match(resumo.aviso, /completo/);
  assert.equal(resumo.procedencia.como_refazer, undefined);
  assert.ok(resumo.procedencia.consulta.corpo, 'a consulta exata vai sempre');
  const tudo = await chamar({ limite: 1, detalhe: 'completo' });
  assert.equal(tudo.linhas.length, 2);
  assert.equal(tudo.outros, undefined);
  assert.match(tudo.procedencia.como_refazer, /mesmo corpo/);

  // Série mensal: categorias pela soma no período; dentro de cada uma, ordem cronológica.
  const mensal = { async obter(caminho) {
    if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
    return { success: true, data: { list: [
      { year: '2025', monthNumber: '2', country: 'A', metricFOB: '10' },
      { year: '2025', monthNumber: '10', country: 'A', metricFOB: '1' },
      { year: '2025', monthNumber: '1', country: 'A', metricFOB: '5' },
      { year: '2025', monthNumber: '1', country: 'B', metricFOB: '100' },
    ] } };
  } };
  const app2 = criarApp({ cliente: mensal });
  const s = (await rpc(app2, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'consultar_comercio', arguments: { fluxo: 'exportacao', de: '2025-01', ate: '2025-12', detalhar_por: ['pais'], por_mes: true, detalhe: 'completo' } } })).corpo.result.structuredContent;
  assert.deepEqual(s.linhas.map((l) => `${l.pais}${l.mes}`), ['B1', 'A1', 'A2', 'A10']);
  assert.equal(s.categorias, 2);
});

test('consultar_municipios: traduz município e devolve o código IBGE de cada linha', async () => {
  const cliente = clienteFalso();
  const app = criarApp({ cliente });
  const r = await rpc(app, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'consultar_municipios', arguments: { fluxo: 'exportacao', de: '2025-01', ate: '2025-12', municipio_ibge: ['3550308', '3170701'], detalhar_por: ['municipio'] } } });
  const s = r.corpo.result.structuredContent;
  const enviado = cliente.chamadas.find((c) => c.caminho.startsWith('/cities?')).corpo;
  assert.deepEqual(enviado.filters, [{ filter: 'city', values: ['3450308', '3170701'] }]);
  assert.deepEqual(s.linhas.map((l) => [l.municipio, l.municipio_ibge]), [['Varginha - MG', '3170701'], ['São Paulo - SP', '3550308']]);
  assert.equal(s.procedencia.traducoes.length, 1, 'só São Paulo muda de código');
  assert.match(s.procedencia.observacoes[0], /declarante/);
});

test('entrada inválida vira isError, sem chamar a fonte', async () => {
  const cliente = clienteFalso();
  const app = criarApp({ cliente });
  const casos = [
    [{ fluxo: 'exportacao', de: '2025-01', ate: '2025-12', sh4: ['901'] }, /formato inválido/],
    [{ fluxo: 'exportacao', de: '2025-12', ate: '2025-01' }, /depois do final/],
    [{ fluxo: 'exportacao', de: '2025-01', ate: '2025-12', metricas: ['cif'] }, /só existe na importação/],
    [{ fluxo: 'exportacao', de: '2025-01', ate: '2025-12', uf: ['XX'] }, /UF desconhecida/],
    [{ fluxo: 'exportacao', de: '2025-01', ate: '2025-12', estado: 'MG' }, /Campo desconhecido/],
    [{ fluxo: 'exportacao', de: '1990-01', ate: '1995-12' }, /formato inválido/],
  ];
  for (const [args, esperado] of casos) {
    const r = await rpc(app, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'consultar_comercio', arguments: args } });
    assert.equal(r.corpo.result.isError, true, JSON.stringify(args));
    assert.match(r.corpo.result.content[0].text, esperado);
  }
  assert.equal(cliente.chamadas.length, 0);
});

test('HTTP: GET de navegador vai para a documentação, GET de cliente recebe 405, CORS no OPTIONS', async () => {
  const app = criarApp({ cliente: clienteFalso() });
  const nav = await app.fetch(new Request('https://transformai.app.br/mcp/comexstat', { headers: { Accept: 'text/html' } }));
  assert.equal(nav.status, 302);
  const sse = await app.fetch(new Request('https://transformai.app.br/mcp/comexstat', { headers: { Accept: 'text/event-stream' } }));
  assert.equal(sse.status, 405);
  const pre = await app.fetch(new Request('https://transformai.app.br/mcp/comexstat', { method: 'OPTIONS' }));
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), '*');
});

test('REST: mesma ferramenta, OpenAPI servido e erros com status', async () => {
  const app = criarApp({ cliente: clienteFalso() });
  const ok = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/comercio', { method: 'POST', body: JSON.stringify({ fluxo: 'exportacao', de: '2025-01', ate: '2025-12' }) }));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).totais.fob_usd, 450);
  const spec = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/openapi.json'));
  assert.equal(spec.headers.get('Cache-Control'), 'private, no-cache');
  assert.equal((await spec.json()).openapi, '3.1.0');
  const ruim = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/comercio', { method: 'POST', body: JSON.stringify({ fluxo: 'x' }) }));
  assert.equal(ruim.status, 400);
  const at = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/atualizacao'));
  assert.equal((await at.json()).dados_gerais.ultimo_mes, '2026-10');
  assert.equal((await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/nada'))).status, 404);
});

test('cache + procedência: virada de edição do MDIC invalida o cache de dados e falha em vez de misturar edições', async (t) => {
  let edicao = { updated: '2026-11-06', year: '2026', monthNumber: '10' };
  let fob = '1000';
  let falharDados = false;
  let chamadasDados = 0;
  const { cliente, avancar } = ambienteCache(t, async (url) => {
    const caminho = new URL(url).pathname;
    if (caminho.endsWith('/dates/updated')) return Response.json({ success: true, data: edicao });
    chamadasDados += 1;
    if (falharDados) return new Response(null, { status: 503 });
    return Response.json({ success: true, data: { list: [{ year: '2026', country: 'China', metricFOB: fob, metricKG: '50' }] } });
  });
  const app = criarApp({ cliente });

  const primeira = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  assert.equal(primeira.totais.fob_usd, 1000);
  assert.equal(primeira.procedencia.dados_atualizados_em, '2026-11-06');
  assert.equal(primeira.procedencia.ultimo_mes_disponivel, '2026-10');
  assert.equal(primeira.procedencia.consultado_em, DATA_INICIAL);
  assert.equal(chamadasDados, 1);

  // Após 2 h (antes das 6 h do TTL de dados), o MDIC publica nova edição.
  avancar(2 * HORA);
  edicao = { updated: '2026-12-04', year: '2026', monthNumber: '11' };
  fob = '1100';
  const segunda = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  assert.equal(segunda.totais.fob_usd, 1100);
  assert.equal(segunda.procedencia.dados_atualizados_em, '2026-12-04');
  assert.equal(segunda.procedencia.ultimo_mes_disponivel, '2026-11');
  assert.equal(segunda.procedencia.consultado_em, new Date(Date.parse(DATA_INICIAL) + 2 * HORA).toISOString());
  assert.equal(chamadasDados, 2);

  // Queda no meio: edição nova publicada, mas consulta de dados retorna 503 -> não mistura edição velha com data nova.
  avancar(2 * HORA);
  edicao = { updated: '2027-01-05', year: '2026', monthNumber: '12' };
  falharDados = true;
  const erro = await chamarFerramenta(app, 'consultar_comercio', CONSULTA);
  assert.equal(erro.isError, true);
  assert.match(erro.content[0].text, /503/);
  assert.equal(chamadasDados, 3);
});

test('cache + procedência: consultar_municipios também amarra o cache à edição do MDIC', async (t) => {
  let edicao = { updated: '2026-11-06', year: '2026', monthNumber: '10' };
  let fob = '500';
  let chamadasDados = 0;
  const { cliente, avancar } = ambienteCache(t, async (url) => {
    const caminho = new URL(url).pathname;
    if (caminho.endsWith('/dates/updated')) return Response.json({ success: true, data: edicao });
    chamadasDados += 1;
    return Response.json({ success: true, data: { list: [{ year: '2026', noMunMinsgUf: 'Varginha - MG', metricFOB: fob, metricKG: '10' }] } });
  });
  const app = criarApp({ cliente });

  const primeira = (await chamarFerramenta(app, 'consultar_municipios', CONSULTA)).structuredContent;
  assert.equal(primeira.totais.fob_usd, 500);
  assert.equal(primeira.procedencia.dados_atualizados_em, '2026-11-06');

  avancar(2 * HORA);
  edicao = { updated: '2026-12-04', year: '2026', monthNumber: '11' };
  fob = '750';
  const segunda = (await chamarFerramenta(app, 'consultar_municipios', CONSULTA)).structuredContent;
  assert.equal(segunda.totais.fob_usd, 750);
  assert.equal(segunda.procedencia.dados_atualizados_em, '2026-12-04');
  assert.equal(segunda.procedencia.ultimo_mes_disponivel, '2026-11');
  assert.equal(segunda.procedencia.consultado_em, new Date(Date.parse(DATA_INICIAL) + 2 * HORA).toISOString());
  assert.equal(chamadasDados, 2);
});

test('cache + procedência: consultado_em preserva o instante real de obtenção em cache hit e cópia vencida', async (t) => {
  const respostas = clienteFalso();
  let indisponivel = false;
  let chamadasDados = 0;
  const { cliente, avancar } = ambienteCache(t, async (url, { body }) => {
    const caminho = new URL(url).pathname;
    if (body) chamadasDados += 1;
    if (indisponivel) return new Response(null, { status: 503 });
    return Response.json(await respostas.obter(caminho));
  });
  const app = criarApp({ cliente });

  const t0 = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  assert.equal(t0.procedencia.consultado_em, DATA_INICIAL);
  assert.equal(chamadasDados, 1);

  // Cache hit após 2 h com mesma edição: preserva o instante original de obtenção.
  avancar(2 * HORA);
  const t2 = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  assert.equal(t2.procedencia.consultado_em, DATA_INICIAL);
  assert.equal(chamadasDados, 1);

  // Após 6 h com fonte fora do ar: usa cópia vencida e mantém o instante original de obtenção.
  avancar(4 * HORA);
  indisponivel = true;
  const t6 = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  assert.equal(t6.procedencia.consultado_em, DATA_INICIAL);
  assert.equal(chamadasDados, 2);

  // Quando a fonte volta em t = 7 h, renova e atualiza consultado_em para o novo instante real.
  avancar(HORA);
  indisponivel = false;
  const t7 = (await chamarFerramenta(app, 'consultar_comercio', CONSULTA)).structuredContent;
  assert.equal(t7.procedencia.consultado_em, new Date(Date.parse(DATA_INICIAL) + 7 * HORA).toISOString());
  assert.equal(chamadasDados, 3);
});

test('cache: deduplicação e ordenação de filtros, detalhes e métricas acertam a mesma entrada', async (t) => {
  const respostas = clienteFalso();
  let chamadasGeneral = 0;
  let chamadasCities = 0;
  const { cliente, avancar } = ambienteCache(t, async (url) => {
    const caminho = new URL(url).pathname;
    if (caminho === '/general') chamadasGeneral += 1;
    if (caminho === '/cities') chamadasCities += 1;
    return Response.json(await respostas.obter(caminho));
  });
  const app = criarApp({ cliente });

  const c1 = (await chamarFerramenta(app, 'consultar_comercio', {
    ...CONSULTA,
    uf: ['MG', 'SP'],
    sh4: ['0901', '2601'],
    detalhar_por: ['pais', 'uf'],
    metricas: ['fob', 'kg'],
  })).structuredContent;
  avancar(10 * 60_000);
  const c2 = (await chamarFerramenta(app, 'consultar_comercio', {
    ...CONSULTA,
    uf: ['sp', 'MG', 'mg'],
    sh4: ['2601', '0901', '0901'],
    detalhar_por: ['uf', 'pais', 'pais'],
    metricas: ['kg', 'fob', 'fob'],
  })).structuredContent;
  assert.equal(chamadasGeneral, 1);
  assert.equal(c2.procedencia.consultado_em, c1.procedencia.consultado_em);
  assert.equal(c2.procedencia.traducoes.length, 2, 'UFs duplicadas não duplicam traduções');

  const m1 = (await chamarFerramenta(app, 'consultar_municipios', {
    ...CONSULTA,
    municipio_ibge: ['3550308', '3170701'],
    uf: ['MG', 'SP'],
    detalhar_por: ['uf', 'pais'],
    metricas: ['fob', 'kg'],
  })).structuredContent;
  avancar(10 * 60_000);
  const m2 = (await chamarFerramenta(app, 'consultar_municipios', {
    ...CONSULTA,
    municipio_ibge: ['3170701', '3550308', '3550308'],
    uf: ['sp', 'MG', 'mg'],
    detalhar_por: ['pais', 'uf', 'uf'],
    metricas: ['kg', 'fob'],
  })).structuredContent;
  assert.equal(chamadasCities, 1);
  assert.equal(m2.procedencia.consultado_em, m1.procedencia.consultado_em);
  assert.equal(m2.procedencia.traducoes.length, 3, '1 município traduzido (SP) + 2 UFs sem duplicatas');

  const m3 = (await chamarFerramenta(app, 'consultar_municipios', {
    ...CONSULTA,
    metricas: ['fob'],
  })).structuredContent;
  avancar(10 * 60_000);
  const m4 = (await chamarFerramenta(app, 'consultar_municipios', {
    ...CONSULTA,
    metricas: ['fob', 'fob'],
  })).structuredContent;
  assert.equal(chamadasCities, 2);
  assert.equal(m4.procedencia.consultado_em, m3.procedencia.consultado_em);
});

test('C-01: resumir ordena pela métrica pedida quando fob não é solicitado e ajusta o aviso', async () => {
  const cliente = {
    async obter(caminho, { corpo = null } = {}) {
      if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
      if (corpo?.metrics?.includes('metricCIF')) {
        return { success: true, data: { list: [
          { year: '2025', country: 'França', metricCIF: '50' },
          { year: '2025', country: 'Japão', metricCIF: '400' },
          { year: '2025', country: 'Itália', metricCIF: '150' },
        ] } };
      }
      return { success: true, data: { list: [
        { year: '2025', country: 'Estados Unidos', metricKG: '10' },
        { year: '2025', country: 'China', metricKG: '500' },
        { year: '2025', country: 'Alemanha', metricKG: '200' },
      ] } };
    },
  };
  const app = criarApp({ cliente });
  const rKg = (await chamarFerramenta(app, 'consultar_comercio', {
    ...CONSULTA, detalhar_por: ['pais'], metricas: ['kg'], limite: 1,
  })).structuredContent;
  assert.deepEqual(rKg.linhas.map((l) => l.pais), ['China']);
  assert.deepEqual(rKg.outros, { categorias: 2, linhas: 2, kg: 210 });
  assert.equal(rKg.totais.kg, 710);
  assert.match(rKg.aviso, /em kg/);
  assert.doesNotMatch(rKg.aviso, /US\$ FOB/);

  const rCif = (await chamarFerramenta(app, 'consultar_comercio', {
    ...CONSULTA, fluxo: 'importacao', detalhar_por: ['pais'], metricas: ['cif'], limite: 1,
  })).structuredContent;
  assert.deepEqual(rCif.linhas.map((l) => l.pais), ['Japão']);
  assert.deepEqual(rCif.outros, { categorias: 2, linhas: 2, cif_usd: 200 });
  assert.match(rCif.aviso, /em US\$ CIF/);
  assert.doesNotMatch(rCif.aviso, /US\$ FOB/);
});

test('C-02: truncamento acima de 500 linhas contabiliza linhas cortadas em outros sem perda silenciosa', async () => {
  const lista = [];
  // 10 maiores categorias com 60 linhas cada = 600 linhas; + 2 categorias menores com 5 linhas cada = 10 linhas (total 610).
  for (let p = 1; p <= 10; p++) {
    for (let i = 0; i < 60; i++) {
      const ano = String(2020 + Math.floor(i / 12));
      const mes = String((i % 12) + 1);
      lista.push({ year: ano, monthNumber: mes, country: `Pais${p}`, metricFOB: String(100 - p), metricKG: '10' });
    }
  }
  for (let p = 11; p <= 12; p++) {
    for (let i = 0; i < 5; i++) {
      lista.push({ year: '2025', monthNumber: String(i + 1), country: `Pais${p}`, metricFOB: '1', metricKG: '1' });
    }
  }
  const cliente = {
    async obter(caminho) {
      if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
      return { success: true, data: { list: lista } };
    },
  };
  const app = criarApp({ cliente });

  const resumo = (await chamarFerramenta(app, 'consultar_comercio', {
    ...CONSULTA, detalhar_por: ['pais'], por_mes: true, limite: 10,
  })).structuredContent;
  assert.equal(resumo.truncado, true);
  assert.equal(resumo.linhas.length, 500);
  assert.equal(resumo.total_linhas, 610);
  assert.equal(resumo.outros.linhas, 110);
  const somaExibidasResumo = resumo.linhas.reduce((s, l) => s + l.fob_usd, 0);
  assert.equal(somaExibidasResumo + resumo.outros.fob_usd, resumo.totais.fob_usd);
  const kgExibidosResumo = resumo.linhas.reduce((s, l) => s + l.kg, 0);
  assert.equal(kgExibidosResumo + resumo.outros.kg, resumo.totais.kg);
  assert.match(resumo.aviso, /500 linhas/);

  const completoRes = (await chamarFerramenta(app, 'consultar_comercio', {
    ...CONSULTA, detalhar_por: ['pais'], por_mes: true, detalhe: 'completo',
  })).structuredContent;
  assert.equal(completoRes.truncado, true);
  assert.equal(completoRes.linhas.length, 500);
  assert.equal(completoRes.outros.linhas, 110);
  const somaExibidasComp = completoRes.linhas.reduce((s, l) => s + l.fob_usd, 0);
  assert.equal(somaExibidasComp + completoRes.outros.fob_usd, completoRes.totais.fob_usd);
  assert.match(completoRes.aviso, /500 linhas/);
});

test('C-03: validação de integer rejeita limite inválido e aceita limites entre 1 e 500', async () => {
  const cliente = clienteFalso();
  const app = criarApp({ cliente });
  const invalidos = [
    [-1, /no mínimo 1/],
    [0, /no mínimo 1/],
    [501, /no máximo 500/],
    [1.5, /número inteiro/],
    ['10', /número inteiro/],
    ['abc', /número inteiro/],
    [null, /número inteiro/],
  ];
  for (const [limite, esperado] of invalidos) {
    const r = await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, limite });
    assert.equal(r.isError, true, `limite=${JSON.stringify(limite)}`);
    assert.match(r.content[0].text, esperado);
    const rest = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/municipios', {
      method: 'POST', body: JSON.stringify({ ...CONSULTA, limite }),
    }));
    assert.equal(rest.status, 400, `REST limite=${JSON.stringify(limite)}`);
  }
  assert.equal(cliente.chamadas.length, 0);

  for (const limite of [1, 500]) {
    const ok = await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, limite });
    assert.notEqual(ok.isError, true, `limite válido=${limite}`);
  }
});

test('C-04: REST trata SyntaxError de resposta 2xx não-JSON do MDIC como 502 JSON com CORS sem mascarar com cópia', async (t) => {
  const respostas = clienteFalso();
  let devolverHtml = false;
  const { cliente, avancar } = ambienteCache(t, async (url) => {
    const caminho = new URL(url).pathname;
    if (devolverHtml && caminho === '/general') {
      return new Response('<html>Manutenção</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return Response.json(await respostas.obter(caminho));
  });
  const app = criarApp({ cliente });

  const ok = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/comercio', {
    method: 'POST', body: JSON.stringify(CONSULTA),
  }));
  assert.equal(ok.status, 200);

  // Mesmo com cópia vencida no cache, 2xx não-JSON não cai na cópia (INV-07) e na REST vira 502 JSON + CORS.
  avancar(6 * HORA);
  devolverHtml = true;
  const falha = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/comercio', {
    method: 'POST', body: JSON.stringify(CONSULTA),
  }));
  assert.equal(falha.status, 502);
  assert.match(falha.headers.get('Content-Type') ?? '', /application\/json/);
  assert.equal(falha.headers.get('Access-Control-Allow-Origin'), '*');
  const corpo = await falha.json();
  assert.equal(typeof corpo.erro, 'string');
  assert.ok(corpo.erro.length > 0);
});

test('validação: number e integer validam faixas, finitude e bloqueiam chaves de protótipo', () => {
  const esquemaNumero = { type: 'number', minimum: 1, maximum: 500 };
  assert.equal(validar(esquemaNumero, 1, 'limite'), 1);
  assert.equal(validar(esquemaNumero, 250.5, 'limite'), 250.5);
  assert.equal(validar(esquemaNumero, 500, 'limite'), 500);
  for (const invalido of [0.99, 500.01, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '10', true, null]) {
    assert.throws(() => validar(esquemaNumero, invalido, 'limite'), ErroEntrada);
  }

  const esquemaInteiro = { type: 'integer', minimum: 1, maximum: 500 };
  assert.equal(validar(esquemaInteiro, 1, 'limite'), 1);
  assert.equal(validar(esquemaInteiro, 500, 'limite'), 500);
  for (const invalido of [Number.NaN, Number.POSITIVE_INFINITY, 0, 501, 2.5]) {
    assert.throws(() => validar(esquemaInteiro, invalido, 'limite'), ErroEntrada);
  }

  const esquemaObj = { type: 'object', properties: { fluxo: { type: 'string' } }, additionalProperties: false };
  assert.throws(() => validar(esquemaObj, { fluxo: 'exportacao', toString: 'x' }), /Campo desconhecido: "toString"/);
  assert.throws(() => ufParaComex('toString'), /UF desconhecida/);
});

test('cliente Comex Stat: envia User-Agent 0.2.0 e ignora cache com data corrompida', async (t) => {
  const headersRecebidos = [];
  let falhar = false;
  const fonte = t.mock.fn(async (_url, init) => {
    headersRecebidos.push(init?.headers);
    if (falhar) return new Response(null, { status: 503 });
    return Response.json({ success: true, data: { ok: true } });
  });
  const { cliente, entradas } = ambienteCache(t, fonte);
  assert.deepEqual(await cliente.obter(CAMINHO_COMERCIO), { success: true, data: { ok: true } });
  assert.equal(headersRecebidos[0]['User-Agent'], 'transformai-mcp-comexstat/0.2.0 (+https://transformai.app.br/)');

  const [chave] = entradas.keys();
  entradas.set(chave, Response.json({ data: 'corrompida' }, { headers: { 'X-Comexstat-Armazenada-Em': 'data-invalida' } }));
  falhar = true;
  await assert.rejects(cliente.obter(CAMINHO_COMERCIO), ErroFonte);
});

// Fonte falsa para os avisos: edição até 2026-10 e as linhas pedidas em cada teste.
function appComLinhas(lista) {
  return criarApp({ cliente: { async obter(caminho) {
    if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
    return { success: true, data: { list: lista } };
  } } });
}

const UNIDADES_MISTAS = /unidades estatísticas diferentes/;
const PERIODO_FUTURO = /é futuro/;
const PERIODO_PARCIAL = /vai além do último mês disponível/;
const SEM_LINHAS = /não retornou nenhuma linha/;
const LINHA_FOB = { year: '2026', metricFOB: '10', metricKG: '1' };

test('aviso de unidades: quantidade somada sem NCM único avisa em totais e outros', async () => {
  const cafe = { year: '2025', coNcm: '09011110', ncm: 'Café em grão', metricFOB: '300', metricStatistic: '40' };
  const carro = { year: '2025', coNcm: '87032310', ncm: 'Automóvel', metricFOB: '200', metricStatistic: '5' };
  const metricas = ['fob', 'quantidade'];
  const consultar = async (lista, args) => (await chamarFerramenta(appComLinhas(lista), 'consultar_comercio', { ...CONSULTA, metricas, ...args })).structuredContent;

  const varios = await consultar([cafe, carro], { ncm: ['09011110', '87032310'], detalhar_por: ['ncm'] });
  assert.match(varios.aviso, UNIDADES_MISTAS);
  assert.match(varios.aviso, /"totais"/);
  assert.doesNotMatch(varios.aviso, /"outros"/, 'sem "outros" na resposta, o aviso não o cita');
  assert.equal(varios.totais.quantidade, 45, 'o aviso não muda a soma');

  const resumo = await consultar([cafe, carro], { detalhar_por: ['ncm'], limite: 1 });
  assert.match(resumo.aviso, UNIDADES_MISTAS);
  assert.match(resumo.aviso, /"totais" e "outros"/);
  assert.match(resumo.aviso, /Resumo: as 1 maiores categorias/, 'o aviso de resumo continua presente');

  const semNcm = await consultar([{ year: '2025', country: 'China', metricFOB: '1', metricStatistic: '9' }], { sh4: ['0901'], detalhar_por: ['pais'] });
  assert.match(semNcm.aviso, UNIDADES_MISTAS, 'linha sem NCM não garante unidade única');
});

test('aviso de unidades: não aparece com NCM único nem sem a métrica quantidade', async () => {
  const linha = { year: '2025', country: 'China', metricFOB: '1', metricStatistic: '9' };
  const consultar = async (lista, args) => (await chamarFerramenta(appComLinhas(lista), 'consultar_comercio', { ...CONSULTA, ...args })).structuredContent;
  assert.equal((await consultar([linha], { ncm: ['09011110', '09011110'], metricas: ['quantidade'], detalhar_por: ['pais'] })).aviso, undefined);
  const umNcm = [{ year: '2024', coNcm: '09011110', metricStatistic: '9' }, { year: '2025', coNcm: '09011110', metricStatistic: '8' }];
  assert.equal((await consultar(umNcm, { sh4: ['0901'], metricas: ['quantidade'], detalhar_por: ['ncm'] })).aviso, undefined);
  assert.equal((await consultar([LINHA_FOB], { sh4: ['0901'] })).aviso, undefined);
});

for (const ferramenta of ['consultar_comercio', 'consultar_municipios']) {
  test(`aviso de período em ${ferramenta}: futuro, parcial e dentro do disponível`, async () => {
    const consultar = async (lista, de, ate) => (await chamarFerramenta(appComLinhas(lista), ferramenta, { fluxo: 'exportacao', de, ate })).structuredContent;

    const futuro = await consultar([], '2026-11', '2027-03');
    assert.match(futuro.aviso, PERIODO_FUTURO);
    assert.match(futuro.aviso, /2026-10/);
    assert.doesNotMatch(futuro.aviso, SEM_LINHAS, 'o período futuro já explica o vazio');

    const parcial = await consultar([LINHA_FOB], '2026-01', '2026-12');
    assert.match(parcial.aviso, PERIODO_PARCIAL);
    assert.match(parcial.aviso, /2026-10/);
    assert.match(parcial.aviso, /2026 está incompleto/);
    assert.doesNotMatch(parcial.aviso, SEM_LINHAS);
    assert.equal(parcial.totais.fob_usd, 10);

    assert.equal((await consultar([LINHA_FOB], '2026-01', '2026-10')).aviso, undefined, 'até o último mês, sem aviso');
  });

  test(`aviso de resultado vazio em ${ferramenta}: explica as causas possíveis`, async () => {
    const consultar = async (de, ate) => (await chamarFerramenta(appComLinhas([]), ferramenta, { fluxo: 'exportacao', de, ate, sh4: ['9999'] })).structuredContent;
    const vazio = await consultar('2025-01', '2025-12');
    assert.equal(vazio.total_linhas, 0);
    assert.match(vazio.aviso, SEM_LINHAS);
    assert.match(vazio.aviso, /movimentação/);
    assert.match(vazio.aviso, /código/);
    assert.match(vazio.aviso, /período/);
    assert.doesNotMatch(vazio.aviso, PERIODO_PARCIAL);

    const vazioParcial = await consultar('2026-01', '2026-12');
    assert.match(vazioParcial.aviso, PERIODO_PARCIAL);
    assert.match(vazioParcial.aviso, SEM_LINHAS);
  });
}

test('aviso de período: com a edição de dezembro, o ano não é dado como incompleto', async () => {
  const app = criarApp({ cliente: { async obter(caminho) {
    if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2027-01-06', year: '2026', monthNumber: '12' } };
    return { success: true, data: { list: [LINHA_FOB] } };
  } } });
  const { aviso } = (await chamarFerramenta(app, 'consultar_comercio', { fluxo: 'exportacao', de: '2026-01', ate: '2027-03' })).structuredContent;
  assert.match(aviso, PERIODO_PARCIAL);
  assert.doesNotMatch(aviso, /incompleto/);
});

// Imita as tabelas do MDIC: no máximo perPage itens na lista e o total de resultados em count.
function appProdutos({ ncm, sh, comTotal = true }) {
  const chamadas = [];
  const app = criarApp({ cliente: { async obter(caminho) {
    chamadas.push(caminho);
    const url = new URL(caminho, 'https://exemplo.test');
    const total = url.pathname === '/tables/ncm' ? ncm : sh;
    const list = Array.from({ length: Math.min(total, Number(url.searchParams.get('perPage'))) }, (_, i) => {
      const n = String(i).padStart(2, '0');
      return url.pathname === '/tables/ncm'
        ? { coNcm: `090111${n}`, noNCM: `Café ${n}`, unit: 'QUILOGRAMA LIQUIDO' }
        : { subHeadingCode: `0901${n}`, subHeading: `Café ${n}`, headingCode: '0901', heading: 'Café', chapterCode: '09', chapter: 'Café, chá, mate e especiarias' };
    });
    return { success: true, data: { list, ...(comTotal ? { count: total } : {}) } };
  } } });
  return { chamadas, buscar: async (args) => (await chamarFerramenta(app, 'buscar_produto', { texto: 'café', ...args })).structuredContent };
}

test('buscar_produto: resumo mostra até 10 por nível, normaliza os campos e sugere o completo', async () => {
  const { chamadas, buscar } = appProdutos({ ncm: 12, sh: 3 });
  const r = await buscar();
  assert.equal(r.ncm.length, 10);
  assert.deepEqual(r.ncm[0], { ncm: '09011100', descricao: 'Café 00', unidade: 'QUILOGRAMA LIQUIDO' });
  assert.equal(r.sh6.length, 3);
  assert.deepEqual(r.sh6[0], { sh6: '090100', descricao: 'Café 00' });
  assert.deepEqual(r.sh4, [{ sh4: '0901', descricao: 'Café' }], 'SH4 repetido aparece uma vez');
  assert.deepEqual(r.sh2, [{ sh2: '09', descricao: 'Café, chá, mate e especiarias' }]);
  assert.match(r.aviso, /até 10 códigos.*peça detalhe "completo"/);
  assert.ok(chamadas.every((c) => c.includes(`search=${encodeURIComponent('café')}`)));
  assert.equal((await appProdutos({ ncm: 10, sh: 10 }).buscar()).aviso, undefined, 'exatamente 10 não é corte');
});

test('buscar_produto: completo sem corte traz tudo e não avisa', async () => {
  const r = await appProdutos({ ncm: 30, sh: 12 }).buscar({ detalhe: 'completo' });
  assert.equal(r.ncm.length, 30);
  assert.equal(r.sh6.length, 12);
  assert.equal(r.aviso, undefined, 'exatamente 30 não é corte');
});

test('buscar_produto: completo avisa o corte em 30 sem sugerir o próprio completo', async () => {
  for (const totais of [{ ncm: 31, sh: 3 }, { ncm: 3, sh: 2612 }, { ncm: 45, sh: 45, comTotal: false }]) {
    const r = await appProdutos(totais).buscar({ detalhe: 'completo' });
    assert.ok(r.ncm.length <= 30 && r.sh6.length <= 30);
    assert.match(r.aviso ?? '', /até 30 códigos/, JSON.stringify(totais));
    assert.match(r.aviso, /[Rr]efine o texto/);
    assert.doesNotMatch(r.aviso, /completo/);
  }
});

test('buscar_pais: devolve os países da fonte e filtra blocos sem depender de acento ou caixa', async () => {
  const chamadas = [];
  const app = criarApp({ cliente: { async obter(caminho) {
    chamadas.push(caminho);
    if (caminho.startsWith('/tables/countries')) return { success: true, data: { list: [{ id: '399', text: 'Japão' }], count: 1 } };
    return { success: true, data: { list: [{ id: '105', text: 'América Central e Caribe' }, { id: '107', text: 'América do Norte' }, { id: '111', text: 'Mercosul' }] } };
  } } });
  const buscar = async (texto) => (await chamarFerramenta(app, 'buscar_pais', { texto })).structuredContent;
  const america = [{ bloco: '105', nome: 'América Central e Caribe' }, { bloco: '107', nome: 'América do Norte' }];
  for (const texto of ['america', 'América', 'AMÉRICA']) assert.deepEqual((await buscar(texto)).blocos, america, texto);
  const r = await buscar('Japão');
  assert.deepEqual(r.paises, [{ pais: '399', nome: 'Japão' }]);
  assert.deepEqual(r.blocos, []);
  assert.ok(chamadas.includes(`/tables/countries?language=pt&search=${encodeURIComponent('Japão')}`), 'o texto vai codificado para a fonte');
});

test('cache: a chave ignora ordem e repetição em todos os filtros, mas separa consultas diferentes', async (t) => {
  const respostas = clienteFalso();
  let consultas = 0;
  const { cliente } = ambienteCache(t, async (url) => {
    const caminho = new URL(url).pathname;
    if (caminho === '/general') consultas += 1;
    return Response.json(await respostas.obter(caminho));
  });
  const app = criarApp({ cliente });
  const listas = {
    ncm: ['09011110', '09012100'], sh6: ['090111', '090121'], sh4: ['0901', '2601'], sh2: ['09', '26'],
    pais: ['160', '249'], bloco: ['105', '111'], uf: ['MG', 'SP'], via: ['01', '04'],
    detalhar_por: ['pais', 'uf'], metricas: ['fob', 'kg'],
  };
  await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, ...listas });
  assert.equal(consultas, 1);
  for (const [campo, [a, b]] of Object.entries(listas)) {
    await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, ...listas, [campo]: [b, a, b] });
    assert.equal(consultas, 1, `${campo}: ordem e repetição reaproveitam a cópia`);
  }
  let esperadas = 1;
  for (const [campo, [a]] of Object.entries(listas)) {
    await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, ...listas, [campo]: [a] });
    assert.equal(consultas, ++esperadas, `${campo}: valores diferentes não compartilham a cópia`);
  }
});

// ------------------------------------------------------------------------------------------------
// Contrato de saída (card #1972, PR 2): série compacta, paginação, texto do MCP e outputSchema.
// ------------------------------------------------------------------------------------------------

const VERSOES_COM_SAIDA_ESTRUTURADA = ['2025-11-25', '2025-06-18'];
const tamanho = (valor) => Buffer.byteLength(typeof valor === 'string' ? valor : JSON.stringify(valor));
const vezes = (texto, trecho) => texto.split(trecho).length - 1;
// Desfaz a série compacta: cada ponto volta a ser uma linha com os dados da categoria.
const achatar = (saida) => saida.series.flatMap((s) => s.pontos.map((p) => ({ ...s.categoria, ...p })));

// Chamada MCP que declara a versão do protocolo no cabeçalho, como fazem os clientes a partir de 2025-06-18.
async function chamarNaVersao(app, nome, args, versao) {
  const r = await app.fetch(new Request('https://transformai.app.br/mcp/comexstat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(versao ? { 'MCP-Protocol-Version': versao } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nome, arguments: args } }),
  }));
  const corpo = await r.text();
  return { bytes: Buffer.byteLength(corpo), ...JSON.parse(corpo).result };
}

// Linhas mensais como as da fonte: produtos (NCM com descrição longa) em meses seguidos a partir de 2022-01.
// O tamanho da descrição foi calibrado para a resposta de 12 meses ficar perto dos 61 KB medidos na auditoria.
const DESCRICAO_NCM = (c) => `Café não torrado, não descafeinado, em grão, classificado por tipo, peneira e bebida, da safra corrente, embalado em sacas de 60 kg (lote ${c})`;
function linhasMensais(meses, categorias = 10) {
  const lista = [];
  for (let c = 0; c < categorias; c++) {
    for (let i = 0; i < meses; i++) {
      lista.push({
        year: String(2022 + Math.floor(i / 12)), monthNumber: String((i % 12) + 1).padStart(2, '0'),
        coNcm: String(9011100 + c).padStart(8, '0'), ncm: DESCRICAO_NCM(c),
        metricFOB: String((categorias - c) * 1_000_000 + i * 1_001), metricKG: String((categorias - c) * 50_000 + i * 101),
      });
    }
  }
  return lista;
}
const ARGS_MENSAIS = { fluxo: 'exportacao', de: '2022-01', ate: '2022-12', por_mes: true, detalhar_por: ['ncm'] };
const MESES_DO_ANO = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];

// 10 países com 60 meses cada (600 linhas) e 2 países menores, empatados em valor, com 5 meses cada: 610 linhas.
function linhasParaPaginar() {
  const lista = [];
  for (let p = 1; p <= 10; p++) {
    for (let i = 0; i < 60; i++) {
      lista.push({ year: String(2020 + Math.floor(i / 12)), monthNumber: String((i % 12) + 1), country: `Pais${p}`, metricFOB: String((100 - p) * 1000 + i), metricKG: String(10 + i) });
    }
  }
  for (let p = 11; p <= 12; p++) {
    for (let i = 0; i < 5; i++) lista.push({ year: '2025', monthNumber: String(i + 1), country: `Pais${p}`, metricFOB: '1', metricKG: '1' });
  }
  return lista;
}
const ARGS_PAGINAS = { fluxo: 'exportacao', de: '2020-01', ate: '2025-12', detalhar_por: ['pais'], por_mes: true };

// Fonte falsa com as tabelas de produto, país e bloco.
function appTabelas() {
  return criarApp({ cliente: { async obter(caminho) {
    if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
    if (caminho.startsWith('/tables/ncm')) return { success: true, data: { count: 2, list: [
      { coNcm: '09011110', noNCM: 'Café não torrado, não descafeinado, em grão', unit: 'QUILOGRAMA LIQUIDO' },
      { coNcm: '09011190', noNCM: 'Outros cafés não torrados, não descafeinados', unit: 'QUILOGRAMA LIQUIDO' },
    ] } };
    if (caminho.startsWith('/tables/hs')) return { success: true, data: { count: 1, list: [
      { subHeadingCode: '090111', subHeading: 'Café não torrado, não descafeinado', headingCode: '0901', heading: 'Café, mesmo torrado ou descafeinado', chapterCode: '09', chapter: 'Café, chá, mate e especiarias' },
    ] } };
    if (caminho.startsWith('/tables/countries')) return { success: true, data: { list: [{ id: '160', text: 'China' }, { id: '161', text: 'China, Hong Kong' }] } };
    if (caminho.startsWith('/tables/economic-blocks')) return { success: true, data: { list: [{ id: '111', text: 'Mercosul' }, { id: '105', text: 'América Central e Caribe' }] } };
    throw new Error(`caminho inesperado: ${caminho}`);
  } } });
}

test('série compacta em consultar_comercio: categoria uma vez só, pontos em ordem e os mesmos números do formato linhas', async () => {
  // A fonte devolve fora de ordem; a série sai em ordem cronológica.
  const app = appComLinhas(linhasMensais(12, 3).reverse());
  const consultar = async (args) => (await chamarFerramenta(app, 'consultar_comercio', { ...ARGS_MENSAIS, ...args })).structuredContent;
  const emLinhas = await consultar({});
  const emSeries = await consultar({ formato: 'series' });

  assert.equal(emSeries.linhas, undefined, 'no formato series não vai a lista achatada');
  assert.deepEqual(emSeries.series.map((s) => s.categoria.ncm), ['09011100', '09011101', '09011102'], 'da maior para a menor em US$ FOB');
  for (const serie of emSeries.series) {
    assert.deepEqual(Object.keys(serie.categoria).sort(), ['ncm', 'ncm_descricao']);
    assert.deepEqual(serie.pontos.map((p) => p.mes), MESES_DO_ANO);
    for (const ponto of serie.pontos) assert.deepEqual(Object.keys(ponto).sort(), ['ano', 'fob_usd', 'kg', 'mes']);
    assert.equal(serie.totais.fob_usd, serie.pontos.reduce((s, p) => s + p.fob_usd, 0));
    assert.equal(serie.totais.kg, serie.pontos.reduce((s, p) => s + p.kg, 0));
    assert.equal(serie.parcial, undefined);
  }
  assert.equal(vezes(JSON.stringify(emLinhas), DESCRICAO_NCM(0)), 12, 'no formato linhas a descrição se repete a cada mês');
  assert.equal(vezes(JSON.stringify(emSeries), DESCRICAO_NCM(0)), 1, 'no formato series ela aparece uma vez');

  assert.deepEqual(achatar(emSeries), emLinhas.linhas, 'achatando as séries, voltam exatamente as mesmas linhas');
  for (const campo of ['total_linhas', 'categorias', 'totais', 'truncado', 'outros', 'aviso', 'paginacao']) {
    assert.deepEqual(emSeries[campo], emLinhas[campo], `${campo} não depende do formato`);
  }
  const explicito = await consultar({ formato: 'linhas' });
  assert.deepEqual(explicito.linhas, emLinhas.linhas, 'linhas é o formato padrão');
  assert.equal(explicito.series, undefined);
});

test('série compacta em consultar_municipios e na REST: os dados do município ficam na categoria', async () => {
  const app = criarApp({ cliente: clienteFalso() });
  const s = (await chamarFerramenta(app, 'consultar_municipios', { ...CONSULTA, detalhar_por: ['municipio'], formato: 'series' })).structuredContent;
  assert.deepEqual(s.series, [
    { categoria: { municipio: 'Varginha - MG', municipio_ibge: '3170701' }, totais: { fob_usd: 9, kg: 2 }, pontos: [{ ano: '2025', fob_usd: 9, kg: 2 }] },
    { categoria: { municipio: 'São Paulo - SP', municipio_ibge: '3550308' }, totais: { fob_usd: 5, kg: 1 }, pontos: [{ ano: '2025', fob_usd: 5, kg: 1 }] },
  ]);
  assert.equal(s.linhas, undefined);
  assert.deepEqual(s.totais, { fob_usd: 14, kg: 3 });

  const rest = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/comercio', {
    method: 'POST', body: JSON.stringify({ ...CONSULTA, detalhar_por: ['pais'], formato: 'series' }),
  }));
  assert.equal(rest.status, 200);
  assert.deepEqual((await rest.json()).series.map((x) => [x.categoria.pais, x.totais.fob_usd, x.pontos.length]), [['Alemanha', 300, 1], ['Estados Unidos', 150, 1]]);

  const invalido = await chamarFerramenta(app, 'consultar_comercio', { ...CONSULTA, formato: 'tabela' });
  assert.equal(invalido.isError, true);
  assert.match(invalido.content[0].text, /deve ser um de: linhas, series/);
});

for (const [meses, ate] of [[12, '2022-12'], [48, '2025-12']]) {
  test(`série compacta: redução de bytes em ${meses} meses`, async (t) => {
    const app = appComLinhas(linhasMensais(meses));
    const args = { ...ARGS_MENSAIS, ate };
    // Antes: sem versão declarada e no formato linhas, o JSON vai inteiro em content e de novo em structuredContent.
    const antes = await chamarNaVersao(app, 'consultar_comercio', args);
    // Depois: versão declarada (texto curto em content) e formato series.
    const depois = await chamarNaVersao(app, 'consultar_comercio', { ...args, formato: 'series' }, '2025-11-25');
    // Depois, sem mudar nada na chamada além da versão declarada: formato padrão (linhas).
    const padrao = await chamarNaVersao(app, 'consultar_comercio', args, '2025-11-25');
    assert.equal(antes.structuredContent.linhas.length, meses * 10);
    assert.deepEqual(achatar(depois.structuredContent), antes.structuredContent.linhas, 'os mesmos números');
    const medidas = {
      resposta_mcp_antes: antes.bytes,
      resposta_mcp_series: depois.bytes,
      resposta_mcp_formato_padrao: padrao.bytes,
      dados_formato_linhas: tamanho(antes.structuredContent),
      dados_formato_series: tamanho(depois.structuredContent),
      texto_content_antes: tamanho(antes.content[0].text),
      texto_content_depois: tamanho(padrao.content[0].text),
    };
    t.diagnostic(`bytes em ${meses} meses: ${JSON.stringify(medidas)}`);
    assert.ok(medidas.dados_formato_series <= 0.4 * medidas.dados_formato_linhas, `series deve ter no máximo 40% do formato linhas: ${JSON.stringify(medidas)}`);
    assert.ok(medidas.resposta_mcp_series <= 0.35 * medidas.resposta_mcp_antes, `a resposta MCP deve cair para no máximo 35%: ${JSON.stringify(medidas)}`);
    assert.ok(medidas.texto_content_depois <= 0.35 * medidas.texto_content_antes, `o texto de content deve cair para no máximo 35%: ${JSON.stringify(medidas)}`);
    assert.ok(medidas.resposta_mcp_formato_padrao <= 0.7 * medidas.resposta_mcp_antes, `mesmo no formato padrão a resposta MCP deve cair para no máximo 70%: ${JSON.stringify(medidas)}`);
  });
}

test('paginação: acima de 500 linhas, cada página fecha com os totais e a fonte é consultada uma vez só', async (t) => {
  const lista = linhasParaPaginar();
  let consultasFonte = 0;
  const { cliente } = ambienteCache(t, async (url) => {
    if (new URL(url).pathname.endsWith('/dates/updated')) return Response.json({ success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } });
    consultasFonte += 1;
    return Response.json({ success: true, data: { list: lista } });
  });
  const app = criarApp({ cliente });
  const pagina = async (args) => (await chamarFerramenta(app, 'consultar_comercio', { ...ARGS_PAGINAS, ...args })).structuredContent;
  const soma = (linhas, campo) => linhas.reduce((s, l) => s + l[campo], 0);

  // Resumo com as 10 maiores categorias: 600 linhas em 2 páginas. As 2 menores (10 linhas) ficam fora do resumo.
  const p1 = await pagina({});
  const p2 = await pagina({ pagina: 2 });
  assert.deepEqual((await pagina({ pagina: 1 })).linhas, p1.linhas, 'sem "pagina" vem a página 1');
  assert.deepEqual(p1.paginacao, { pagina: 1, paginas: 2, linhas_por_pagina: 500, linhas_nesta_pagina: 500, linhas_paginadas: 600, proxima_pagina: 2 });
  assert.deepEqual(p2.paginacao, { pagina: 2, paginas: 2, linhas_por_pagina: 500, linhas_nesta_pagina: 100, linhas_paginadas: 600 });
  assert.equal(p1.linhas.length, 500);
  assert.equal(p2.linhas.length, 100);
  for (const p of [p1, p2]) {
    assert.equal(p.truncado, true);
    assert.equal(p.total_linhas, 610);
    assert.equal(p.categorias, 12);
    assert.deepEqual(p.totais, { fob_usd: soma(lista.map((l) => ({ v: Number(l.metricFOB) })), 'v'), kg: soma(lista.map((l) => ({ v: Number(l.metricKG) })), 'v') }, 'os totais são do conjunto inteiro em todas as páginas');
    for (const campo of ['fob_usd', 'kg']) assert.equal(soma(p.linhas, campo) + p.outros[campo], p.totais[campo], `página ${p.paginacao.pagina}: linhas + outros = totais em ${campo}`);
    assert.equal(p.linhas.length + p.outros.linhas, 610);
  }
  assert.deepEqual([p1.outros.linhas, p1.outros.categorias], [110, 4], 'fora da página 1: o fim do Pais9, o Pais10 e as 2 categorias fora do resumo');
  assert.deepEqual([p2.outros.linhas, p2.outros.categorias], [510, 11]);
  assert.equal(new Set([...p1.linhas, ...p2.linhas].map((l) => `${l.pais}|${l.ano}|${l.mes}`)).size, 600, 'as páginas não se repetem nem deixam buraco');
  const foraDoResumo = lista.filter((l) => l.country === 'Pais11' || l.country === 'Pais12');
  assert.equal(soma(p1.linhas, 'fob_usd') + soma(p2.linhas, 'fob_usd') + foraDoResumo.length, p1.totais.fob_usd, 'somando as páginas, só falta o que ficou fora do resumo');
  assert.match(p1.aviso, /500 linhas/);
  assert.match(p1.aviso, /página 1 de 2/);
  assert.match(p1.aviso, /pagina 2/);
  assert.match(p2.aviso, /página 2 de 2/);
  assert.doesNotMatch(p2.aviso, /pagina 3/);

  // Série compacta: as mesmas páginas. A categoria cortada pela página vem marcada como parcial, com o total inteiro.
  const s1 = await pagina({ formato: 'series' });
  const s2 = await pagina({ formato: 'series', pagina: 2 });
  assert.deepEqual(achatar(s1), p1.linhas);
  assert.deepEqual(achatar(s2), p2.linhas);
  for (const [s, p] of [[s1, p1], [s2, p2]]) {
    for (const campo of ['paginacao', 'outros', 'totais', 'truncado', 'aviso']) assert.deepEqual(s[campo], p[campo], campo);
  }
  const forma = (s) => s.series.map((x) => [x.categoria.pais, x.pontos.length, x.parcial]);
  assert.deepEqual(forma(s1), [...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`Pais${n}`, 60, undefined]), ['Pais9', 20, true]]);
  assert.deepEqual(forma(s2), [['Pais9', 40, true], ['Pais10', 60, undefined]]);
  const totalPais9 = lista.filter((l) => l.country === 'Pais9').reduce((s, l) => s + Number(l.metricFOB), 0);
  assert.equal(s1.series.at(-1).totais.fob_usd, totalPais9);
  assert.equal(s2.series[0].totais.fob_usd, totalPais9);

  // Página que não existe é erro de entrada, no MCP e na REST.
  const alem = await chamarFerramenta(app, 'consultar_comercio', { ...ARGS_PAGINAS, pagina: 3 });
  assert.equal(alem.isError, true);
  assert.match(alem.content[0].text, /página 3 não existe.*2 páginas/);
  const alemRest = await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/comercio', { method: 'POST', body: JSON.stringify({ ...ARGS_PAGINAS, pagina: 3 }) }));
  assert.equal(alemRest.status, 400);
  const zero = await chamarFerramenta(app, 'consultar_comercio', { ...ARGS_PAGINAS, pagina: 0 });
  assert.equal(zero.isError, true);
  assert.match(zero.content[0].text, /no mínimo 1/);

  // Resultado que cabe em uma página não traz "paginacao" e não tem página 2.
  const curto = await pagina({ limite: 8 });
  assert.equal(curto.linhas.length, 480);
  assert.equal(curto.truncado, false);
  assert.equal(curto.paginacao, undefined);
  const semSegunda = await chamarFerramenta(app, 'consultar_comercio', { ...ARGS_PAGINAS, limite: 8, pagina: 2 });
  assert.equal(semSegunda.isError, true);
  assert.match(semSegunda.content[0].text, /página 2 não existe.*1 página\b/);

  assert.equal(consultasFonte, 1, 'página e formato não entram na chave de cache: todas as respostas saem da mesma cópia');
});

test('paginação determinística: a ordem em que a fonte devolve as linhas não muda as páginas', async () => {
  const lista = linhasParaPaginar();
  const paginas = async (fonte) => {
    const app = appComLinhas(fonte);
    const saida = [];
    for (const pagina of [1, 2]) saida.push((await chamarFerramenta(app, 'consultar_comercio', { ...ARGS_PAGINAS, detalhe: 'completo', pagina })).structuredContent.linhas);
    return saida;
  };
  const direta = await paginas(lista);
  const invertida = await paginas([...lista].reverse());
  assert.deepEqual(direta.map((p) => p.length), [500, 110]);
  assert.deepEqual(invertida, direta);
  assert.deepEqual([...new Set(direta[1].map((l) => l.pais))], ['Pais9', 'Pais10', 'Pais11', 'Pais12'], 'categorias empatadas saem pela ordem da chave');
});

test('MCP: com 2025-06-18 ou 2025-11-25 declarada, content leva texto curto que se basta e o JSON vai uma vez só', async () => {
  const mensal = appComLinhas(linhasMensais(12, 3));
  const tabelas = appTabelas();
  for (const versao of VERSOES_COM_SAIDA_ESTRUTURADA) {
    for (const formato of ['linhas', 'series']) {
      const r = await chamarNaVersao(mensal, 'consultar_comercio', { ...ARGS_MENSAIS, formato }, versao);
      const json = JSON.stringify(r.structuredContent);
      assert.deepEqual(r.content.map((c) => c.type), ['text'], `${versao} ${formato}`);
      const texto = r.content[0].text;
      assert.throws(() => JSON.parse(texto), SyntaxError, 'content não repete o JSON de structuredContent');
      // Contra o formato linhas o texto cai para menos da metade; contra o series, que já é compacto, basta ser menor.
      assert.ok(tamanho(texto) < (formato === 'linhas' ? 0.5 : 1) * tamanho(json), `${versao} ${formato}: texto ${tamanho(texto)} B, JSON ${tamanho(json)} B`);
      // O texto se basta para quem só lê content: totais, cada categoria uma vez, todos os valores mensais e a procedência.
      assert.equal(vezes(texto, DESCRICAO_NCM(0)), 1);
      const linhas = formato === 'series' ? achatar(r.structuredContent) : r.structuredContent.linhas;
      assert.equal(linhas.length, 36);
      for (const l of linhas) {
        assert.ok(texto.includes(String(l.fob_usd)), `falta o valor ${l.fob_usd}`);
        assert.ok(texto.includes(String(l.kg)), `falta o peso ${l.kg}`);
      }
      assert.ok(texto.includes(String(r.structuredContent.totais.fob_usd)));
      assert.ok(texto.includes('Comex Stat, Ministério do Desenvolvimento, Indústria, Comércio e Serviços (MDIC)'));
      assert.ok(texto.includes('2026-11-06'));
      assert.ok(texto.includes('POST https://api-comexstat.mdic.gov.br/general?language=pt'));
      assert.ok(texto.includes(JSON.stringify(r.structuredContent.procedencia.consulta.corpo)), 'a consulta exata continua no texto');
    }

    const produto = await chamarNaVersao(tabelas, 'buscar_produto', { texto: 'café' }, versao);
    const pais = await chamarNaVersao(tabelas, 'buscar_pais', { texto: 'ca' }, versao);
    const atualizacao = await chamarNaVersao(tabelas, 'atualizacao', {}, versao);
    for (const [nome, r] of [['buscar_produto', produto], ['buscar_pais', pais], ['atualizacao', atualizacao]]) {
      const texto = r.content[0].text;
      assert.throws(() => JSON.parse(texto), SyntaxError, `${nome}: content não repete o JSON`);
      assert.ok(tamanho(texto) < tamanho(r.structuredContent), `${nome}: texto ${tamanho(texto)} B, JSON ${tamanho(r.structuredContent)} B`);
    }
    for (const trecho of ['09011110', '09011190', 'Outros cafés não torrados, não descafeinados', 'QUILOGRAMA LIQUIDO', '090111', '0901', 'Café, chá, mate e especiarias']) {
      assert.ok(produto.content[0].text.includes(trecho), `buscar_produto: falta ${trecho}`);
    }
    assert.deepEqual(pais.structuredContent.blocos, [{ bloco: '105', nome: 'América Central e Caribe' }]);
    for (const trecho of ['160', 'China', '161', 'China, Hong Kong', '105', 'América Central e Caribe']) {
      assert.ok(pais.content[0].text.includes(trecho), `buscar_pais: falta ${trecho}`);
    }
    for (const trecho of ['2026-11-06', '2026-10', 'https://api-comexstat.mdic.gov.br/docs']) {
      assert.ok(atualizacao.content[0].text.includes(trecho), `atualizacao: falta ${trecho}`);
    }

    const erro = await chamarNaVersao(mensal, 'consultar_comercio', { ...ARGS_MENSAIS, de: '2023-01' }, versao);
    assert.equal(erro.isError, true);
    assert.match(erro.content[0].text, /depois do final/);
    assert.equal(erro.structuredContent, undefined);
  }
});

test('MCP: sem versão declarada, em 2025-03-26 ou com versão desconhecida, content continua com o JSON completo', async () => {
  const mensal = appComLinhas(linhasMensais(12, 3));
  const tabelas = appTabelas();
  for (const versao of [undefined, '2025-03-26', '1999-01-01']) {
    for (const [app, nome, args] of [
      [mensal, 'consultar_comercio', ARGS_MENSAIS], [mensal, 'consultar_municipios', { fluxo: 'exportacao', de: '2022-01', ate: '2022-12' }],
      [tabelas, 'buscar_produto', { texto: 'café' }], [tabelas, 'buscar_pais', { texto: 'ca' }], [tabelas, 'atualizacao', {}],
    ]) {
      const r = await chamarNaVersao(app, nome, args, versao);
      assert.ok(r.structuredContent, `${nome} em ${versao}`);
      assert.equal(r.content[0].text, JSON.stringify(r.structuredContent), `${nome} em ${versao}`);
    }
  }
});

test('outputSchema: as cinco ferramentas declaram o esquema em tools/list e as saídas conferem com ele', async (t) => {
  const tools = (await rpc(criarApp({ cliente: clienteFalso() }), { jsonrpc: '2.0', id: 1, method: 'tools/list' })).corpo.result.tools;
  const esquemas = Object.fromEntries(tools.map((f) => [f.name, f.outputSchema]));
  const NOMES = ['atualizacao', 'buscar_produto', 'buscar_pais', 'consultar_comercio', 'consultar_municipios'];
  for (const nome of NOMES) assert.equal(esquemas[nome]?.type, 'object', `${nome} declara outputSchema`);

  // Executável de fato: o esquema só usa palavras-chave que o validador confere.
  const palavras = (esquema) => [
    ...Object.keys(esquema),
    ...Object.values(esquema.properties ?? {}).flatMap(palavras),
    ...(esquema.items ? palavras(esquema.items) : []),
    ...(typeof esquema.additionalProperties === 'object' ? palavras(esquema.additionalProperties) : []),
  ];
  for (const nome of NOMES) assert.deepEqual(palavras(esquemas[nome]).filter((p) => !validacao.PALAVRAS_ESQUEMA.has(p)), [], nome);

  let conferidas = 0;
  const conferir = async (app, nome, args, rotulo, esperado = () => {}) => {
    const r = await chamarFerramenta(app, nome, args);
    assert.notEqual(r.isError, true, `${nome} (${rotulo}): ${r.content?.[0]?.text}`);
    const saida = r.structuredContent;
    assert.deepEqual(validacao.conferirEsquema(esquemas[nome], saida), [], `${nome} (${rotulo})`);
    if (nome.startsWith('consultar_')) assert.equal(Number('linhas' in saida) + Number('series' in saida), 1, `${nome} (${rotulo}): linhas ou series, nunca os dois`);
    esperado(saida);
    conferidas += 1;
    return saida;
  };

  // atualizacao: normal e com cópia guardada (ganha procedência).
  const respostas = clienteFalso();
  let indisponivel = false;
  const { cliente, avancar } = ambienteCache(t, async (url) => (indisponivel ? new Response(null, { status: 503 }) : Response.json(await respostas.obter(new URL(url).pathname))));
  const comCache = criarApp({ cliente });
  await conferir(comCache, 'atualizacao', {}, 'normal', (s) => assert.equal(s.procedencia, undefined));
  await conferir(comCache, 'consultar_comercio', CONSULTA, 'antes da queda');
  avancar(7 * HORA);
  indisponivel = true;
  await conferir(comCache, 'atualizacao', {}, 'com cópia', (s) => assert.equal(s.procedencia.observacoes.length, 2));
  await conferir(comCache, 'consultar_comercio', CONSULTA, 'com cópia', (s) => assert.match(s.procedencia.observacoes.at(-1), /cópia armazenada/));

  // buscar_produto e buscar_pais.
  const tabelas = appTabelas();
  await conferir(tabelas, 'buscar_produto', { texto: 'café' }, 'resumo');
  await conferir(tabelas, 'buscar_produto', { texto: 'café', detalhe: 'completo' }, 'completo');
  await conferir(tabelas, 'buscar_pais', { texto: 'ca' }, 'com bloco', (s) => assert.equal(s.blocos.length, 1));
  await conferir(tabelas, 'buscar_pais', { texto: 'china' }, 'sem bloco', (s) => assert.deepEqual(s.blocos, []));
  const { buscar } = appProdutos({ ncm: 45, sh: 45 });
  assert.deepEqual(validacao.conferirEsquema(esquemas.buscar_produto, await buscar()), [], 'buscar_produto com aviso de corte');

  // consultar_comercio: resumo, completo, outros, traduções, série, páginas, vazio, quantidade e importação.
  const simples = criarApp({ cliente: clienteFalso() });
  await conferir(simples, 'consultar_comercio', { ...CONSULTA, uf: ['MG'], sh4: ['0901'], detalhar_por: ['pais'] }, 'com tradução de UF', (s) => assert.equal(s.procedencia.traducoes.length, 1));
  await conferir(simples, 'consultar_comercio', { ...CONSULTA, detalhar_por: ['pais'], limite: 1 }, 'resumo com outros', (s) => assert.ok(s.outros && s.aviso));
  await conferir(simples, 'consultar_comercio', { ...CONSULTA, detalhar_por: ['pais'], detalhe: 'completo' }, 'completo', (s) => assert.ok(s.procedencia.como_refazer && s.procedencia.especificacao));
  await conferir(simples, 'consultar_comercio', { ...CONSULTA, detalhar_por: ['pais'], formato: 'series' }, 'series anual');
  const mensal = appComLinhas(linhasMensais(12, 3));
  await conferir(mensal, 'consultar_comercio', ARGS_MENSAIS, 'mensal em linhas');
  await conferir(mensal, 'consultar_comercio', { ...ARGS_MENSAIS, formato: 'series' }, 'mensal em series');
  const paginado = appComLinhas(linhasParaPaginar());
  for (const formato of ['linhas', 'series']) {
    for (const pagina of [1, 2]) {
      await conferir(paginado, 'consultar_comercio', { ...ARGS_PAGINAS, formato, pagina }, `${formato}, página ${pagina}`, (s) => assert.equal(s.paginacao.pagina, pagina));
    }
  }
  await conferir(appComLinhas([]), 'consultar_comercio', { ...CONSULTA, sh4: ['9999'] }, 'vazio', (s) => assert.deepEqual(s.linhas, []));
  await conferir(appComLinhas([]), 'consultar_comercio', { ...CONSULTA, sh4: ['9999'], formato: 'series' }, 'vazio em series', (s) => assert.deepEqual(s.series, []));
  const comQuantidade = appComLinhas([
    { year: '2025', coNcm: '09011110', ncm: 'Café em grão', metricFOB: '300', metricStatistic: '40' },
    { year: '2025', coNcm: '87032310', ncm: 'Automóvel', metricFOB: '200', metricStatistic: '5' },
  ]);
  await conferir(comQuantidade, 'consultar_comercio', { ...CONSULTA, metricas: ['fob', 'quantidade'], detalhar_por: ['ncm'], formato: 'series' }, 'com quantidade', (s) => assert.equal(s.totais.quantidade, 45));
  const importacao = appComLinhas([{ year: '2025', country: 'Japão', metricFOB: '10', metricFreight: '2', metricInsurance: '1', metricCIF: '13' }]);
  await conferir(importacao, 'consultar_comercio', { ...CONSULTA, fluxo: 'importacao', metricas: ['fob', 'frete', 'seguro', 'cif'], detalhar_por: ['pais'] }, 'importação', (s) => assert.equal(s.totais.cif_usd, 13));

  // consultar_municipios: com código IBGE, sem código (município fora da tabela) e em série.
  await conferir(simples, 'consultar_municipios', { ...CONSULTA, municipio_ibge: ['3550308'], uf: ['MG'], detalhar_por: ['municipio'] }, 'com IBGE', (s) => assert.equal(s.linhas[0].municipio_ibge, '3170701'));
  await conferir(simples, 'consultar_municipios', { ...CONSULTA, detalhar_por: ['municipio'], formato: 'series' }, 'series');
  const foraDaTabela = criarApp({ cliente: { async obter(caminho) {
    if (caminho.includes('/dates/updated')) return { success: true, data: { updated: '2026-11-06', year: '2026', monthNumber: '10' } };
    if (caminho.startsWith('/tables/cities')) return { success: true, data: [] };
    return { success: true, data: { list: [{ year: '2025', noMunMinsgUf: 'Município Novo - MT', metricFOB: '7', metricKG: '1' }] } };
  } } });
  for (const formato of ['linhas', 'series']) {
    await conferir(foraDaTabela, 'consultar_municipios', { ...CONSULTA, detalhar_por: ['municipio'], formato }, `sem IBGE em ${formato}`, (s) => assert.equal((s.linhas?.[0] ?? s.series[0].categoria).municipio_ibge, null));
  }
  assert.equal(conferidas, 26);

  // O esquema recusa saída fora do contrato.
  const boa = (await chamarFerramenta(paginado, 'consultar_comercio', { ...ARGS_PAGINAS, formato: 'series' })).structuredContent;
  const estragar = (mudar) => { const copia = structuredClone(boa); mudar(copia); return validacao.conferirEsquema(esquemas.consultar_comercio, copia); };
  assert.deepEqual(estragar(() => {}), []);
  assert.equal(estragar((s) => { delete s.procedencia; }).length, 1);
  assert.equal(estragar((s) => { s.extra = 1; }).length, 1);
  assert.equal(estragar((s) => { s.totais.fob_usd = '1'; }).length, 1);
  assert.equal(estragar((s) => { s.series[0].pontos[0].pais = 'x'; }).length, 1);
  assert.equal(estragar((s) => { delete s.series[0].categoria; }).length, 1);
  assert.equal(estragar((s) => { s.paginacao.pagina = 0; }).length, 1);
  assert.equal(estragar((s) => { s.procedencia.consulta.corpo.flow = 'reexport'; }).length, 1);
  const boaAtualizacao = (await chamarFerramenta(simples, 'atualizacao', {})).structuredContent;
  delete boaAtualizacao.dados_gerais.ultimo_mes;
  assert.equal(validacao.conferirEsquema(esquemas.atualizacao, boaAtualizacao).length, 1);
});

test('validação de saída: conferirEsquema aponta cada desvio e recusa palavra-chave que não confere', () => {
  const erros = (esquema, valor) => validacao.conferirEsquema(esquema, valor);
  assert.deepEqual(erros({ type: 'string' }, 'a'), []);
  assert.equal(erros({ type: 'string' }, 1).length, 1);
  assert.deepEqual(erros({ type: ['string', 'null'] }, null), []);
  assert.equal(erros({ type: ['string', 'null'] }, 3).length, 1);
  assert.deepEqual(erros({ type: 'number' }, 3), [], 'inteiro também é número');
  assert.deepEqual(erros({ type: 'number' }, 3.5), []);
  assert.equal(erros({ type: 'integer' }, 3.5).length, 1);
  assert.equal(erros({ type: 'number' }, Number.NaN).length, 1);
  assert.equal(erros({ type: 'object' }, null).length, 1, 'null não é objeto');
  assert.equal(erros({ type: 'object' }, []).length, 1, 'lista não é objeto');
  assert.equal(erros({ type: 'integer', minimum: 1 }, 0).length, 1);
  assert.equal(erros({ type: 'string', enum: ['a', 'b'] }, 'c').length, 1);
  assert.equal(erros({ type: 'array', maxItems: 1, items: { type: 'integer' } }, [1, 2]).length, 1);
  assert.deepEqual(erros({ type: 'array', items: { type: 'integer' } }, [1, 'a', 2, 'b']).length, 2);

  const objeto = { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'], additionalProperties: false };
  assert.deepEqual(erros(objeto, { a: 1 }), []);
  assert.match(erros(objeto, {})[0], /\$\.a/);
  assert.match(erros(objeto, { a: 1, b: 2 })[0], /\$\.b/);
  const aberto = { type: 'object', properties: { a: { type: 'integer' } }, additionalProperties: { type: ['string', 'null'] } };
  assert.deepEqual(erros(aberto, { a: 1, b: 'x', c: null }), []);
  assert.match(erros(aberto, { b: 2 })[0], /\$\.b/);

  assert.match(erros({ type: 'object', oneOf: [] }, {})[0], /oneOf/, 'palavra-chave fora do conjunto conferido é erro, não é ignorada');
});

test('OpenAPI: as respostas 200 e os corpos de entrada vêm de ferramentas.json', async () => {
  const app = criarApp({ cliente: clienteFalso() });
  const spec = await (await app.fetch(new Request('https://transformai.app.br/api/v1/comexstat/openapi.json'))).json();
  const tools = Object.fromEntries((await rpc(app, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).corpo.result.tools.map((f) => [f.name, f]));
  const resposta200 = (caminho, metodo) => {
    const { schema } = spec.paths[caminho][metodo].responses['200'].content['application/json'];
    return schema.$ref ? spec.components.schemas[schema.$ref.split('/').at(-1)] : schema;
  };
  for (const [caminho, metodo, nome] of [
    ['/atualizacao', 'get', 'atualizacao'], ['/produtos', 'get', 'buscar_produto'], ['/paises', 'get', 'buscar_pais'],
    ['/comercio', 'post', 'consultar_comercio'], ['/municipios', 'post', 'consultar_municipios'],
  ]) {
    assert.ok(tools[nome].outputSchema, `${nome} declara outputSchema`);
    assert.deepEqual(resposta200(caminho, metodo), tools[nome].outputSchema, `${metodo.toUpperCase()} ${caminho}`);
  }
  for (const [caminho, nome] of [['/comercio', 'consultar_comercio'], ['/municipios', 'consultar_municipios']]) {
    const entrada = spec.paths[caminho].post.requestBody.content['application/json'].schema;
    assert.deepEqual(entrada, tools[nome].inputSchema);
    assert.deepEqual(entrada.properties.formato.enum, ['linhas', 'series']);
    assert.equal(entrada.properties.pagina.type, 'integer');
  }
});
