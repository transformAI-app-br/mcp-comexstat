// Cliente da API pública do Comex Stat (MDIC), com cache para não sobrecarregar o serviço oficial.
export const API = 'https://api-comexstat.mdic.gov.br';
const AGENTE = 'transformai-mcp-comexstat/0.2.0 (+https://transformai.app.br/)';
const RETENCAO = 30 * 24 * 3600;
const TEMPO_LIMITE = 15_000;
const CABECALHO_DATA = 'X-Comexstat-Armazenada-Em';
const VERSAO_CACHE = 'v2';

/** @typedef {import('./tipos.js').DependenciasCliente} DependenciasCliente */
/** @typedef {import('./tipos.js').ClienteComexstat} ClienteComexstat */
/** @typedef {import('./tipos.js').OpcoesObter} OpcoesObter */

export class ErroFonte extends Error {}

/**
 * @param {string} texto
 * @returns {Promise<string>}
 */
async function sha256(texto) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {unknown} erro
 * @returns {string}
 */
function descreverErro(erro) {
  if (erro instanceof Error) return erro.message;
  if (typeof erro === 'object' && erro !== null && 'message' in erro && typeof erro.message === 'string') {
    return erro.message;
  }
  return String(erro);
}

/**
 * @param {DependenciasCliente} [deps]  cache: o caches.default do Worker (null nos testes)
 * @returns {ClienteComexstat}
 */
export function criarCliente({ fetch: fetchFn = (...a) => fetch(...a), cache = null } = {}) {
  /**
   * @template [T=unknown]
   * @param {string} caminho
   * @param {OpcoesObter} [opcoes]
   * @returns {Promise<T>}
   */
  async function obter(caminho, { corpo = null, chaveCache = null, ttl = 6 * 3600, aoUsarCopia, aoObter } = {}) {
    const metodo = corpo ? 'POST' : 'GET';
    const url = `${API}${caminho}`;
    const alvoChave = chaveCache === null
      ? `${metodo} ${url} ${JSON.stringify(corpo)}`
      : `${metodo} ${url} ${typeof chaveCache === 'string' ? chaveCache : JSON.stringify(chaveCache)}`;
    const chave = cache ? new Request(`https://cache.transformai.app.br/comexstat/${VERSAO_CACHE}/${await sha256(alvoChave)}`) : null;
    const guardada = chave && cache ? (await cache.match(chave)) ?? null : null;
    const armazenadaEm = guardada?.headers.get(CABECALHO_DATA) ?? null;
    const instante = armazenadaEm !== null ? Date.parse(armazenadaEm) : Number.NaN;
    const idade = () => (Number.isFinite(instante) ? (Date.now() - instante) / 1000 : Number.POSITIVE_INFINITY);
    // Entradas antigas, sem data própria, ainda seguem o TTL com que foram gravadas.
    if (guardada && (armazenadaEm === null || idade() < Math.min(ttl, RETENCAO))) {
      const dados = /** @type {T} */ (await guardada.json());
      aoObter?.(armazenadaEm ?? new Date(Date.now()).toISOString());
      return dados;
    }

    /** @type {Response | undefined} */
    let resposta;
    /** @type {unknown} */
    let json;
    try {
      resposta = await fetchFn(url, {
        method: metodo,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': AGENTE },
        body: corpo ? JSON.stringify(corpo) : undefined,
        signal: idade() <= RETENCAO ? AbortSignal.timeout(TEMPO_LIMITE) : undefined,
      });
      if (!resposta.ok) throw new ErroFonte(`O Comex Stat respondeu ${resposta.status} para ${metodo} ${caminho}.`);
      json = await resposta.json();
    } catch (erro) {
      if (resposta?.ok && erro instanceof SyntaxError) throw erro;
      if (guardada && armazenadaEm !== null && idade() <= RETENCAO) {
        const dados = /** @type {T} */ (await guardada.json());
        aoUsarCopia?.(armazenadaEm);
        aoObter?.(armazenadaEm);
        return dados;
      }
      if (erro instanceof ErroFonte) throw erro;
      throw new ErroFonte(`Não foi possível falar com o Comex Stat: ${descreverErro(erro)}`);
    }
    if (typeof json === 'object' && json !== null && 'success' in json && json.success === false) {
      const mensagem = 'message' in json && typeof json.message === 'string' ? json.message : 'sem mensagem';
      throw new ErroFonte(`O Comex Stat recusou a consulta: ${mensagem}.`);
    }

    const obtidaEm = new Date(Date.now()).toISOString();
    if (chave && cache) {
      await cache.put(chave, new Response(JSON.stringify(json), { headers: {
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${RETENCAO}`,
        [CABECALHO_DATA]: obtidaEm,
      } }));
    }
    aoObter?.(obtidaEm);
    return /** @type {T} */ (json);
  }

  return { obter };
}
