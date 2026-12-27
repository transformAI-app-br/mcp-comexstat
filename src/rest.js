// API REST com as mesmas ferramentas do MCP, descrita em OpenAPI 3.1 (openapi.json, servido em /api/v1/comexstat/openapi.json).
import openapi from '../openapi.json' with { type: 'json' };
import { executar } from './ferramentas.js';
import { CORS } from './mcp.js';

/** @typedef {import('./tipos.js').ContextoWorker} ContextoWorker */
/** @typedef {import('./tipos.js').NomeFerramenta} NomeFerramenta */
/** @typedef {(url: URL) => Record<string, string | undefined>} ExtratorUrl */

const BASE = '/api/v1/comexstat';

/** @type {Record<string, readonly [NomeFerramenta, ExtratorUrl | null]>} */
const ROTAS = {
  'GET /atualizacao': ['atualizacao', () => ({})],
  'GET /produtos': ['buscar_produto', (url) => ({ texto: url.searchParams.get('texto') ?? undefined, detalhe: url.searchParams.get('detalhe') ?? undefined })],
  'GET /paises': ['buscar_pais', (url) => ({ texto: url.searchParams.get('texto') ?? undefined })],
  'POST /comercio': ['consultar_comercio', null],
  'POST /municipios': ['consultar_municipios', null],
};

/**
 * @param {unknown} corpo
 * @param {number} [status]
 * @param {Record<string, string>} [extra]
 * @returns {Response}
 */
function json(corpo, status = 200, extra = {}) {
  return new Response(JSON.stringify(corpo, null, 2), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra } });
}

/**
 * @param {Request} req
 * @param {ContextoWorker} contexto
 * @returns {Promise<Response>}
 */
export async function tratarRest(req, contexto) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const sub = url.pathname.slice(BASE.length).replace(/\/$/, '') || '/';
  if (req.method === 'GET' && sub === '/openapi.json') return json(openapi, 200, { 'Cache-Control': 'private, no-cache' });
  if (req.method === 'GET' && sub === '/') return Response.redirect('https://transformai.app.br/api/#comexstat', 302);

  const chaveRota = `${req.method} ${sub}`;
  const rota = Object.hasOwn(ROTAS, chaveRota) ? ROTAS[chaveRota] : undefined;
  if (!rota) return json({ erro: 'Rota não encontrada. Veja /api/v1/comexstat/openapi.json.' }, 404);
  const [ferramenta, deUrl] = rota;

  /** @type {unknown} */
  let args;
  if (deUrl) {
    args = Object.fromEntries(Object.entries(deUrl(url)).filter(([, v]) => v !== undefined));
  } else {
    try {
      args = await req.json();
    } catch {
      return json({ erro: 'Corpo JSON inválido.' }, 400);
    }
  }
  try {
    const { resultado, erro, tipo } = await executar(ferramenta, args, contexto);
    if (erro !== undefined) return json({ erro }, tipo === 'fonte' ? 502 : 400);
    return json(resultado);
  } catch (erro) {
    if (erro instanceof SyntaxError) return json({ erro: 'O Comex Stat devolveu uma resposta inválida.' }, 502);
    console.error('erro na REST', req.method, sub, String(erro));
    return json({ erro: 'Erro interno.' }, 500);
  }
}
