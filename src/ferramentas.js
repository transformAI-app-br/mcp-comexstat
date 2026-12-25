// As cinco ferramentas: traduzem os parâmetros para a API oficial, normalizam a resposta e anotam a procedência.
import definicoes from '../ferramentas.json' with { type: 'json' };
import { API, ErroFonte } from './comexstat.js';
import { ErroEntrada, UF, municipioComexParaIbge, municipioIbgeParaComex, ufParaComex } from './codigos.js';
import { validar } from './validacao.js';

export { definicoes };

const FONTE = 'Comex Stat, Ministério do Desenvolvimento, Indústria, Comércio e Serviços (MDIC)';
const DOCUMENTACAO = `${API}/docs`;
const ESPECIFICACAO = 'https://transformai.app.br/blueprints/comercio-exterior-comexstat';
const MAX_LINHAS = 500;
// Descoberta progressiva: por padrão, as maiores categorias e o restante somado; detalhe "completo" traz tudo.
const LIMITE_RESUMO = 10;
const completo = (args) => args.detalhe === 'completo';
const TEMPO = new Set(['ano', 'mes']);

const FLUXO = { exportacao: 'export', importacao: 'import' };
const METRICA = { fob: 'metricFOB', kg: 'metricKG', quantidade: 'metricStatistic', frete: 'metricFreight', seguro: 'metricInsurance', cif: 'metricCIF' };
const SO_IMPORTACAO = ['frete', 'seguro', 'cif'];
const DETALHE_GERAL = { ncm: 'ncm', sh6: 'subHeading', sh4: 'heading', sh2: 'chapter', pais: 'country', bloco: 'economicBlock', uf: 'state', via: 'via', urf: 'urf' };
const DETALHE_MUNICIPIO = { municipio: 'city', sh4: 'heading', sh2: 'chapter', pais: 'country', bloco: 'economicBlock', uf: 'state' };

// Nomes dos campos da resposta oficial → nomes estáveis desta interface.
const CAMPO = {
  year: 'ano', monthNumber: 'mes', country: 'pais', economicBlock: 'bloco', state: 'uf', via: 'via', urf: 'urf',
  coNcm: 'ncm', ncm: 'ncm_descricao', subHeadingCode: 'sh6', subHeading: 'sh6_descricao', headingCode: 'sh4', heading: 'sh4_descricao',
  chapterCode: 'sh2', chapter: 'sh2_descricao', noMunMinsgUf: 'municipio',
  metricFOB: 'fob_usd', metricKG: 'kg', metricStatistic: 'quantidade', metricFreight: 'frete_usd', metricInsurance: 'seguro_usd', metricCIF: 'cif_usd',
};
const NUMERICOS = new Set(['fob_usd', 'kg', 'quantidade', 'frete_usd', 'seguro_usd', 'cif_usd']);
const ROTULO_METRICA = {
  fob_usd: 'US$ FOB',
  kg: 'kg',
  quantidade: 'quantidade',
  frete_usd: 'US$ frete',
  seguro_usd: 'US$ seguro',
  cif_usd: 'US$ CIF',
};

function normalizarLinha(linha) {
  const saida = {};
  for (const [k, v] of Object.entries(linha)) {
    const nome = CAMPO[k] ?? k;
    saida[nome] = NUMERICOS.has(nome) ? Number(v) : v;
  }
  return saida;
}

function somar(linhas) {
  const totais = {};
  for (const campo of NUMERICOS) {
    if (linhas.some((l) => l[campo] !== undefined)) totais[campo] = linhas.reduce((s, l) => s + (l[campo] ?? 0), 0);
  }
  return totais;
}

function chaveCategoria(linha) {
  return JSON.stringify(Object.entries(linha).filter(([k]) => !TEMPO.has(k) && !NUMERICOS.has(k)));
}

function campoOrdenacao(linhas, args) {
  const candidatas = args.metricas?.length
    ? args.metricas.map((m) => CAMPO[METRICA[m]])
    : ['fob_usd', 'kg'];
  if (candidatas.includes('fob_usd') && linhas.some((l) => l.fob_usd !== undefined)) return 'fob_usd';
  return candidatas.find((c) => linhas.some((l) => l[c] !== undefined))
    ?? [...NUMERICOS].find((c) => linhas.some((l) => l[c] !== undefined))
    ?? 'fob_usd';
}

// Categoria = tudo o que não é tempo nem métrica (país, produto, município...). As categorias vêm da maior para
// a menor em US$ FOB (ou na primeira métrica presente) no período; dentro de cada uma, as linhas em ordem cronológica.
function resumir(linhas, args) {
  const campoOrdem = campoOrdenacao(linhas, args);
  const rotulo = ROTULO_METRICA[campoOrdem] ?? campoOrdem;
  const categorias = new Map();
  for (const l of linhas) {
    const chave = chaveCategoria(l);
    const c = categorias.get(chave) ?? { valor: 0, linhas: [] };
    c.valor += l[campoOrdem] ?? 0;
    c.linhas.push(l);
    categorias.set(chave, c);
  }
  const ordem = [...categorias.values()].sort((a, b) => b.valor - a.valor);
  const cronologica = (a, b) => String(a.ano ?? '').localeCompare(String(b.ano ?? '')) || Number(a.mes ?? 0) - Number(b.mes ?? 0);
  const n = completo(args) ? ordem.length : (args.limite ?? LIMITE_RESUMO);
  const mostradas = ordem.slice(0, n).flatMap((c) => c.linhas.sort(cronologica));
  const exibidas = mostradas.slice(0, MAX_LINHAS);
  const cortadas = mostradas.slice(MAX_LINHAS);
  const resto = ordem.slice(n);
  const omitidas = [...cortadas, ...resto.flatMap((c) => c.linhas)];
  const truncado = cortadas.length > 0;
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

const compararTexto = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const listaUnica = (valores) => [...new Set(valores)];
const listaCanonica = (valores) => listaUnica(valores).sort(compararTexto);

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

function conferirPeriodo({ de, ate }) {
  if (de > ate) throw new ErroEntrada(`O mês inicial (${de}) é depois do final (${ate}).`);
}

function metricasDe(args, permitidas) {
  const pedidas = args.metricas?.length ? listaUnica(args.metricas) : ['fob', 'kg'];
  for (const m of pedidas) {
    if (!permitidas.includes(m)) throw new ErroEntrada(`Métrica "${m}" não existe nesta consulta.`);
    if (SO_IMPORTACAO.includes(m) && args.fluxo !== 'importacao') throw new ErroEntrada(`A métrica "${m}" só existe na importação.`);
  }
  return pedidas.map((m) => METRICA[m]);
}

async function atualizacaoDe(cliente, base) {
  const r = await cliente.obter(`/${base}/dates/updated?language=pt`, { ttl: 3600 });
  return { atualizado_em: r.data.updated, ultimo_mes: `${r.data.year}-${String(r.data.monthNumber).padStart(2, '0')}` };
}

// A consulta exata à API oficial vai sempre (é o que permite refazer o número); o resto, só no completo.
function procedencia({ caminho, corpo, atualizacao, consultadoEm, traducoes = [], observacoes = [] }, args) {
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

function filtrosUf(siglas, traducoes) {
  return listaUnica(siglas.map((s) => s.toUpperCase())).map((sigla) => {
    const comex = ufParaComex(sigla);
    traducoes.push({ campo: 'uf', de: `${sigla} (IBGE ${UF[sigla].ibge})`, para: `state ${comex} (código do Comex Stat)` });
    return comex;
  });
}

async function cidadesPorNome(cliente) {
  const r = await cliente.obter('/tables/cities?language=pt&page=1&perPage=10000', { ttl: 24 * 3600 });
  return new Map(r.data.map((c) => [c.text, municipioComexParaIbge(c.id)]));
}

const executores = {
  async atualizacao(_args, { cliente }) {
    const [geral, municipios] = await Promise.all([atualizacaoDe(cliente, 'general'), atualizacaoDe(cliente, 'cities')]);
    return { dados_gerais: geral, dados_por_municipio: municipios, fonte: FONTE, documentacao: DOCUMENTACAO };
  },

  async buscar_produto(args, { cliente }) {
    const { texto } = args;
    const limite = completo(args) ? 30 : LIMITE_RESUMO;
    const q = encodeURIComponent(texto);
    const [ncm, sh] = await Promise.all([
      cliente.obter(`/tables/ncm?language=pt&search=${q}&page=1&perPage=30`, { ttl: 7 * 24 * 3600 }),
      cliente.obter(`/tables/hs?language=pt&search=${q}&page=1&perPage=30`, { ttl: 7 * 24 * 3600 }),
    ]);
    const sh4 = new Map();
    const sh2 = new Map();
    for (const l of sh.data.list) {
      sh4.set(l.headingCode, l.heading);
      sh2.set(l.chapterCode, l.chapter);
    }
    const cortado = ncm.data.list.length > limite || sh.data.list.length > limite;
    return {
      ncm: ncm.data.list.slice(0, limite).map((l) => ({ ncm: l.coNcm, descricao: l.noNCM, unidade: l.unit })),
      sh6: sh.data.list.slice(0, limite).map((l) => ({ sh6: l.subHeadingCode, descricao: l.subHeading })),
      ...(cortado ? { aviso: `Mostrando até ${limite} códigos por nível. Refine o texto ou peça detalhe "completo".` } : {}),
      sh4: [...sh4].map(([codigo, descricao]) => ({ sh4: codigo, descricao })),
      sh2: [...sh2].map(([codigo, descricao]) => ({ sh2: codigo, descricao })),
      fonte: `${FONTE}, tabelas NCM e SH`,
    };
  },

  async buscar_pais({ texto }, { cliente }) {
    const [paises, blocos] = await Promise.all([
      cliente.obter(`/tables/countries?language=pt&search=${encodeURIComponent(texto)}`, { ttl: 7 * 24 * 3600 }),
      cliente.obter('/tables/economic-blocks?language=pt', { ttl: 7 * 24 * 3600 }),
    ]);
    const alvo = texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const casa = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(alvo);
    return {
      paises: paises.data.list.map((p) => ({ pais: p.id, nome: p.text })),
      blocos: blocos.data.list.filter((b) => casa(b.text)).map((b) => ({ bloco: b.id, nome: b.text })),
      fonte: `${FONTE}, tabelas de países e blocos`,
    };
  },

  async consultar_comercio(args, { cliente }) {
    conferirPeriodo(args);
    const traducoes = [];
    const filtros = [];
    const adiciona = (filter, values) => values?.length && filtros.push({ filter, values: listaUnica(values) });
    adiciona('ncm', args.ncm);
    adiciona('subHeading', args.sh6);
    adiciona('heading', args.sh4);
    adiciona('chapter', args.sh2);
    adiciona('country', args.pais);
    adiciona('economicBlock', args.bloco);
    if (args.uf?.length) adiciona('state', filtrosUf(args.uf, traducoes));
    adiciona('via', args.via);

    const corpo = {
      flow: FLUXO[args.fluxo],
      monthDetail: Boolean(args.por_mes),
      period: { from: args.de, to: args.ate },
      filters: filtros,
      details: listaUnica(args.detalhar_por ?? []).map((d) => DETALHE_GERAL[d]),
      metrics: metricasDe(args, Object.keys(METRICA)),
    };
    const caminho = '/general?language=pt';
    const atualizacao = await atualizacaoDe(cliente, 'general');
    let consultadoEm;
    const r = await cliente.obter(caminho, {
      corpo,
      chaveCache: chaveConsulta(corpo, atualizacao),
      aoObter: (instante) => { consultadoEm = instante; },
    });
    const observacoes = ['Valores em dólares americanos (US$), sem correção pela inflação.'];
    if (args.uf?.length) observacoes.push('UF do produto: de origem na exportação e de destino na importação.');
    return { ...resumir(r.data.list.map(normalizarLinha), args), procedencia: procedencia({ caminho, corpo, atualizacao, consultadoEm, traducoes, observacoes }, args) };
  },

  async consultar_municipios(args, { cliente }) {
    conferirPeriodo(args);
    const traducoes = [];
    const filtros = [];
    const adiciona = (filter, values) => values?.length && filtros.push({ filter, values: listaUnica(values) });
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

    const corpo = {
      flow: FLUXO[args.fluxo],
      monthDetail: Boolean(args.por_mes),
      period: { from: args.de, to: args.ate },
      filters: filtros,
      details: listaUnica(args.detalhar_por ?? []).map((d) => DETALHE_MUNICIPIO[d]),
      metrics: metricasDe(args, ['fob', 'kg']),
    };
    const caminho = '/cities?language=pt';
    const [atualizacao, cidades] = await Promise.all([
      atualizacaoDe(cliente, 'cities'),
      (args.detalhar_por ?? []).includes('municipio') ? cidadesPorNome(cliente) : null,
    ]);
    let consultadoEm;
    const r = await cliente.obter(caminho, {
      corpo,
      chaveCache: chaveConsulta(corpo, atualizacao),
      aoObter: (instante) => { consultadoEm = instante; },
    });
    const linhas = r.data.list.map((l) => {
      const n = normalizarLinha(l);
      if (cidades && n.municipio) n.municipio_ibge = cidades.get(n.municipio) ?? null;
      return n;
    });
    const observacoes = [
      'O município é o do declarante da operação, não necessariamente o do produtor ou do comprador.',
      'Valores em dólares americanos (US$), sem correção pela inflação.',
    ];
    return { ...resumir(linhas, args), procedencia: procedencia({ caminho, corpo, atualizacao, consultadoEm, traducoes, observacoes }, args) };
  },
};

/** Executa uma ferramenta. Erros de entrada e da fonte viram resultado com isError, não exceção. */
export async function executar(nome, args, contexto) {
  const definicao = definicoes.find((d) => d.name === nome);
  if (!definicao) return { erro: `Ferramenta desconhecida: ${nome}.`, tipo: 'entrada' };
  try {
    const validos = validar(definicao.inputSchema, args ?? {});
    const observacoes = [];
    const cliente = { obter: (caminho, opcoes) => contexto.cliente.obter(caminho, {
      ...opcoes,
      aoUsarCopia: (armazenadaEm) => {
        opcoes?.aoUsarCopia?.(armazenadaEm);
        observacoes.push(`O serviço do Comex Stat não respondeu com sucesso à requisição ${caminho}. Esta parte da resposta usa a cópia armazenada em ${armazenadaEm} (UTC).`);
      },
    }) };
    const resultado = await executores[nome](validos, { ...contexto, cliente });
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
