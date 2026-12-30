// Tipos TypeScript estritos compartilhados pelo Worker (MCP + REST) e scripts do projeto.

export interface CacheComexstat {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

declare global {
  interface CacheStorage {
    readonly default?: CacheComexstat;
  }
}

export type TipoEsquemaJson = 'object' | 'array' | 'string' | 'boolean' | 'integer' | 'number';

export interface EsquemaJson {
  type?: TipoEsquemaJson | string | readonly string[];
  properties?: Record<string, EsquemaJson | undefined>;
  required?: readonly string[];
  additionalProperties?: boolean | EsquemaJson;
  items?: EsquemaJson;
  minItems?: number;
  maxItems?: number;
  enum?: readonly string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
}

export interface DefinicaoFerramenta {
  name: string;
  title: string;
  description: string;
  inputSchema: EsquemaJson;
  annotations?: {
    readOnlyHint?: boolean;
    openWorldHint?: boolean;
  };
}

export type SiglaUf =
  | 'AC' | 'AL' | 'AP' | 'AM' | 'BA' | 'CE' | 'DF' | 'ES' | 'GO'
  | 'MA' | 'MT' | 'MS' | 'MG' | 'PA' | 'PB' | 'PR' | 'PE' | 'PI'
  | 'RJ' | 'RN' | 'RS' | 'RO' | 'RR' | 'SC' | 'SP' | 'SE' | 'TO';

export interface InfoUf {
  readonly ibge: string;
  readonly comex: string;
  readonly nome: string;
}

export interface OpcoesObter {
  corpo?: object | null;
  chaveCache?: string | object | null;
  ttl?: number;
  aoUsarCopia?: (armazenadaEm: string) => void;
  aoObter?: (instante: string) => void;
}

export interface ClienteComexstat {
  obter<T = unknown>(caminho: string, opcoes?: OpcoesObter): Promise<T>;
}

export interface DependenciasCliente {
  fetch?: typeof fetch;
  cache?: CacheComexstat | null;
}

export interface ContextoWorker {
  cliente: ClienteComexstat;
}

export interface DependenciasApp {
  cliente?: ClienteComexstat;
}

export interface AppComexstat {
  fetch(req: Request): Promise<Response>;
}

export type FluxoEntrada = 'exportacao' | 'importacao';
export type MetricaEntrada = 'fob' | 'kg' | 'quantidade' | 'frete' | 'seguro' | 'cif';
export type MetricaMunicipio = 'fob' | 'kg';
export type DetalheGeral = 'ncm' | 'sh6' | 'sh4' | 'sh2' | 'pais' | 'bloco' | 'uf' | 'via' | 'urf';
export type DetalheMunicipio = 'municipio' | 'sh4' | 'sh2' | 'pais' | 'bloco' | 'uf';
export type DetalheModo = 'resumo' | 'completo';
export type CampoNumerico = 'fob_usd' | 'kg' | 'quantidade' | 'frete_usd' | 'seguro_usd' | 'cif_usd';
export type NomeFerramenta =
  | 'atualizacao'
  | 'buscar_produto'
  | 'buscar_pais'
  | 'consultar_comercio'
  | 'consultar_municipios';

export interface ArgsBuscarProduto {
  texto: string;
  detalhe?: DetalheModo;
}

export interface ArgsBuscarPais {
  texto: string;
}

export interface ArgsConsultaBase {
  fluxo: FluxoEntrada;
  de: string;
  ate: string;
  por_mes?: boolean;
  metricas?: MetricaEntrada[];
  limite?: number;
  detalhe?: DetalheModo;
}

export interface ArgsConsultarComercio extends ArgsConsultaBase {
  ncm?: string[];
  sh6?: string[];
  sh4?: string[];
  sh2?: string[];
  pais?: string[];
  bloco?: string[];
  uf?: string[];
  via?: string[];
  detalhar_por?: DetalheGeral[];
}

export interface ArgsConsultarMunicipios extends ArgsConsultaBase {
  municipio_ibge?: string[];
  uf?: string[];
  sh4?: string[];
  sh2?: string[];
  pais?: string[];
  detalhar_por?: DetalheMunicipio[];
  metricas?: MetricaMunicipio[];
}

export interface FiltroApiMdic {
  filter: string;
  values: string[];
}

export interface CorpoConsultaMdic {
  flow: 'export' | 'import';
  monthDetail: boolean;
  period: { from: string; to: string };
  filters: FiltroApiMdic[];
  details: string[];
  metrics: string[];
}

export interface AtualizacaoBase {
  atualizado_em: string;
  ultimo_mes: string;
}

export interface TraducaoProcedencia {
  campo: string;
  de: string;
  para: string;
}

export interface Procedencia {
  fonte?: string;
  consulta?: { endpoint: string; corpo: CorpoConsultaMdic };
  dados_atualizados_em?: string;
  ultimo_mes_disponivel?: string;
  consultado_em?: string;
  traducoes?: TraducaoProcedencia[];
  observacoes?: string[];
  como_refazer?: string;
  especificacao?: string;
}

export interface LinhaNormalizada {
  [chave: string]: string | number | null | undefined;
  ano?: string;
  mes?: string;
  pais?: string;
  uf?: string;
  municipio?: string;
  municipio_ibge?: string | null;
  fob_usd?: number;
  kg?: number;
  quantidade?: number;
  frete_usd?: number;
  seguro_usd?: number;
  cif_usd?: number;
}

export type TotaisNumericos = Partial<Record<CampoNumerico, number>>;

export interface ResumoOutros extends TotaisNumericos {
  categorias: number;
  linhas: number;
}

export interface ResultadoResumo {
  total_linhas: number;
  categorias: number;
  totais: TotaisNumericos;
  linhas: LinhaNormalizada[];
  truncado: boolean;
  outros?: ResumoOutros;
  aviso?: string;
}

export interface ResultadoComProcedencia {
  procedencia?: Procedencia;
  [chave: string]: unknown;
}

export type ResultadoExecucao =
  | { resultado: ResultadoComProcedencia; erro?: undefined; tipo?: undefined }
  | { resultado?: undefined; erro: string; tipo: 'entrada' | 'fonte' };

export interface RespostaDatasMdic {
  success?: boolean;
  message?: string;
  data: {
    updated: string;
    year: string | number;
    monthNumber: string | number;
  };
}

export interface RespostaListaMdic<T> {
  success?: boolean;
  message?: string;
  data: {
    list: T[];
    /** Total de resultados da busca, além da página devolvida (tabelas NCM e SH). */
    count?: number;
  };
}

export interface RespostaCidadesMdic {
  success?: boolean;
  message?: string;
  data: Array<{ id: string; text: string }>;
}

export interface ItemNcmMdic {
  coNcm: string;
  noNCM: string;
  unit: string;
}

export interface ItemShMdic {
  subHeadingCode: string;
  subHeading: string;
  headingCode: string;
  heading: string;
  chapterCode: string;
  chapter: string;
}

export interface ItemTabelaIdTextoMdic {
  id: string;
  text: string;
}

export type LinhaBrutaMdic = Record<string, string | number | null | undefined>;
