// As cinco ferramentas: traduzem os parâmetros para a API oficial, normalizam a resposta e anotam a procedência.
import definicoesJson from '../ferramentas.json' with { type: 'json' };
import { API, ErroFonte } from './comexstat.js';
import { ErroEntrada, municipioComexParaIbge, municipioIbgeParaComex, obterUf } from './codigos.js';
import { validar } from './validacao.js';

/** @typedef {import('./tipos.js').DefinicaoFerramenta} DefinicaoFerramenta */
/** @typedef {import('./tipos.js').ClienteComexstat} ClienteComexstat */
/** @typedef {import('./tipos.js').ContextoWorker} ContextoWorker */
/** @typedef {import('./tipos.js').FluxoEntrada} FluxoEntrada */
/** @typedef {import('./tipos.js').MetricaEntrada} MetricaEntrada */
/** @typedef {import('./tipos.js').DetalheGeral} DetalheGeral */
/** @typedef {import('./tipos.js').DetalheMunicipio} DetalheMunicipio */
/** @typedef {import('./tipos.js').CampoNumerico} CampoNumerico */
/** @typedef {import('./tipos.js').NomeFerramenta} NomeFerramenta */
/** @typedef {import('./tipos.js').ArgsBuscarProduto} ArgsBuscarProduto */
/** @typedef {import('./tipos.js').ArgsBuscarPais} ArgsBuscarPais */
/** @typedef {import('./tipos.js').ArgsConsultaBase} ArgsConsultaBase */
/** @typedef {import('./tipos.js').ArgsConsultarComercio} ArgsConsultarComercio */
/** @typedef {import('./tipos.js').ArgsConsultarMunicipios} ArgsConsultarMunicipios */
/** @typedef {import('./tipos.js').FiltroApiMdic} FiltroApiMdic */
/** @typedef {import('./tipos.js').CorpoConsultaMdic} CorpoConsultaMdic */
/** @typedef {import('./tipos.js').AtualizacaoBase} AtualizacaoBase */
/** @typedef {import('./tipos.js').TraducaoProcedencia} TraducaoProcedencia */
/** @typedef {import('./tipos.js').Procedencia} Procedencia */
/** @typedef {import('./tipos.js').LinhaNormalizada} LinhaNormalizada */
/** @typedef {import('./tipos.js').TotaisNumericos} TotaisNumericos */
/** @typedef {import('./tipos.js').ResultadoResumo} ResultadoResumo */
/** @typedef {import('./tipos.js').ResultadoComProcedencia} ResultadoComProcedencia */
/** @typedef {import('./tipos.js').ResultadoExecucao} ResultadoExecucao */
/** @typedef {import('./tipos.js').RespostaDatasMdic} RespostaDatasMdic */
/** @typedef {import('./tipos.js').RespostaCidadesMdic} RespostaCidadesMdic */
/** @typedef {import('./tipos.js').ItemNcmMdic} ItemNcmMdic */
/** @typedef {import('./tipos.js').ItemShMdic} ItemShMdic */
/** @typedef {import('./tipos.js').ItemTabelaIdTextoMdic} ItemTabelaIdTextoMdic */
/** @typedef {import('./tipos.js').LinhaBrutaMdic} LinhaBrutaMdic */

/** @type {readonly DefinicaoFerramenta[]} */
export const definicoes = definicoesJson;

const FONTE = 'Comex Stat, Ministério do Desenvolvimento, Indústria, Comércio e Serviços (MDIC)';
const DOCUMENTACAO = `${API}/docs`;
const ESPECIFICACAO = 'https://transformai.app.br/blueprints/comercio-exterior-comexstat';
const MAX_LINHAS = 500;
// Descoberta progressiva: por padrão, as maiores categorias e o restante somado; detalhe "completo" traz tudo.
const LIMITE_RESUMO = 10;
// Página pedida às tabelas NCM e SH: é também o máximo de códigos por nível em buscar_produto.
const LIMITE_BUSCA = 30;
/**
 * @param {{ detalhe?: string }} args
 * @returns {boolean}
 */
const completo = (args) => args.detalhe === 'completo';
const TEMPO = new Set(['ano', 'mes']);

/** @type {Record<FluxoEntrada, 'export' | 'import'>} */
const FLUXO = { exportacao: 'export', importacao: 'import' };
/** @type {Record<MetricaEntrada, string>} */
const METRICA = {
  fob: 'metricFOB',
  kg: 'metricKG',
  quantidade: 'metricStatistic',
  frete: 'metricFreight',
  seguro: 'metricInsurance',
  cif: 'metricCIF',
};
/** @type {Record<MetricaEntrada, CampoNumerico>} */
const CAMPO_METRICA = {
  fob: 'fob_usd',
  kg: 'kg',
  quantidade: 'quantidade',
  frete: 'frete_usd',
  seguro: 'seguro_usd',
  cif: 'cif_usd',
};
/** @type {readonly MetricaEntrada[]} */
const METRICAS_GERAIS = ['fob', 'kg', 'quantidade', 'frete', 'seguro', 'cif'];
/** @type {readonly MetricaEntrada[]} */
const METRICAS_MUNICIPIO = ['fob', 'kg'];
/** @type {readonly MetricaEntrada[]} */
const SO_IMPORTACAO = ['frete', 'seguro', 'cif'];
/** @type {Record<DetalheGeral, string>} */
const DETALHE_GERAL = { ncm: 'ncm', sh6: 'subHeading', sh4: 'heading', sh2: 'chapter', pais: 'country', bloco: 'economicBlock', uf: 'state', via: 'via', urf: 'urf' };
/** @type {Record<DetalheMunicipio, string>} */
const DETALHE_MUNICIPIO = { municipio: 'city', sh4: 'heading', sh2: 'chapter', pais: 'country', bloco: 'economicBlock', uf: 'state' };

// Nomes dos campos da resposta oficial → nomes estáveis desta interface.
/** @type {Record<string, string>} */
const CAMPO = {
  year: 'ano', monthNumber: 'mes', country: 'pais', economicBlock: 'bloco', state: 'uf', via: 'via', urf: 'urf',
  coNcm: 'ncm', ncm: 'ncm_descricao', subHeadingCode: 'sh6', subHeading: 'sh6_descricao', headingCode: 'sh4', heading: 'sh4_descricao',
  chapterCode: 'sh2', chapter: 'sh2_descricao', noMunMinsgUf: 'municipio',
  metricFOB: 'fob_usd', metricKG: 'kg', metricStatistic: 'quantidade', metricFreight: 'frete_usd', metricInsurance: 'seguro_usd', metricCIF: 'cif_usd',
};
/** @type {readonly CampoNumerico[]} */
const CAMPOS_NUMERICOS = ['fob_usd', 'kg', 'quantidade', 'frete_usd', 'seguro_usd', 'cif_usd'];
/** @type {ReadonlySet<string>} */
const NUMERICOS = new Set(CAMPOS_NUMERICOS);
/** @type {Record<CampoNumerico, string>} */
const ROTULO_METRICA = {
  fob_usd: 'US$ FOB',
  kg: 'kg',
  quantidade: 'quantidade',
  frete_usd: 'US$ frete',
  seguro_usd: 'US$ seguro',
  cif_usd: 'US$ CIF',
};

/**
 * @param {LinhaBrutaMdic} linha
 * @returns {LinhaNormalizada}
 */
function normalizarLinha(linha) {
  /** @type {LinhaNormalizada} */
  const saida = {};
  for (const [k, v] of Object.entries(linha)) {
    const nome = Object.hasOwn(CAMPO, k) ? (CAMPO[k] ?? k) : k;
    saida[nome] = NUMERICOS.has(nome) ? Number(v) : v;
  }
  return saida;
}

/**
 * @param {readonly LinhaNormalizada[]} linhas
 * @returns {TotaisNumericos}
 */
function somar(linhas) {
  /** @type {TotaisNumericos} */
  const totais = {};
  for (const campo of CAMPOS_NUMERICOS) {
    if (linhas.some((l) => l[campo] !== undefined)) {
      totais[campo] = linhas.reduce((s, l) => s + (l[campo] ?? 0), 0);
    }
  }
  return totais;
}

/**
 * @param {LinhaNormalizada} linha
 * @returns {string}
 */
function chaveCategoria(linha) {
  return JSON.stringify(Object.entries(linha).filter(([k]) => !TEMPO.has(k) && !NUMERICOS.has(k)));
}

/**
 * @param {readonly LinhaNormalizada[]} linhas
 * @param {ArgsConsultaBase} args
 * @returns {CampoNumerico}
 */
function campoOrdenacao(linhas, args) {
  /** @type {CampoNumerico[]} */
  const candidatas = args.metricas?.length
    ? args.metricas.map((m) => CAMPO_METRICA[m])
    : ['fob_usd', 'kg'];
  if (candidatas.includes('fob_usd') && linhas.some((l) => l.fob_usd !== undefined)) return 'fob_usd';
  return candidatas.find((c) => linhas.some((l) => l[c] !== undefined))
    ?? CAMPOS_NUMERICOS.find((c) => linhas.some((l) => l[c] !== undefined))
    ?? 'fob_usd';
}

// Categoria = tudo o que não é tempo nem métrica (país, produto, município...). As categorias vêm da maior para
// a menor em US$ FOB (ou na primeira métrica presente) no período; dentro de cada uma, as linhas em ordem cronológica.
/**
 * @param {readonly LinhaNormalizada[]} linhas
 * @param {ArgsConsultaBase} args
 * @returns {ResultadoResumo}
 */
function resumir(linhas, args) {
  const campoOrdem = campoOrdenacao(linhas, args);
  const rotulo = ROTULO_METRICA[campoOrdem];
  /** @type {Map<string, { valor: number, linhas: LinhaNormalizada[] }>} */
  const categorias = new Map();
  for (const l of linhas) {
    const chave = chaveCategoria(l);
    const c = categorias.get(chave) ?? { valor: 0, linhas: [] };
    c.valor += l[campoOrdem] ?? 0;
    c.linhas.push(l);
    categorias.set(chave, c);
  }
  const ordem = [...categorias.values()].sort((a, b) => b.valor - a.valor);
  /**
   * @param {LinhaNormalizada} a
   * @param {LinhaNormalizada} b
   * @returns {number}
   */
  const cronologica = (a, b) => String(a.ano ?? '').localeCompare(String(b.ano ?? '')) || Number(a.mes ?? 0) - Number(b.mes ?? 0);
  const n = completo(args) ? ordem.length : (args.limite ?? LIMITE_RESUMO);
  const mostradas = ordem.slice(0, n).flatMap((c) => c.linhas.sort(cronologica));
  const exibidas = mostradas.slice(0, MAX_LINHAS);
  const cortadas = mostradas.slice(MAX_LINHAS);
  const resto = ordem.slice(n);
  const omitidas = [...cortadas, ...resto.flatMap((c) => c.linhas)];
  const truncado = cortadas.length > 0;
  /** @type {ResultadoResumo} */
  const saida = {
    total_linhas: linhas.length,
    categorias: ordem.length,
    totais: somar(linhas),
    linhas: exibidas,
    truncado,
  };
  if (omitidas.length) {
    const categoriasOmitidas = new Set(omitidas.map(chaveCategoria)).size;
    saida.outros = { categorias: categoriasOmitidas, linhas: omitidas.length, ...somar(omitidas) };
    if (truncado && resto.length) {
      saida.aviso = `Resumo: as ${n} maiores categorias em ${rotulo}, limitadas às primeiras ${MAX_LINHAS} linhas; as ${omitidas.length} linhas restantes (incluindo ${resto.length} categorias fora do resumo) estão somadas em "outros". Filtre o período ou os códigos para ver todas.`;
    } else if (truncado) {
      saida.aviso = `Resultado truncado em ${MAX_LINHAS} linhas; as outras ${omitidas.length} linhas estão somadas em "outros". Filtre o período ou os códigos para ver todas.`;
    } else {
      saida.aviso = `Resumo: as ${n} maiores categorias em ${rotulo}; as outras ${resto.length} estão somadas em "outros". Para todas, peça detalhe "completo".`;
    }
  }
  return saida;
}

/**
 * @param {{ de: string, ate: string }} periodo
 * @param {string} ultimoMes
 * @returns {string | null}
 */
function avisoPeriodo({ de, ate }, ultimoMes) {
  if (de > ultimoMes) return `O período pedido (${de} a ${ate}) é futuro em relação ao último mês disponível no Comex Stat (${ultimoMes}). A falta de dados não significa comércio zero.`;
  if (ate <= ultimoMes) return null;
  const [ano, mes] = ultimoMes.split('-');
  return `O período pedido vai além do último mês disponível no Comex Stat: os dados vão só até ${ultimoMes}, não até ${ate}.${mes === '12' ? '' : ` O ano de ${ano} está incompleto.`}`;
}

// A unidade estatística é definida por NCM: só há garantia de unidade única quando tudo é de um mesmo NCM.
// A fonte só aceita metricStatistic com detalhe por NCM; linha sem esse campo conta como sem garantia.
/**
 * @param {ResultadoResumo} saida
 * @param {readonly LinhaNormalizada[]} linhas
 * @param {readonly string[]} ncm
 * @returns {string | null}
 */
function avisoUnidades(saida, linhas, ncm) {
  if (saida.totais.quantidade === undefined || new Set(ncm).size === 1) return null;
  const codigos = new Set(linhas.map((l) => l.ncm));
  if (codigos.size === 1 && !codigos.has(undefined)) return null;
  const onde = `"totais"${saida.outros ? ' e "outros"' : ''}`;
  return `A quantidade em ${onde} pode somar produtos com unidades estatísticas diferentes (quilograma, tonelada, número de unidades). Não a use como total: filtre por um único NCM. A unidade de cada NCM está em buscar_produto.`;
}

// Os avisos entram no mesmo campo "aviso" do resumo, dos que mudam a leitura dos números para o de corte.
/**
 * @param {readonly LinhaNormalizada[]} linhas
 * @param {ArgsConsultaBase} args
 * @param {AtualizacaoBase} atualizacao
 * @param {readonly string[]} [ncm]
 * @returns {ResultadoResumo}
 */
function resumirComAvisos(linhas, args, atualizacao, ncm = []) {
  const saida = resumir(linhas, args);
  const futuro = args.de > atualizacao.ultimo_mes;
  const avisos = [
    avisoPeriodo(args, atualizacao.ultimo_mes),
    linhas.length || futuro ? null : 'A consulta não retornou nenhuma linha. Pode não ter havido movimentação com esses filtros, algum código pode não existir (confira em buscar_produto ou buscar_pais) ou o período pode não ter dados.',
    avisoUnidades(saida, linhas, ncm),
    saida.aviso,
  ].filter(Boolean);
  if (avisos.length) saida.aviso = avisos.join(' ');
  return saida;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
const compararTexto = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @template T
 * @param {readonly T[]} valores
 * @returns {T[]}
 */
const listaUnica = (valores) => [...new Set(valores)];

/**
 * @param {readonly string[]} valores
 * @returns {string[]}
 */
const listaCanonica = (valores) => listaUnica(valores).sort(compararTexto);

/**
 * @param {CorpoConsultaMdic} corpo
 * @param {AtualizacaoBase} atualizacao
 */
function chaveConsulta(corpo, atualizacao) {
  return {
    edicao: `${atualizacao.atualizado_em}|${atualizacao.ultimo_mes}`,
    flow: corpo.flow,
    monthDetail: corpo.monthDetail,
    period: { from: corpo.period.from, to: corpo.period.to },
    filters: corpo.filters
      .map(({ filter, values }) => ({ filter, values: listaCanonica(values) }))
      .filter(({ values }) => values.length > 0)
      .sort((a, b) => compararTexto(a.filter, b.filter)),
    details: listaCanonica(corpo.details),
    metrics: listaCanonica(corpo.metrics),
  };
}

/**
 * @param {{ de: string, ate: string }} periodo
 */
function conferirPeriodo({ de, ate }) {
  if (de > ate) throw new ErroEntrada(`O mês inicial (${de}) é depois do final (${ate}).`);
}

/**
 * @param {ArgsConsultaBase} args
 * @param {readonly MetricaEntrada[]} permitidas
 * @returns {string[]}
 */
function metricasDe(args, permitidas) {
  /** @type {MetricaEntrada[]} */
  const pedidas = args.metricas?.length ? listaUnica(args.metricas) : ['fob', 'kg'];
  for (const m of pedidas) {
    if (!permitidas.includes(m)) throw new ErroEntrada(`Métrica "${m}" não existe nesta consulta.`);
    if (SO_IMPORTACAO.includes(m) && args.fluxo !== 'importacao') throw new ErroEntrada(`A métrica "${m}" só existe na importação.`);
  }
  return pedidas.map((m) => METRICA[m]);
}

/**
 * @param {ClienteComexstat} cliente
 * @param {'general' | 'cities'} base
 * @returns {Promise<AtualizacaoBase>}
 */
async function atualizacaoDe(cliente, base) {
  const r = /** @type {RespostaDatasMdic} */ (await cliente.obter(`/${base}/dates/updated?language=pt`, { ttl: 3600 }));
  return { atualizado_em: r.data.updated, ultimo_mes: `${r.data.year}-${String(r.data.monthNumber).padStart(2, '0')}` };
}

// A consulta exata à API oficial vai sempre (é o que permite refazer o número); o resto, só no completo.
/**
 * @param {{
 *   caminho: string,
 *   corpo: CorpoConsultaMdic,
 *   atualizacao: AtualizacaoBase,
 *   consultadoEm?: string,
 *   traducoes?: TraducaoProcedencia[],
 *   observacoes?: string[],
 * }} dados
 * @param {{ detalhe?: string }} args
 * @returns {Procedencia}
 */
function procedencia({ caminho, corpo, atualizacao, consultadoEm, traducoes = [], observacoes = [] }, args) {
  /** @type {Procedencia} */
  const base = {
    fonte: FONTE,
    consulta: { endpoint: `POST ${API}${caminho}`, corpo },
    dados_atualizados_em: atualizacao.atualizado_em,
    ultimo_mes_disponivel: atualizacao.ultimo_mes,
    consultado_em: consultadoEm ?? new Date(Date.now()).toISOString(),
    ...(traducoes.length ? { traducoes } : {}),
    observacoes,
  };
  if (!completo(args)) return base;
  return { ...base, traducoes, como_refazer: `Envie o mesmo corpo para o endpoint acima. Documentação oficial: ${DOCUMENTACAO}`, especificacao: ESPECIFICACAO };
}

/**
 * @param {readonly string[]} siglas
 * @param {TraducaoProcedencia[]} traducoes
 * @returns {string[]}
 */
function filtrosUf(siglas, traducoes) {
  return listaUnica(siglas.map((s) => s.toUpperCase())).map((sigla) => {
    const info = obterUf(sigla);
    traducoes.push({ campo: 'uf', de: `${sigla} (IBGE ${info.ibge})`, para: `state ${info.comex} (código do Comex Stat)` });
    return info.comex;
  });
}

/**
 * @param {ClienteComexstat} cliente
 * @returns {Promise<Map<string, string>>}
 */
async function cidadesPorNome(cliente) {
  const r = /** @type {RespostaCidadesMdic} */ (await cliente.obter('/tables/cities?language=pt&page=1&perPage=10000', { ttl: 24 * 3600 }));
  return new Map(r.data.map((c) => [c.text, municipioComexParaIbge(c.id)]));
}

/** @type {Record<NomeFerramenta, (args: unknown, contexto: ContextoWorker) => Promise<ResultadoComProcedencia>>} */
const executores = {
  async atualizacao(_args, { cliente }) {
    const [geral, municipios] = await Promise.all([atualizacaoDe(cliente, 'general'), atualizacaoDe(cliente, 'cities')]);
    return { dados_gerais: geral, dados_por_municipio: municipios, fonte: FONTE, documentacao: DOCUMENTACAO };
  },

  async buscar_produto(bruto, { cliente }) {
    const args = /** @type {ArgsBuscarProduto} */ (bruto);
    const { texto } = args;
    const limite = completo(args) ? LIMITE_BUSCA : LIMITE_RESUMO;
    const q = encodeURIComponent(texto);
    /** @type {[import('./tipos.js').RespostaListaMdic<ItemNcmMdic>, import('./tipos.js').RespostaListaMdic<ItemShMdic>]} */
    const [ncm, sh] = await Promise.all([
      /** @type {Promise<import('./tipos.js').RespostaListaMdic<ItemNcmMdic>>} */ (cliente.obter(`/tables/ncm?language=pt&search=${q}&page=1&perPage=${LIMITE_BUSCA}`, { ttl: 7 * 24 * 3600 })),
      /** @type {Promise<import('./tipos.js').RespostaListaMdic<ItemShMdic>>} */ (cliente.obter(`/tables/hs?language=pt&search=${q}&page=1&perPage=${LIMITE_BUSCA}`, { ttl: 7 * 24 * 3600 })),
    ]);
    /** @type {Map<string, string>} */
    const sh4 = new Map();
    /** @type {Map<string, string>} */
    const sh2 = new Map();
    for (const l of sh.data.list) {
      sh4.set(l.headingCode, l.heading);
      sh2.set(l.chapterCode, l.chapter);
    }
    // A lista nunca passa de uma página; o total vem em count. Sem ele, uma página cheia pode ter sido cortada.
    const cortado = [ncm.data, sh.data].some(({ list, count }) => list.length > limite || (count === undefined ? list.length >= LIMITE_BUSCA : count > limite));
    const saidaDoCorte = completo(args) ? 'É o máximo desta busca e pode haver mais: refine o texto.' : 'Refine o texto ou peça detalhe "completo".';
    return {
      ncm: ncm.data.list.slice(0, limite).map((l) => ({ ncm: l.coNcm, descricao: l.noNCM, unidade: l.unit })),
      sh6: sh.data.list.slice(0, limite).map((l) => ({ sh6: l.subHeadingCode, descricao: l.subHeading })),
      ...(cortado ? { aviso: `Mostrando até ${limite} códigos por nível. ${saidaDoCorte}` } : {}),
      sh4: [...sh4].map(([codigo, descricao]) => ({ sh4: codigo, descricao })),
      sh2: [...sh2].map(([codigo, descricao]) => ({ sh2: codigo, descricao })),
      fonte: `${FONTE}, tabelas NCM e SH`,
    };
  },

  async buscar_pais(bruto, { cliente }) {
    const { texto } = /** @type {ArgsBuscarPais} */ (bruto);
    /** @type {[import('./tipos.js').RespostaListaMdic<ItemTabelaIdTextoMdic>, import('./tipos.js').RespostaListaMdic<ItemTabelaIdTextoMdic>]} */
    const [paises, blocos] = await Promise.all([
      /** @type {Promise<import('./tipos.js').RespostaListaMdic<ItemTabelaIdTextoMdic>>} */ (cliente.obter(`/tables/countries?language=pt&search=${encodeURIComponent(texto)}`, { ttl: 7 * 24 * 3600 })),
      /** @type {Promise<import('./tipos.js').RespostaListaMdic<ItemTabelaIdTextoMdic>>} */ (cliente.obter('/tables/economic-blocks?language=pt', { ttl: 7 * 24 * 3600 })),
    ]);
    const alvo = texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    /** @param {string} t */
    const casa = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(alvo);
    return {
      paises: paises.data.list.map((p) => ({ pais: p.id, nome: p.text })),
      blocos: blocos.data.list.filter((b) => casa(b.text)).map((b) => ({ bloco: b.id, nome: b.text })),
      fonte: `${FONTE}, tabelas de países e blocos`,
    };
  },

  async consultar_comercio(bruto, { cliente }) {
    const args = /** @type {ArgsConsultarComercio} */ (bruto);
    conferirPeriodo(args);
    /** @type {TraducaoProcedencia[]} */
    const traducoes = [];
    /** @type {FiltroApiMdic[]} */
    const filtros = [];
    /**
     * @param {string} filter
     * @param {readonly string[] | undefined} values
     */
    const adiciona = (filter, values) => {
      if (values?.length) filtros.push({ filter, values: listaUnica(values) });
    };
    adiciona('ncm', args.ncm);
    adiciona('subHeading', args.sh6);
    adiciona('heading', args.sh4);
    adiciona('chapter', args.sh2);
    adiciona('country', args.pais);
    adiciona('economicBlock', args.bloco);
    if (args.uf?.length) adiciona('state', filtrosUf(args.uf, traducoes));
    adiciona('via', args.via);

    /** @type {CorpoConsultaMdic} */
    const corpo = {
      flow: FLUXO[args.fluxo],
      monthDetail: Boolean(args.por_mes),
      period: { from: args.de, to: args.ate },
      filters: filtros,
      details: listaUnica(args.detalhar_por ?? []).map((d) => DETALHE_GERAL[d]),
      metrics: metricasDe(args, METRICAS_GERAIS),
    };
    const caminho = '/general?language=pt';
    const atualizacao = await atualizacaoDe(cliente, 'general');
    /** @type {string | undefined} */
    let consultadoEm;
    const r = /** @type {import('./tipos.js').RespostaListaMdic<LinhaBrutaMdic>} */ (await cliente.obter(caminho, {
      corpo,
      chaveCache: chaveConsulta(corpo, atualizacao),
      aoObter: (instante) => { consultadoEm = instante; },
    }));
    const observacoes = ['Valores em dólares americanos (US$), sem correção pela inflação.'];
    if (args.uf?.length) observacoes.push('UF do produto: de origem na exportação e de destino na importação.');
    return { ...resumirComAvisos(r.data.list.map(normalizarLinha), args, atualizacao, args.ncm), procedencia: procedencia({ caminho, corpo, atualizacao, consultadoEm, traducoes, observacoes }, args) };
  },

  async consultar_municipios(bruto, { cliente }) {
    const args = /** @type {ArgsConsultarMunicipios} */ (bruto);
    conferirPeriodo(args);
    /** @type {TraducaoProcedencia[]} */
    const traducoes = [];
    /** @type {FiltroApiMdic[]} */
    const filtros = [];
    /**
     * @param {string} filter
     * @param {readonly string[] | undefined} values
     */
    const adiciona = (filter, values) => {
      if (values?.length) filtros.push({ filter, values: listaUnica(values) });
    };
    if (args.municipio_ibge?.length) {
      adiciona('city', listaUnica(args.municipio_ibge).map((c) => {
        const comex = municipioIbgeParaComex(c);
        if (comex !== c) traducoes.push({ campo: 'municipio_ibge', de: `${c} (IBGE)`, para: `city ${comex} (código do Comex Stat)` });
        return comex;
      }));
    }
    if (args.uf?.length) adiciona('state', filtrosUf(args.uf, traducoes));
    adiciona('heading', args.sh4);
    adiciona('chapter', args.sh2);
    adiciona('country', args.pais);

    /** @type {CorpoConsultaMdic} */
    const corpo = {
      flow: FLUXO[args.fluxo],
      monthDetail: Boolean(args.por_mes),
      period: { from: args.de, to: args.ate },
      filters: filtros,
      details: listaUnica(args.detalhar_por ?? []).map((d) => DETALHE_MUNICIPIO[d]),
      metrics: metricasDe(args, METRICAS_MUNICIPIO),
    };
    const caminho = '/cities?language=pt';
    const [atualizacao, cidades] = await Promise.all([
      atualizacaoDe(cliente, 'cities'),
      (args.detalhar_por ?? []).includes('municipio') ? cidadesPorNome(cliente) : Promise.resolve(null),
    ]);
    /** @type {string | undefined} */
    let consultadoEm;
    const r = /** @type {import('./tipos.js').RespostaListaMdic<LinhaBrutaMdic>} */ (await cliente.obter(caminho, {
      corpo,
      chaveCache: chaveConsulta(corpo, atualizacao),
      aoObter: (instante) => { consultadoEm = instante; },
    }));
    const linhas = r.data.list.map((l) => {
      const n = normalizarLinha(l);
      if (cidades && n.municipio) n.municipio_ibge = cidades.get(n.municipio) ?? null;
      return n;
    });
    const observacoes = [
      'O município é o do declarante da operação, não necessariamente o do produtor ou do comprador.',
      'Valores em dólares americanos (US$), sem correção pela inflação.',
    ];
    return { ...resumirComAvisos(linhas, args, atualizacao), procedencia: procedencia({ caminho, corpo, atualizacao, consultadoEm, traducoes, observacoes }, args) };
  },
};

/**
 * Executa uma ferramenta. Erros de entrada e da fonte viram resultado com isError, não exceção.
 * @param {unknown} nome
 * @param {unknown} args
 * @param {ContextoWorker} contexto
 * @returns {Promise<ResultadoExecucao>}
 */
export async function executar(nome, args, contexto) {
  if (typeof nome !== 'string' || !Object.hasOwn(executores, nome)) {
    return { erro: `Ferramenta desconhecida: ${String(nome)}.`, tipo: 'entrada' };
  }
  const definicao = definicoes.find((d) => d.name === nome);
  if (!definicao) return { erro: `Ferramenta desconhecida: ${nome}.`, tipo: 'entrada' };
  try {
    const validos = validar(definicao.inputSchema, args ?? {});
    /** @type {string[]} */
    const observacoes = [];
    /** @type {ClienteComexstat} */
    const cliente = {
      obter: (caminho, opcoes) => contexto.cliente.obter(caminho, {
        ...opcoes,
        aoUsarCopia: (armazenadaEm) => {
          opcoes?.aoUsarCopia?.(armazenadaEm);
          observacoes.push(`O serviço do Comex Stat não respondeu com sucesso à requisição ${caminho}. Esta parte da resposta usa a cópia armazenada em ${armazenadaEm} (UTC).`);
        },
      }),
    };
    const executor = executores[/** @type {NomeFerramenta} */ (nome)];
    const resultado = await executor(validos, { ...contexto, cliente });
    if (observacoes.length) {
      resultado.procedencia ??= {};
      resultado.procedencia.observacoes = [...(resultado.procedencia.observacoes ?? []), ...observacoes];
    }
    return { resultado };
  } catch (erro) {
    if (erro instanceof ErroEntrada) return { erro: erro.message, tipo: 'entrada' };
    if (erro instanceof ErroFonte) return { erro: erro.message, tipo: 'fonte' };
    throw erro;
  }
}
