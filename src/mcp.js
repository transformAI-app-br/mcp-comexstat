// Servidor MCP sem estado sobre Streamable HTTP: cada POST traz uma mensagem JSON-RPC e recebe a resposta em JSON.
// Não há sessão nem stream do servidor; por isso GET responde 405, como a especificação permite.
import { definicoes, executar } from './ferramentas.js';
import { emTexto } from './texto.js';

/** @typedef {import('./tipos.js').ContextoWorker} ContextoWorker */
/** @typedef {string | number | null} IdJsonRpc */

export const VERSOES = /** @type {const} */ (['2025-11-25', '2025-06-18', '2025-03-26']);
// Versões que conhecem structuredContent e outputSchema. O cliente as declara no cabeçalho MCP-Protocol-Version,
// obrigatório a partir de 2025-06-18; sem o cabeçalho, a especificação manda presumir 2025-03-26.
/** @type {ReadonlySet<string>} */
const COM_SAIDA_ESTRUTURADA = new Set(['2025-11-25', '2025-06-18']);
const SERVIDOR = {
  name: 'transformai-comexstat',
  title: 'comexstat @ transformAI.app.br',
  version: '0.2.0',
  websiteUrl: 'https://transformai.app.br/',
};
const INSTRUCOES =
  'Estatísticas oficiais de comércio exterior do Brasil, do Comex Stat (MDIC), desde 1997. ' +
  'Use buscar_produto e buscar_pais para achar os códigos antes de consultar. UF vai por sigla e município pelo código IBGE. ' +
  'Valores em US$ FOB. Ao citar um número, cite também a procedência retornada (fonte, data de atualização e consulta). ' +
  'As consultas vêm resumidas por padrão (totais, maiores categorias e o restante em "outros"); peça detalhe "completo" só quando o usuário quiser a lista inteira. ' +
  'Em série mensal ou de vários anos, peça formato "series": cada categoria vem uma vez, com seus períodos em ordem. Acima de 500 linhas a resposta vem em páginas: siga "paginacao".';

/** @type {Record<string, string>} */
export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
};

class ErroRpc extends Error {
  /** @type {number} */
  code;

  /**
   * @param {number} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * @param {unknown} corpo
 * @param {number} [status]
 * @param {Record<string, string>} [extra]
 * @returns {Response}
 */
function json(corpo, status = 200, extra = {}) {
  return new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });
}

/**
 * @param {unknown} id
 * @param {number} code
 * @param {string} message
 * @returns {Response}
 */
const erroRpc = (id, code, message) => json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/**
 * @param {{ id: unknown, method: string, params?: unknown }} msg
 * @param {ContextoWorker} contexto
 * @param {string} versao  versão do protocolo declarada pelo cliente nesta requisição ('' se não declarou)
 * @returns {Promise<Record<string, unknown>>}
 */
async function responder(msg, contexto, versao) {
  const { method } = msg;
  const params = typeof msg.params === 'object' && msg.params !== null ? /** @type {Record<string, unknown>} */ (msg.params) : undefined;
  switch (method) {
    case 'initialize': {
      const pedida = params?.protocolVersion;
      const protocolVersion = typeof pedida === 'string' && /** @type {readonly string[]} */ (VERSOES).includes(pedida) ? pedida : VERSOES[0];
      return { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVIDOR, instructions: INSTRUCOES };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: definicoes };
    case 'tools/call': {
      const { resultado, emTexto: dadosDoTexto, erro } = await executar(params?.name, params?.arguments, contexto);
      if (erro !== undefined) return { content: [{ type: 'text', text: erro }], isError: true };
      // Quem declarou uma versão que conhece structuredContent recebe o JSON completo uma vez só, ali; em content vão
      // os mesmos dados em texto curto, que se basta para o cliente que só lê content. Sem versão declarada ou em
      // 2025-03-26, content é o único campo garantido e segue com o JSON completo, como sempre foi.
      const texto = COM_SAIDA_ESTRUTURADA.has(versao) ? emTexto(dadosDoTexto) : JSON.stringify(resultado);
      return { content: [{ type: 'text', text: texto }], structuredContent: resultado };
    }
    default:
      throw new ErroRpc(-32601, `Método não suportado: ${method}`);
  }
}

/**
 * @param {Request} req
 * @param {ContextoWorker} contexto
 * @returns {Promise<Response>}
 */
export async function tratarMcp(req, contexto) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method === 'GET') {
    // Navegador: leva para a documentação. Cliente MCP pedindo stream: não há stream neste servidor.
    if ((req.headers.get('Accept') ?? '').includes('text/html')) return Response.redirect('https://github.com/transformAI-app-br/mcp-comexstat', 302);
    return new Response('Este servidor MCP não abre stream; use POST.', { status: 405, headers: { Allow: 'POST, OPTIONS', ...CORS } });
  }
  if (req.method !== 'POST') return new Response('Método não permitido', { status: 405, headers: { Allow: 'POST, OPTIONS', ...CORS } });

  /** @type {unknown} */
  let bruto;
  try {
    bruto = await req.json();
  } catch {
    return erroRpc(null, -32700, 'JSON inválido');
  }
  if (Array.isArray(bruto)) return erroRpc(null, -32600, 'Lotes de mensagens não são suportados');
  const msg = typeof bruto === 'object' && bruto !== null ? /** @type {Record<string, unknown>} */ (bruto) : null;
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    // Respostas do cliente (sem method) não esperam retorno.
    if (msg && msg.method === undefined && (msg.result !== undefined || msg.error !== undefined)) return new Response(null, { status: 202, headers: CORS });
    return erroRpc(msg?.id, -32600, 'Mensagem JSON-RPC inválida');
  }
  if (msg.id === undefined) return new Response(null, { status: 202, headers: CORS }); // notificação

  try {
    const versao = req.headers.get('MCP-Protocol-Version') ?? '';
    return json({ jsonrpc: '2.0', id: msg.id, result: await responder({ id: msg.id, method: msg.method, params: msg.params }, contexto, versao) });
  } catch (erro) {
    if (erro instanceof ErroRpc) return erroRpc(msg.id, erro.code, erro.message);
    console.error('erro no MCP', msg.method, String(erro));
    return erroRpc(msg.id, -32603, 'Erro interno');
  }
}
