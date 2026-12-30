// Gera openapi.json a partir de ferramentas.json: a API REST e o MCP usam as mesmas definições, de entrada
// (inputSchema) e de saída (outputSchema).
// Uso: npm run openapi
import { readFileSync, writeFileSync } from 'node:fs';

/** @typedef {import('../src/tipos.js').DefinicaoFerramenta} DefinicaoFerramenta */

/** @type {DefinicaoFerramenta[]} */
const ferramentas = JSON.parse(readFileSync(new URL('../ferramentas.json', import.meta.url), 'utf8'));
/** @type {Map<string, DefinicaoFerramenta>} */
const mapa = new Map(ferramentas.map((t) => [t.name, t]));
/**
 * @param {string} nome
 * @returns {DefinicaoFerramenta}
 */
const obterFerramenta = (nome) => {
  const item = mapa.get(nome);
  if (!item) throw new Error(`Ferramenta ausente em ferramentas.json: ${nome}`);
  return item;
};
const f = {
  atualizacao: obterFerramenta('atualizacao'),
  buscar_produto: obterFerramenta('buscar_produto'),
  buscar_pais: obterFerramenta('buscar_pais'),
  consultar_comercio: obterFerramenta('consultar_comercio'),
  consultar_municipios: obterFerramenta('consultar_municipios'),
};
// As duas consultas devolvem o mesmo formato; o OpenAPI o descreve uma vez só, em Resultado.
if (JSON.stringify(f.consultar_comercio.outputSchema) !== JSON.stringify(f.consultar_municipios.outputSchema)) {
  throw new Error('consultar_comercio e consultar_municipios devem ter o mesmo outputSchema em ferramentas.json');
}
/** @param {string} n */
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
/**
 * @param {Record<string, unknown>} schema
 * @param {string} descricao
 */
const ok = (schema, descricao) => ({ description: descricao, content: { 'application/json': { schema } } });
const erros = { 400: { $ref: '#/components/responses/EntradaInvalida' }, 502: { $ref: '#/components/responses/FonteIndisponivel' } };
/** @param {DefinicaoFerramenta} t */
const texto = (t) => {
  const propTexto = t.inputSchema.properties?.texto;
  if (!propTexto) throw new Error(`Propriedade "texto" ausente em ${t.name}`);
  return { name: 'texto', in: 'query', required: true, schema: propTexto, description: propTexto.description };
};

const spec = {
  openapi: '3.1.0',
  info: {
    title: 'comexstat @ transformAI.app.br',
    version: '0.2.0',
    summary: 'Estatísticas de comércio exterior do Brasil, com a procedência de cada resposta.',
    description:
      'Consulta a API pública do Comex Stat, traduz códigos do padrão IBGE para os próprios do Comex Stat e devolve, junto com os dados, a consulta exata feita à fonte e a data de atualização. As mesmas operações existem como ferramentas MCP em https://transformai.app.br/mcp/comexstat. A fonte é o MDIC, sem vínculo com a transformAI.',
    contact: { name: 'transformAI', url: 'https://transformai.app.br/' },
    license: { name: 'Apache-2.0 (código); dados de origem do MDIC', identifier: 'Apache-2.0' },
  },
  externalDocs: { description: 'Especificação TAI-BP-002', url: 'https://transformai.app.br/blueprints/comercio-exterior-comexstat' },
  servers: [{ url: 'https://transformai.app.br/api/v1/comexstat' }],
  tags: [{ name: 'Tabelas', description: 'Códigos de produtos, países e blocos.' }, { name: 'Consultas', description: 'Exportações e importações com procedência.' }],
  paths: {
    '/atualizacao': { get: { tags: ['Tabelas'], operationId: 'atualizacao', summary: f.atualizacao.title, description: f.atualizacao.description, responses: { 200: ok(ref('Atualizacao'), 'Datas de atualização'), 502: erros[502] } } },
    '/produtos': { get: { tags: ['Tabelas'], operationId: 'buscarProduto', summary: f.buscar_produto.title, description: f.buscar_produto.description, parameters: [texto(f.buscar_produto), { name: 'detalhe', in: 'query', required: false, schema: f.buscar_produto.inputSchema.properties?.detalhe }], responses: { 200: ok(ref('Produtos'), 'Produtos encontrados'), ...erros } } },
    '/paises': { get: { tags: ['Tabelas'], operationId: 'buscarPais', summary: f.buscar_pais.title, description: f.buscar_pais.description, parameters: [texto(f.buscar_pais)], responses: { 200: ok(ref('Paises'), 'Países e blocos encontrados'), ...erros } } },
    '/comercio': { post: { tags: ['Consultas'], operationId: 'consultarComercio', summary: f.consultar_comercio.title, description: f.consultar_comercio.description,
      requestBody: { required: true, content: { 'application/json': { schema: f.consultar_comercio.inputSchema, examples: { cafe_mg: { summary: 'Café (SH4 0901) exportado por MG em 2025, por país', value: { fluxo: 'exportacao', de: '2025-01', ate: '2025-12', uf: ['MG'], sh4: ['0901'], detalhar_por: ['pais'] } } } } } },
      responses: { 200: ok(ref('Resultado'), 'Linhas, totais e procedência'), ...erros } } },
    '/municipios': { post: { tags: ['Consultas'], operationId: 'consultarMunicipios', summary: f.consultar_municipios.title, description: f.consultar_municipios.description,
      requestBody: { required: true, content: { 'application/json': { schema: f.consultar_municipios.inputSchema, examples: { cafe_mg_municipios: { summary: 'Café exportado por município de MG em 2025', value: { fluxo: 'exportacao', de: '2025-01', ate: '2025-12', uf: ['MG'], sh4: ['0901'], detalhar_por: ['municipio'] } } } } } },
      responses: { 200: ok(ref('Resultado'), 'Linhas, totais e procedência'), ...erros } } },
    '/openapi.json': { get: { tags: ['Tabelas'], operationId: 'openapi', summary: 'Esta descrição', responses: { 200: ok({ type: 'object' }, 'OpenAPI 3.1') } } },
  },
  components: {
    responses: {
      EntradaInvalida: ok(ref('Erro'), 'Parâmetro inválido'),
      FonteIndisponivel: ok(ref('Erro'), 'O Comex Stat não respondeu ou recusou a consulta'),
    },
    schemas: {
      Erro: { type: 'object', required: ['erro'], properties: { erro: { type: 'string' } } },
      Atualizacao: f.atualizacao.outputSchema,
      Produtos: f.buscar_produto.outputSchema,
      Paises: f.buscar_pais.outputSchema,
      Resultado: f.consultar_comercio.outputSchema,
    },
  },
};
writeFileSync(new URL('../openapi.json', import.meta.url), `${JSON.stringify(spec, null, 2)}\n`);
console.log('openapi.json gerado:', Object.keys(spec.paths).length, 'caminhos');
