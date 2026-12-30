# Atlas Técnico e Changelog · transformai-mcp-comexstat

Base Git: `origin/main` (`2b17938485cdabb8b03fb51e4183cbda83574ba8`) · Versão: `0.2.0` · Card Kanban: #2027 · Esquema: `transformai.atlas.v1`

## 1. Visão geral, arquitetura e invariantes

Cloudflare Worker ESM sem banco de dados nem segredos que expõe as estatísticas oficiais de comércio exterior do Brasil (Comex Stat / MDIC) em MCP Streamable HTTP (/mcp/comexstat) e API REST (/api/v1/comexstat), com tradução de códigos IBGE, descoberta progressiva, cache de contingência de 30 dias e procedência em cada resposta.

### Consumidores registrados

- **Agente do Agro (transformai-agente, produto cafe / ChatCafe via fila:FILA)**: Consome https://transformai.app.br/mcp/comexstat via variável MCP_COMEXSTAT_URL configurada em transformai-agente (wrangler.jsonc, linha 11) e declarada na lista de fontes do produto cafe (src/produtos/cafe/index.js, linha 20; orientação de uso em src/produtos/cafe/prompt.js, linha 48).
- **Landing (transformai.app.br, repositório Landing-page-transformai)**: Consome GET /api/v1/comexstat/openapi.json na página pública /api/ (arquivo api/index.html) e publica a especificação TAI-BP-002 em /blueprints/comercio-exterior-comexstat. (`README.md:14` (`TAI-BP-002`), `src/ferramentas.js:43` (`const ESPECIFICACAO =`), `openapi.json:19` (`comercio-exterior-comexstat`))
- **Painel (transformai-painel)**: Registra a aplicação comexstat (Comércio Exterior) no Changelog da plataforma (arquivo src/changelog.js, linha 14).
- **Clientes MCP e HTTP externos (serviço público sem autenticação)**: Anunciado no manifesto de registro oficial MCP como br.app.transformai/comexstat sob transporte streamable-http em https://transformai.app.br/mcp/comexstat, acessível por clientes MCP (como Claude e ChatGPT) e clientes REST. (`server.json:2` (`"name": "br.app.transformai/comexstat"`), `server.json:13` (`"streamable-http"`), `README.md:3` (`Claude, ChatGPT`), `README.md:11` (`/mcp/comexstat`), `README.md:12` (`/api/v1/comexstat`))

### Arquitetura

- Entrada única em src/index.js roteia /mcp/comexstat para o servidor JSON-RPC 2.0 sem estado (src/mcp.js) e /api/v1/comexstat/* para a API REST (src/rest.js).
- Ambos os protocolos chamam executar() em src/ferramentas.js, usando ferramentas.json como fonte única de definições e esquemas.
- src/validacao.js valida os argumentos contra o JSON Schema (incluindo integer/number com faixas e proteção contra chaves herdadas de protótipo via Object.hasOwn) antes de chamar a API oficial, convertendo erros de entrada em isError no MCP ou HTTP 400 na REST.
- src/codigos.js traduz siglas de UF e códigos IBGE de município de 7 dígitos para a numeração própria do Comex Stat e converte códigos de município de volta ao padrão IBGE.
- src/comexstat.js encapsula o acesso HTTPS à API pública do MDIC com chave SHA-256 prefixada em v2 em caches.default, TTLs por tipo de consulta, retenção de cópia de contingência por 30 dias e proteção contra cabeçalho de data ausente/corrompido.
- scripts/gerar-openapi.mjs gera openapi.json (OpenAPI 3.1.0) a partir de ferramentas.json; o Worker importa openapi.json estaticamente em src/rest.js.
- tsconfig.json e src/tipos.d.ts aplicam checagem estática TypeScript estrita (allowJs/checkJs/noEmit via npm run typecheck) sobre src/ e scripts/ sem alterar o runtime JS do Worker.

### Mecanismos principais

- **Traduções IBGE <-> Comex Stat**: A API do Comex Stat usa numeração própria em 13 das 27 UFs (BA, DF, ES, GO, MT, MS, MG, PR, RJ, RS, SC, SP, SE) e troca o prefixo de 2 dígitos nos municípios de GO (52<->53), MS (50<->52), SP (35<->34) e DF (53<->54). 5.568 municípios da tabela do Comex Stat; 3 municípios novos do IBGE (Aroeiras do Itaim/PI, Figueirão/MS, Boa Esperança do Norte/MT) não constam na tabela oficial. (`src/codigos.js:9` (`export const UF = {`), `src/codigos.js:42` (`const PREFIXO_IBGE_PARA_COMEX =`), `src/codigos.js:50` (`export function obterUf(`), `src/codigos.js:60` (`export function ufParaComex(`), `src/codigos.js:68` (`export function municipioIbgeParaComex(`), `src/codigos.js:79` (`export function municipioComexParaIbge(`), `README.md:95` (`três municípios do IBGE`)).
- **Descoberta progressiva**: Consultas comerciais retornam por padrão (detalhe="resumo") os totais integrais, as 10 maiores categorias ordenadas em US$ FOB (ou na primeira métrica presente quando fob não é pedido) ou por args.limite, com série cronológica interna e o restante consolidado em "outros". Com detalhe="completo", retorna todas as categorias até o teto de 500 linhas e inclui como_refazer e especificacao na procedência; se houver truncamento acima de 500 linhas, as linhas cortadas também são contabilizadas em "outros" com aviso explícito, preservando linhas + outros === totais. Em buscar_produto, limita NCM e SH6 a 10 itens no resumo e 30 no completo. (`src/ferramentas.js:44` (`const MAX_LINHAS = 500`), `src/ferramentas.js:46` (`const LIMITE_RESUMO = 10`), `src/ferramentas.js:167` (`function resumir(`), `src/ferramentas.js:305` (`function procedencia(`), `src/ferramentas.js:349` (`async buscar_produto(`)).
- **Cache e cópia de contingência de 30 dias**: Respostas da API do MDIC são gravadas em caches.default sob chave SHA-256 prefixada em v2 (com suporte a chaveCache canônica amarrada à edição do MDIC) com max-age de 30 dias (2.592.000 s) e cabeçalho X-Comexstat-Armazenada-Em (ISO UTC). Enquanto a idade for menor que o TTL de frescor (6 h consultas, 1 h datas de atualização, 24 h tabela de municípios, 7 dias demais tabelas), devolve do cache sem rede. Após o TTL, consulta o MDIC com timeout de 15 s quando existe cópia válida; em erro de rede, HTTP não-2xx ou timeout (exceto SyntaxError com resposta HTTP 2xx), devolve a cópia de até 30 dias e registra aviso em procedencia.observacoes. Datas ausentes ou corrompidas no cabeçalho são protegidas (Date.parse inválido resulta em idade Infinity e força reconsulta na fonte). Entradas gravadas antes do PR #4, sem X-Comexstat-Armazenada-Em (armazenadaEm === null), são servidas enquanto permanecerem no cache do Cloudflare; entradas com cabeçalho de data inválido são ignoradas como vencidas. (`src/comexstat.js:4` (`const RETENCAO =`), `src/comexstat.js:5` (`const TEMPO_LIMITE =`), `src/comexstat.js:6` (`const CABECALHO_DATA =`), `src/comexstat.js:7` (`const VERSAO_CACHE = 'v2'`), `src/comexstat.js:40` (`export function criarCliente(`), `src/ferramentas.js:527` (`aoUsarCopia:`)).
- **Contrato de procedência**: consultar_comercio e consultar_municipios sempre devolvem procedencia com fonte, consulta ({ endpoint, corpo } exatos enviados ao MDIC), dados_atualizados_em, ultimo_mes_disponivel, consultado_em (UTC), observacoes e traducoes (omitido no resumo se vazio; sempre presente no completo junto com como_refazer e especificacao). Qualquer ferramenta que usar cópia vencida recebe aviso detalhado (caminho e data UTC da cópia) em procedencia.observacoes. (`src/ferramentas.js:305` (`function procedencia(`), `src/ferramentas.js:536` (`resultado.procedencia ??= {}`), `openapi.json:711` (`"Procedencia"`)).

### Invariantes do Worker

| ID | Invariante | Origem |
| --- | --- | --- |
| INV-01 | Todas as 5 ferramentas são somente leitura, rejeitam propriedades fora do schema (additionalProperties: false com Object.hasOwn contra chaves de protótipo) e validam inteiros/números quanto a finitude e faixas minimum/maximum. | `src/validacao.js:21` (`esquema.additionalProperties === false`) |
| INV-02 | Worker sem estado de sessão, sem banco de dados e sem segredos: toda requisição MCP POST é autossuficiente e GET não-HTML retorna HTTP 405. | `src/mcp.js:99` (`Este servidor MCP não abre stream; use POST.`) |
| INV-03 | Códigos UF e município IBGE são sempre traduzidos antes do envio ao MDIC; códigos de município retornados são convertidos de volta para IBGE e traduções efetivas vão para procedencia.traducoes. | `src/ferramentas.js:325` (`function filtrosUf(`) |
| INV-04 | Métricas frete, seguro e cif são recusadas antes de chamar o MDIC quando fluxo difere de importacao; intervalo com de > ate e, em consultar_comercio, quantidade sem ncm em detalhar_por também são recusados localmente. | `src/ferramentas.js:79` (`const SO_IMPORTACAO =`) |
| INV-05 | Os totais numéricos (totais) sempre somam o conjunto inteiro retornado pela fonte, independentemente de detalhe ser resumo ou completo. | `src/ferramentas.js:197` (`totais: somar(linhas)`) |
| INV-06 | A consulta exata feita ao MDIC (consulta.endpoint e consulta.corpo) acompanha todas as respostas comerciais nos modos resumo e completo. | `src/ferramentas.js:309` (`consulta: { endpoint:`) |
| INV-07 | Cópia de contingência só é entregue se tiver data válida e no máximo 30 dias (RETENCAO) e nunca mascara JSON corrompido em resposta HTTP 2xx (SyntaxError propaga erro). | `src/comexstat.js:79` (`if (resposta?.ok && erro instanceof SyntaxError) throw erro;`) |
| INV-08 | GET /api/v1/comexstat/openapi.json responde sempre com Cache-Control: private, no-cache (card #1130). | `src/rest.js:40` (`'Cache-Control': 'private, no-cache'`) |
| INV-09 | A lista de municípios (/tables/cities) não fica em variável global de módulo: passa pelo cliente com cache de 24 h para refletir cópia vencida em cada consulta. | `src/ferramentas.js:337` (`async function cidadesPorNome(`) |
| INV-10 | Base JS em src/ e scripts/ passa sob TypeScript estrito (strict, noImplicitAny, strictNullChecks, noUncheckedIndexedAccess, allowJs, checkJs, noEmit) via npm run typecheck sem alterar o runtime ESM do Worker. | `tsconfig.json:11` (`"strict": true`) |

### Observações factuais em HEAD

- Versão de contrato e User-Agent estão alinhados em 0.2.0 (package.json, server.json, openapi.json, src/mcp.js e src/comexstat.js), mas README.md ainda exibe "versão 0.1.0". (`README.md:15` · `versão 0.1.0`).

## 2. Mapa técnico de rotas, ferramentas, contratos, bindings e chamadas externas

### Pontos de entrada

| Ponto de entrada | Origem | Execução |
| --- | --- | --- |
| Cloudflare Worker (fetch default) | `src/index.js:28` (`export default criarApp();`) | `wrangler.jsonc main: src/index.js` |
| Fábrica testável criarApp(deps) | `src/index.js:15` (`export function criarApp(`) | `Importada em test/unidade.test.js e test/ao-vivo.test.js` |
| Verificação estática TypeScript (tsc --noEmit) | `package.json:9` (`"typecheck"`) | `npm run typecheck` |
| Gerador de especificação OpenAPI 3.1 | `scripts/gerar-openapi.mjs:42` (`const spec = {`) | `npm run openapi` |
| Suíte unitária sem rede | `package.json:11` (`"test"`) | `npm test` |
| Suíte ao vivo contra o MDIC | `package.json:12` (`"test:ao-vivo"`) | `npm run test:ao-vivo` |

### Rotas HTTP e MCP

| Rota | Protocolo | Origem | Contrato |
| --- | --- | --- | --- |
| `OPTIONS /mcp/comexstat (e /mcp/comexstat/)` | MCP / CORS | `src/mcp.js:95` (`if (req.method === 'OPTIONS')`) | Retorna HTTP 204 com cabeçalhos CORS (Allow-Origin *, métodos GET/POST/OPTIONS e cabeçalhos MCP). |
| `GET /mcp/comexstat (e /mcp/comexstat/)` | MCP Streamable HTTP | `src/mcp.js:96` (`if (req.method === 'GET')`) | Com Accept contendo text/html, retorna HTTP 302 para https://github.com/transformAI-app-br/mcp-comexstat; caso contrário, retorna HTTP 405 (Allow: POST, OPTIONS) porque não abre stream SSE. |
| `POST /mcp/comexstat (e /mcp/comexstat/)` | MCP Streamable HTTP (JSON-RPC 2.0) | `src/mcp.js:94` (`export async function tratarMcp(`) | Aceita objeto JSON-RPC 2.0 único (rejeita arrays com -32600 e JSON inválido com -32700). Métodos: initialize (versões 2025-11-25, 2025-06-18, 2025-03-26), ping, tools/list e tools/call (retorna content + structuredContent ou isError). Notificações (sem id) e respostas do cliente retornam 202; método desconhecido retorna -32601; erro não tratado retorna -32603. |
| `OPTIONS /api/v1/comexstat/*` | REST / CORS | `src/rest.js:37` (`if (req.method === 'OPTIONS')`) | Retorna HTTP 204 com os mesmos cabeçalhos CORS de src/mcp.js. |
| `GET /api/v1/comexstat (e /api/v1/comexstat/)` | REST | `src/rest.js:41` (`if (req.method === 'GET' && sub === '/')`) | Retorna HTTP 302 para https://transformai.app.br/api/#comexstat. |
| `GET /api/v1/comexstat/openapi.json` | REST / OpenAPI 3.1 | `src/rest.js:40` (`if (req.method === 'GET' && sub === '/openapi.json')`) | Retorna HTTP 200 com openapi.json e Cache-Control: private, no-cache. |
| `GET /api/v1/comexstat/atualizacao` | REST | `src/rest.js:14` (`'GET /atualizacao'`) | Executa a ferramenta atualizacao; retorna 200 com datas gerais/municipais ou 502 em erro da fonte. |
| `GET /api/v1/comexstat/produtos?texto=&detalhe=` | REST | `src/rest.js:15` (`'GET /produtos'`) | Executa buscar_produto usando query params texto e detalhe (opcional); retorna 200, 400 (entrada inválida) ou 502 (erro da fonte). |
| `GET /api/v1/comexstat/paises?texto=` | REST | `src/rest.js:16` (`'GET /paises'`) | Executa buscar_pais usando query param texto; retorna 200, 400 ou 502. |
| `POST /api/v1/comexstat/comercio` | REST | `src/rest.js:17` (`'POST /comercio'`) | Executa consultar_comercio com corpo JSON; retorna 200, 400 (JSON ou parâmetro inválido) ou 502 (erro da fonte). |
| `POST /api/v1/comexstat/municipios` | REST | `src/rest.js:18` (`'POST /municipios'`) | Executa consultar_municipios com corpo JSON; retorna 200, 400 ou 502. |
| `Demais caminhos no Worker ou subrotas desconhecidas sob /api/v1/comexstat` | HTTP | `src/index.js:23` (`return new Response('Não encontrado', { status: 404 });`) | Caminhos fora de /mcp/comexstat e /api/v1/comexstat recebem texto 404; rotas inexistentes sob /api/v1/comexstat recebem JSON { erro } com HTTP 404. |

### Inventário das 5 ferramentas

#### `atualizacao` (GET `/api/v1/comexstat/atualizacao`)

- **Título**: Última atualização
- **Origem**: contrato `ferramentas.json:3` (`"name": "atualizacao"`) · executor `src/ferramentas.js:344` (`async atualizacao(`) · REST `src/rest.js:14` (`'GET /atualizacao'`)
- **Flags**: somente leitura (`readOnlyHint: true`), mundo aberto (`openWorldHint: true`), `additionalProperties: false`
- **Chamadas MDIC**: GET /general/dates/updated?language=pt (TTL 1 h); GET /cities/dates/updated?language=pt (TTL 1 h)
- **Parâmetros**: nenhum.

#### `buscar_produto` (GET `/api/v1/comexstat/produtos`)

- **Título**: Buscar produto (NCM e SH)
- **Origem**: contrato `ferramentas.json:17` (`"name": "buscar_produto"`) · executor `src/ferramentas.js:349` (`async buscar_produto(`) · REST `src/rest.js:15` (`'GET /produtos'`)
- **Flags**: somente leitura (`readOnlyHint: true`), mundo aberto (`openWorldHint: true`), `additionalProperties: false`
- **Chamadas MDIC**: GET /tables/ncm?language=pt&search=<texto>&page=1&perPage=30 (TTL 7 d); GET /tables/hs?language=pt&search=<texto>&page=1&perPage=30 (TTL 7 d)
- **Parâmetros**:
  - `texto` (`string`, obrigatório, minLength=3, maxLength=80)
  - `detalhe` (`string`, opcional, enum=resumo/completo)

#### `buscar_pais` (GET `/api/v1/comexstat/paises`)

- **Título**: Buscar país ou bloco econômico
- **Origem**: contrato `ferramentas.json:49` (`"name": "buscar_pais"`) · executor `src/ferramentas.js:378` (`async buscar_pais(`) · REST `src/rest.js:16` (`'GET /paises'`)
- **Flags**: somente leitura (`readOnlyHint: true`), mundo aberto (`openWorldHint: true`), `additionalProperties: false`
- **Chamadas MDIC**: GET /tables/countries?language=pt (TTL 7 d); GET /tables/economic-blocks?language=pt (TTL 7 d)
- **Parâmetros**:
  - `texto` (`string`, obrigatório, minLength=2, maxLength=60)

#### `consultar_comercio` (POST `/api/v1/comexstat/comercio`)

- **Título**: Consultar exportações ou importações
- **Origem**: contrato `ferramentas.json:73` (`"name": "consultar_comercio"`) · executor `src/ferramentas.js:396` (`async consultar_comercio(`) · REST `src/rest.js:17` (`'POST /comercio'`)
- **Flags**: somente leitura (`readOnlyHint: true`), mundo aberto (`openWorldHint: true`), `additionalProperties: false`
- **Chamadas MDIC**: POST /general?language=pt (TTL 6 h); GET /general/dates/updated?language=pt (TTL 1 h)
- **Parâmetros**:
  - `fluxo` (`string`, obrigatório, enum=exportacao/importacao)
  - `de` (`string`, obrigatório, pattern=^(199[7-9]|20[0-9]{2})-(0[1-9]|1[0-2])$)
  - `ate` (`string`, obrigatório, pattern=^(199[7-9]|20[0-9]{2})-(0[1-9]|1[0-2])$)
  - `por_mes` (`boolean`, opcional)
  - `ncm` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{8}$)
  - `sh6` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{6}$)
  - `sh4` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{4}$)
  - `sh2` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{2}$)
  - `pais` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{1,3}$)
  - `bloco` (`array`, opcional, maxItems=20, item_type=string, item_pattern=^[0-9]{1,3}$)
  - `uf` (`array`, opcional, maxItems=27, item_type=string, item_pattern=^[A-Za-z]{2}$)
  - `via` (`array`, opcional, maxItems=20, item_type=string, item_pattern=^[0-9]{2}$)
  - `detalhar_por` (`array`, opcional, maxItems=3, item_type=string, item_enum=ncm/sh6/sh4/sh2/pais/bloco/uf/via/urf)
  - `metricas` (`array`, opcional, maxItems=6, item_type=string, item_enum=fob/kg/quantidade/frete/seguro/cif)
  - `limite` (`integer`, opcional, minimum=1, maximum=500)
  - `detalhe` (`string`, opcional, enum=resumo/completo)

#### `consultar_municipios` (POST `/api/v1/comexstat/municipios`)

- **Título**: Consultar por município
- **Origem**: contrato `ferramentas.json:232` (`"name": "consultar_municipios"`) · executor `src/ferramentas.js:446` (`async consultar_municipios(`) · REST `src/rest.js:18` (`'POST /municipios'`)
- **Flags**: somente leitura (`readOnlyHint: true`), mundo aberto (`openWorldHint: true`), `additionalProperties: false`
- **Chamadas MDIC**: POST /cities?language=pt (TTL 6 h); GET /cities/dates/updated?language=pt (TTL 1 h); GET /tables/cities?language=pt&page=1&perPage=10000 (TTL 24 h, somente se detalhar_por inclui municipio)
- **Parâmetros**:
  - `fluxo` (`string`, obrigatório, enum=exportacao/importacao)
  - `de` (`string`, obrigatório, pattern=^(199[7-9]|20[0-9]{2})-(0[1-9]|1[0-2])$)
  - `ate` (`string`, obrigatório, pattern=^(199[7-9]|20[0-9]{2})-(0[1-9]|1[0-2])$)
  - `por_mes` (`boolean`, opcional)
  - `municipio_ibge` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{7}$)
  - `uf` (`array`, opcional, maxItems=27, item_type=string, item_pattern=^[A-Za-z]{2}$)
  - `sh4` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{4}$)
  - `sh2` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{2}$)
  - `pais` (`array`, opcional, maxItems=50, item_type=string, item_pattern=^[0-9]{1,3}$)
  - `detalhar_por` (`array`, opcional, maxItems=3, item_type=string, item_enum=municipio/sh4/sh2/pais/bloco/uf)
  - `metricas` (`array`, opcional, maxItems=2, item_type=string, item_enum=fob/kg)
  - `limite` (`integer`, opcional, minimum=1, maximum=500)
  - `detalhe` (`string`, opcional, enum=resumo/completo)

### Contratos estáticos

- **`ferramentas.json`**: 5 ferramentas; importado em `src/ferramentas.js:2` (`import definicoesJson from '../ferramentas.json'`) e lido por `scripts/gerar-openapi.mjs`.
- **`openapi.json`**: OpenAPI `3.1.0` (versão `0.2.0`), servidor `https://transformai.app.br/api/v1/comexstat`, 6 caminhos (/atualizacao, /produtos, /paises, /comercio, /municipios, /openapi.json) e 4 schemas (Erro, Atualizacao, Resultado, Procedencia); importado em `src/rest.js:2` (`import openapi from '../openapi.json'`).
- **`server.json`**: registro MCP `br.app.transformai/comexstat` (versão `0.2.0`, transporte `streamable-http`, URL `https://transformai.app.br/mcp/comexstat`) em `server.json:2` (`"name": "br.app.transformai/comexstat"`).

### Bindings, variáveis e recursos de runtime (somente nomes)

- **Bancos D1, KV, R2, Queues, Service Bindings, variáveis de ambiente e segredos**: nenhum (`0`).

| Recurso / Rota | Tipo | Origem | Uso |
| --- | --- | --- | --- |
| `caches.default` | Cloudflare Workers Cache API | `src/index.js:19` (`caches.default`) | Armazena respostas JSON da API do MDIC por até 30 dias sob https://cache.transformai.app.br/comexstat/v2/<sha256>. |
| `crypto.subtle (SHA-256)` | Web Crypto API | `src/comexstat.js:20` (`crypto.subtle.digest`) | Gera hash hexadecimal da chave de cache combinando método, URL e chave canônica (ou corpo JSON). |
| `observability.enabled` | Configuração Wrangler | `wrangler.jsonc:13` (`"observability"`) | Habilita telemetria nativa do Worker no Cloudflare. |
| `transformai.app.br/mcp/comexstat*` | Rota Cloudflare (zona `transformai.app.br`) | `wrangler.jsonc:10` (`transformai.app.br/mcp/comexstat*`) | Roteamento público do Worker. |
| `transformai.app.br/api/v1/comexstat*` | Rota Cloudflare (zona `transformai.app.br`) | `wrangler.jsonc:11` (`transformai.app.br/api/v1/comexstat*`) | Roteamento público do Worker. |

### Chamadas externas à API do MDIC (`https://api-comexstat.mdic.gov.br`)

| Método | Destino | TTL | Cópia | Origem | Finalidade |
| --- | --- | ---: | ---: | --- | --- |
| GET | `https://api-comexstat.mdic.gov.br/general/dates/updated?language=pt` | 1 h | 30 d | `src/ferramentas.js:287` (`async function atualizacaoDe(`) | Obtém data da última atualização e último mês fechado dos dados gerais (usado em atualizacao e consultar_comercio). |
| GET | `https://api-comexstat.mdic.gov.br/cities/dates/updated?language=pt` | 1 h | 30 d | `src/ferramentas.js:345` (`atualizacaoDe(cliente, 'cities')`) | Obtém data da última atualização e último mês fechado dos dados por município (usado em atualizacao e consultar_municipios). |
| GET | `https://api-comexstat.mdic.gov.br/tables/ncm?language=pt&search=<q>&page=1&perPage=30` | 7 d | 30 d | `src/ferramentas.js:356` (`/tables/ncm?language=pt&search=`) | Pesquisa códigos NCM de 8 dígitos por descrição em buscar_produto. |
| GET | `https://api-comexstat.mdic.gov.br/tables/hs?language=pt&search=<q>&page=1&perPage=30` | 7 d | 30 d | `src/ferramentas.js:357` (`/tables/hs?language=pt&search=`) | Pesquisa códigos SH6 (e deriva mapas SH4 e SH2) por descrição em buscar_produto. |
| GET | `https://api-comexstat.mdic.gov.br/tables/countries?language=pt` | 7 d | 30 d | `src/ferramentas.js:383` (`/tables/countries?language=pt`) | Obtém tabela completa de países e filtra localmente sem acentos em buscar_pais. |
| GET | `https://api-comexstat.mdic.gov.br/tables/economic-blocks?language=pt` | 7 d | 30 d | `src/ferramentas.js:384` (`/tables/economic-blocks?language=pt`) | Obtém tabela completa de blocos econômicos e filtra localmente sem acentos em buscar_pais. |
| GET | `https://api-comexstat.mdic.gov.br/tables/cities?language=pt&page=1&perPage=10000` | 1 d | 30 d | `src/ferramentas.js:338` (`/tables/cities?language=pt&page=1&perPage=10000`) | Mapeia texto "Município - UF" para código IBGE de 7 dígitos quando consultar_municipios detalha por municipio. |
| POST | `https://api-comexstat.mdic.gov.br/general?language=pt` | 6 h | 30 d | `src/ferramentas.js:432` (`const caminho = '/general?language=pt';`) | Consulta dados gerais de exportação ou importação desde 1997 em consultar_comercio. |
| POST | `https://api-comexstat.mdic.gov.br/cities?language=pt` | 6 h | 30 d | `src/ferramentas.js:481` (`const caminho = '/cities?language=pt';`) | Consulta dados municipais de exportação ou importação desde 1997 em consultar_municipios. |

### Scripts npm e dependências

- `npm run typecheck`: `tsc --noEmit` (`package.json:9` · `"typecheck":`).
- `npm run openapi`: `node scripts/gerar-openapi.mjs` (`package.json:10` · `"openapi":`).
- `npm run test`: `node --test test/unidade.test.js` (`package.json:11` · `"test":`).
- `npm run test:ao-vivo`: `node --test test/ao-vivo.test.js` (`package.json:12` · `"test:ao-vivo":`).
- `npm run deploy`: `node scripts/gerar-openapi.mjs && npx --yes wrangler@4.166.0 deploy` (`package.json:13` · `"deploy":`).
- **Dependências de produção**: nenhuma (`0`). **Dependências de desenvolvimento**: `@types/node@^26.6.12`, `typescript@^7.1.2` (apenas verificação estática `tsc --noEmit`; `wrangler@4.166.0` segue sob demanda via `npx --yes` em `deploy`).

## 3. Inventário exaustivo dos arquivos versionados (21 arquivos, excluindo `docs/ATLAS.{json,md}`)

Contagens medidas diretamente nos arquivos consolidados em LF.

### `.gitignore`
- **Métricas**: 2 linhas LF · 25 bytes LF · 25 caracteres UTF-8 · categoria `configuracao` · auditoria: incluído
- **Entradas**: Árvore de trabalho Git
- **Saídas**: Regras de exclusão para node_modules/ e .wrangler/
- **Dependências (imports)**: nenhum import
- **O que faz**: Impede o versionamento de dependências locais e do estado temporário do Cloudflare Wrangler.
- **Por quê**: Adicionado no commit e36ec9d ("MCP e API do Comex Stat no ar (0.1.0)"); motivo não registrado explicitamente no histórico (exclui node_modules/ e .wrangler/ da árvore Git).
- **Símbolos verificados**: `.gitignore:1` (`node_modules/`), `.gitignore:2` (`.wrangler/`)

### `LICENSE`
- **Métricas**: 202 linhas LF · 11342 bytes LF · 11342 caracteres UTF-8 · categoria `licenca` · auditoria: excluído
- **Entradas**: Texto legal Apache License 2.0
- **Saídas**: Termos de licença do código-fonte (Copyright 2026 transformAI)
- **Dependências (imports)**: nenhum import
- **O que faz**: Licencia o código-fonte do repositório sob Apache-2.0, com titularidade atualizada para transformAI.
- **Por quê**: Commits e36ec9d (adoção da Apache-2.0) e 621c3ce / PR #2 (atualização da marca para transformAI).
- **Símbolos verificados**: `LICENSE:1` (`Apache License`), `LICENSE:189` (`Copyright 2026 transformAI`)

### `README.md`
- **Métricas**: 125 linhas LF · 7348 bytes LF · 7178 caracteres UTF-8 · categoria `documentacao` · auditoria: incluído
- **Entradas**: Contratos do servidor MCP, da API REST, das traduções IBGE e da política de cache
- **Saídas**: Guia público de conexão, ferramentas, descoberta progressiva, limitações dos dados e arquitetura
- **Dependências (imports)**: nenhum import
- **O que faz**: Documenta endpoints MCP/REST, tabela das 5 ferramentas, exemplo de resposta com procedência, descoberta progressiva, divergências IBGE vs Comex Stat, política de cache/cópia de 30 dias e comandos npm.
- **Por quê**: Commits 4c7acdd, e36ec9d, f504d06, abde50c (PR #1), 621c3ce (PR #2) e bf48eab (PR #4): mantém documentação pública de uso e contratos (observação factual: linha 15 ainda indica "versão 0.1.0" enquanto o pacote está em 0.2.0).
- **Símbolos verificados**: `README.md:14` (`TAI-BP-002`), `README.md:15` (`versão 0.1.0`), `README.md:73` (`Respostas resumidas por padrão`), `README.md:86` (`13 UFs diferem do IBGE`), `README.md:95` (`três municípios do IBGE`)

### `ferramentas.json`
- **Métricas**: 349 linhas LF · 10378 bytes LF · 10263 caracteres UTF-8 · categoria `contrato` · auditoria: incluído
- **Entradas**: Definições canônicas das 5 ferramentas somente leitura
- **Saídas**: Lista JSON de definições MCP (name, title, description, inputSchema, annotations) consumida em runtime e na geração do OpenAPI
- **Dependências (imports)**: nenhum import
- **O que faz**: Declara a fonte única de verdade das 5 ferramentas (atualizacao, buscar_produto, buscar_pais, consultar_comercio, consultar_municipios), com JSON Schema de entrada, padrões regex, limites de itens e anotações readOnlyHint/openWorldHint.
- **Por quê**: Commits 4c7acdd, e36ec9d e abde50c (PR #1) e comentário em scripts/gerar-openapi.mjs:1: evita divergência entre o catálogo MCP e o contrato OpenAPI da API REST.
- **Símbolos verificados**: `ferramentas.json:3` (`"name": "atualizacao"`), `ferramentas.json:17` (`"name": "buscar_produto"`), `ferramentas.json:49` (`"name": "buscar_pais"`), `ferramentas.json:73` (`"name": "consultar_comercio"`), `ferramentas.json:232` (`"name": "consultar_municipios"`)

### `openapi.json`
- **Métricas**: 780 linhas LF · 24760 bytes LF · 24598 caracteres UTF-8 · categoria `contrato` · auditoria: incluído
- **Entradas**: Saída gerada por scripts/gerar-openapi.mjs a partir de ferramentas.json
- **Saídas**: Documento OpenAPI 3.1.0 importado por src/rest.js e servido em GET /api/v1/comexstat/openapi.json
- **Dependências (imports)**: nenhum import
- **O que faz**: Especifica os 6 caminhos da API REST (/atualizacao, /produtos, /paises, /comercio, /municipios, /openapi.json), exemplos de consulta, respostas 200/400/502 e schemas Erro, Atualizacao, Resultado e Procedencia.
- **Por quê**: Commits e36ec9d, abde50c (PR #1), 621c3ce (PR #2) e 4cadbb3 (PR #3): expõe contrato legível por máquinas diretamente no Worker sem custo de geração por requisição.
- **Símbolos verificados**: `openapi.json:2` (`"openapi": "3.1.0"`), `openapi.json:37` (`"/atualizacao"`), `openapi.json:159` (`"/comercio"`), `openapi.json:363` (`"/municipios"`), `openapi.json:711` (`"Procedencia"`)

### `package-lock.json`
- **Métricas**: 427 linhas LF · 13878 bytes LF · 13878 caracteres UTF-8 · categoria `configuracao` · auditoria: excluído
- **Entradas**: Resolução determinística de devDependencies declaradas em package.json
- **Saídas**: Árvore travada de pacotes para instalação reproduzível via npm ci
- **Dependências (imports)**: nenhum import
- **O que faz**: Fixa versões exatas e hashes de integridade de typescript e @types/node usados apenas em tempo de verificação estática (npm run typecheck).
- **Por quê**: Entrega consolidada #2027 (migração TypeScript estrita D-0093): garante reprodutibilidade do typecheck na CI local sem impactar o bundle do Worker.
- **Símbolos verificados**: `package-lock.json:2` (`"name": "transformai-mcp-comexstat"`), `package-lock.json:4` (`"lockfileVersion": 3`)

### `package.json`
- **Métricas**: 19 linhas LF · 607 bytes LF · 605 caracteres UTF-8 · categoria `configuracao` · auditoria: incluído
- **Entradas**: Metadados ESM do pacote transformai-mcp-comexstat
- **Saídas**: Versão 0.2.0, licença Apache-2.0, devDependencies (@types/node, typescript) e 5 scripts npm (typecheck, openapi, test, test:ao-vivo, deploy)
- **Dependências (imports)**: nenhum import
- **O que faz**: Declara o projeto como módulo ES privado com devDependencies estritamente de tipagem (@types/node e typescript) e define os scripts de typecheck, geração do OpenAPI, testes unitários/ao vivo e deploy via npx wrangler@4.166.0.
- **Por quê**: Commits e36ec9d (configuração inicial), abde50c / PR #1 (versão 0.2.0) e entrega consolidada #2027 (migração TypeScript estrita D-0093): padroniza checagem estática, execução local e publicação do Worker; fixação exata na versão wrangler@4.166.0 tem motivo não registrado no histórico.
- **Símbolos verificados**: `package.json:3` (`"version": "0.2.0"`), `package.json:9` (`"typecheck"`), `package.json:10` (`"openapi"`), `package.json:11` (`"test"`), `package.json:12` (`"test:ao-vivo"`), `package.json:13` (`"deploy"`), `package.json:15` (`"devDependencies"`)

### `scripts/gerar-openapi.mjs`
- **Métricas**: 104 linhas LF · 8151 bytes LF · 8107 caracteres UTF-8 · categoria `script` · auditoria: incluído
- **Entradas**: ferramentas.json via readFileSync
- **Saídas**: Grava openapi.json formatado com 2 espaços e registra no stdout a contagem de caminhos
- **Dependências (imports)**: `node:fs`
- **O que faz**: Constrói a especificação OpenAPI 3.1.0 reaproveitando títulos, descrições e inputSchema de ferramentas.json (com lookup validado via obterFerramenta e tipagem JSDoc estrita), acrescentando metadados de servidor, tags, exemplos de café em MG e schemas de resposta.
- **Por quê**: Comentário scripts/gerar-openapi.mjs:1, commits e36ec9d, abde50c (PR #1), 621c3ce (PR #2), 4cadbb3 (PR #3) e entrega consolidada #2027 (tipagem estrita D-0093): mantém API REST e MCP sincronizados a partir das mesmas definições.
- **Símbolos verificados**: `scripts/gerar-openapi.mjs:8` (`const ferramentas = JSON.parse`), `scripts/gerar-openapi.mjs:15` (`const obterFerramenta =`), `scripts/gerar-openapi.mjs:42` (`const spec = {`), `scripts/gerar-openapi.mjs:103` (`writeFileSync(`)

### `server.json`
- **Métricas**: 17 linhas LF · 578 bytes LF · 570 caracteres UTF-8 · categoria `contrato` · auditoria: incluído
- **Entradas**: Metadados públicos do serviço MCP
- **Saídas**: Manifesto de registro oficial MCP para br.app.transformai/comexstat
- **Dependências (imports)**: nenhum import
- **O que faz**: Declara nome, título, descrição, versão 0.2.0, URL institucional, repositório GitHub e endpoint remoto Streamable HTTP para diretórios MCP.
- **Por quê**: Commits 4c7acdd (criação do manifesto para o registro oficial MCP), abde50c / PR #1 (versão 0.2.0) e 621c3ce / PR #2 (marca transformAI).
- **Símbolos verificados**: `server.json:2` (`"name": "br.app.transformai/comexstat"`), `server.json:5` (`"version": "0.2.0"`), `server.json:13` (`"streamable-http"`)

### `src/codigos.js`
- **Métricas**: 85 linhas LF · 3444 bytes LF · 3414 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Siglas de UF (2 letras) e códigos de município de 7 dígitos (IBGE ou Comex Stat)
- **Saídas**: Tabela UF (27 estados), obterUf(), códigos convertidos entre IBGE e Comex Stat e exceção ErroEntrada
- **Dependências (imports)**: nenhum import
- **O que faz**: Mapeia as 27 UFs (com 13 divergências entre IBGE e Comex Stat), traduz municípios nos 4 prefixos divergentes (GO 52<->53, MS 50<->52, SP 35<->34, DF 53<->54) e valida entradas via obterUf() com Object.hasOwn contra chaves de protótipo e regex de 7 dígitos.
- **Por quê**: Comentários src/codigos.js:1-2,7,39-40, commits e36ec9d e f504d06 e entrega consolidada #2027 (Object.hasOwn e tipagem estrita): evita consultas silenciosamente erradas na API oficial, que adota numeração própria conferida em 24/11/2026 contra /tables/uf, /tables/cities e IBGE.
- **Símbolos verificados**: `src/codigos.js:9` (`export const UF = {`), `src/codigos.js:42` (`const PREFIXO_IBGE_PARA_COMEX =`), `src/codigos.js:44` (`const PREFIXO_COMEX_PARA_IBGE =`), `src/codigos.js:50` (`export function obterUf(`), `src/codigos.js:60` (`export function ufParaComex(`), `src/codigos.js:68` (`export function municipioIbgeParaComex(`), `src/codigos.js:79` (`export function municipioComexParaIbge(`), `src/codigos.js:85` (`export class ErroEntrada`)

### `src/comexstat.js`
- **Métricas**: 107 linhas LF · 4524 bytes LF · 4518 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Dependências injetáveis { fetch, cache }; caminho MDIC e opções { corpo, chaveCache, ttl, aoUsarCopia, aoObter }
- **Saídas**: Constante API, classe ErroFonte e fábrica criarCliente() que retorna { obter } com JSON validado da API oficial ou cópia em cache
- **Dependências (imports)**: nenhum import
- **O que faz**: Executa requisições GET/POST à API do Comex Stat com User-Agent 0.2.0, chaveia o cache com prefixo v2 e SHA-256 (suportando chaveCache amarrada à edição do MDIC), devolve entradas frescas dentro do TTL ou cópias válidas de até 30 dias quando a fonte falha/estoura 15 s (protegendo Date.parse contra cabeçalho ausente ou corrompido, acionando aoUsarCopia e informando via aoObter o instante real de obtenção) e rejeita respostas HTTP não-2xx ou success:false com ErroFonte.
- **Por quê**: Comentários src/comexstat.js:1,58, commits e36ec9d (evitar sobrecarga no MDIC), 4cadbb3 / PR #3 (URL do User-Agent), bf48eab / PR #4 (contingência de 30 dias em quedas do MDIC), bdbed9f / PR #6 / card #1971 (prefixo v2, chaveCache por edição do MDIC e callback aoObter) e entrega consolidada #2027 (User-Agent 0.2.0, proteção de Date.parse e tipagem estrita).
- **Símbolos verificados**: `src/comexstat.js:2` (`export const API =`), `src/comexstat.js:3` (`const AGENTE =`), `src/comexstat.js:4` (`const RETENCAO =`), `src/comexstat.js:5` (`const TEMPO_LIMITE =`), `src/comexstat.js:6` (`const CABECALHO_DATA =`), `src/comexstat.js:7` (`const VERSAO_CACHE = 'v2'`), `src/comexstat.js:13` (`export class ErroFonte`), `src/comexstat.js:19` (`async function sha256(`), `src/comexstat.js:28` (`function descreverErro(`), `src/comexstat.js:40` (`export function criarCliente(`)

### `src/ferramentas.js`
- **Métricas**: 545 linhas LF · 23629 bytes LF · 23545 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Nome da ferramenta, argumentos brutos e contexto { cliente }; definições de ferramentas.json
- **Saídas**: Reexportação de definicoes e função executar() retornando { resultado } ou { erro, tipo }
- **Dependências (imports)**: `../ferramentas.json`, `./comexstat.js`, `./codigos.js`, `./validacao.js`
- **O que faz**: Valida argumentos contra o JSON Schema, recusa quantidade sem ncm em detalhar_por, filtra países e blocos sem exigir acento, traduz filtros de UF/município/métricas/detalhamento para o formato da API do MDIC (deduplicando e canonizando ordem na chave de cache via chaveConsulta), consulta a edição (/dates/updated) antes dos dados para amarrar cache e procedência à mesma edição do MDIC, normaliza campos/números, aplica descoberta progressiva (resumo com top N categorias em US$ FOB ou primeira métrica presente + outros, contabilizando também linhas cortadas acima de 500 sem perda silenciosa) e anexa procedência completa com consultado_em no instante real da coleta, traduções e avisos de cópia vencida.
- **Por quê**: Comentários src/ferramentas.js:1,45,160-161,292,380,399,506, commits e36ec9d (interface com procedência), abde50c / PR #1 (descoberta progressiva), bf48eab / PR #4 (remoção de mapaCidades em memória e aviso de cópia vencida), bdbed9f / PR #6 / card #1971 (cache amarrado à edição do MDIC e consultado_em real), 609f9d1 / PR #8 (ordenação sem fob e contabilização de linhas truncadas em outros), entrega consolidada #2027 (Object.hasOwn e tipagem estrita) e card #2134 (país sem acento e exigência de ncm para quantidade).
- **Símbolos verificados**: `src/ferramentas.js:44` (`const MAX_LINHAS = 500`), `src/ferramentas.js:46` (`const LIMITE_RESUMO = 10`), `src/ferramentas.js:111` (`function normalizarLinha(`), `src/ferramentas.js:125` (`function somar(`), `src/ferramentas.js:149` (`function campoOrdenacao(`), `src/ferramentas.js:167` (`function resumir(`), `src/ferramentas.js:245` (`function chaveConsulta(`), `src/ferramentas.js:263` (`function conferirPeriodo(`), `src/ferramentas.js:272` (`function metricasDe(`), `src/ferramentas.js:287` (`async function atualizacaoDe(`), `src/ferramentas.js:305` (`function procedencia(`), `src/ferramentas.js:325` (`function filtrosUf(`), `src/ferramentas.js:337` (`async function cidadesPorNome(`), `src/ferramentas.js:343` (`const executores = {`), `src/ferramentas.js:513` (`export async function executar(`)

### `src/index.js`
- **Métricas**: 28 linhas LF · 1171 bytes LF · 1170 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Request HTTP recebida pelo Worker Cloudflare; dependência opcional deps.cliente para testes
- **Saídas**: Objeto Worker { fetch } exportado como default e fábrica criarApp(deps) para injeção de cliente
- **Dependências (imports)**: `./comexstat.js`, `./mcp.js`, `./rest.js`
- **O que faz**: Instancia o cliente MDIC com caches.default quando não injetado, roteia /mcp/comexstat e /mcp/comexstat/ para tratarMcp, prefixo /api/v1/comexstat para tratarRest e responde 404 para demais caminhos.
- **Por quê**: Comentários src/index.js:1-3 e commits e36ec9d (entrada única do Worker para MCP e REST) e 621c3ce / PR #2 (marca no cabeçalho).
- **Símbolos verificados**: `src/index.js:15` (`export function criarApp(`), `src/index.js:21` (`if (url.pathname === '/mcp/comexstat'`), `src/index.js:22` (`if (url.pathname.startsWith('/api/v1/comexstat'))`), `src/index.js:28` (`export default criarApp();`)

### `src/mcp.js`
- **Métricas**: 126 linhas LF · 5540 bytes LF · 5504 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Request HTTP em /mcp/comexstat e contexto { cliente }
- **Saídas**: Respostas JSON-RPC 2.0 (200), aceitação de notificações/respostas (202), CORS preflight (204), redirecionamento HTML (302) ou 405; exporta VERSOES, CORS e tratarMcp
- **Dependências (imports)**: `./ferramentas.js`
- **O que faz**: Implementa servidor MCP sem estado sobre Streamable HTTP suportando initialize (versões 2025-11-25, 2025-06-18, 2025-03-26), ping, tools/list e tools/call (retornando content textual JSON e structuredContent, ou isError em falhas de entrada/fonte), rejeita lotes JSON-RPC e redireciona GET text/html ao repositório no GitHub.
- **Por quê**: Comentários src/mcp.js:1-2,97,113, commits e36ec9d (MCP sem estado sem SSE), abde50c / PR #1 (versão 0.2.0 e instruções de descoberta progressiva), 621c3ce / PR #2 (marca), 4cadbb3 / PR #3 (GET HTML para o GitHub) e entrega consolidada #2027 (tipagem estrita).
- **Símbolos verificados**: `src/mcp.js:8` (`export const VERSOES =`), `src/mcp.js:9` (`const SERVIDOR = {`), `src/mcp.js:15` (`const INSTRUCOES =`), `src/mcp.js:22` (`export const CORS = {`), `src/mcp.js:66` (`async function responder(`), `src/mcp.js:94` (`export async function tratarMcp(`)

### `src/rest.js`
- **Métricas**: 68 linhas LF · 2951 bytes LF · 2948 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Request HTTP sob /api/v1/comexstat e contexto { cliente }; contrato estático openapi.json
- **Saídas**: Respostas JSON formatadas com CORS (200/400/404/500/502), preflight 204 e redirecionamento 302 na raiz
- **Dependências (imports)**: `../openapi.json`, `./ferramentas.js`, `./mcp.js`
- **O que faz**: Mapeia 5 rotas REST às mesmas ferramentas do MCP com lookup seguro via Object.hasOwn (GET /atualizacao, GET /produtos, GET /paises, POST /comercio, POST /municipios), serve GET /openapi.json com Cache-Control: private, no-cache, redireciona GET / para a documentação, converte erros de entrada em 400 e de fonte em 502 e trata SyntaxError de resposta 2xx não-JSON do MDIC como HTTP 502 JSON com CORS (demais erros inesperados como HTTP 500 JSON com CORS).
- **Por quê**: Comentário src/rest.js:1, commits e36ec9d (paridade REST com MCP), abde50c / PR #1 (query param detalhe em /produtos), fb18efa / PR #5 / card #1130 (Cache-Control private, no-cache em /openapi.json), 609f9d1 / PR #8 (tratamento de SyntaxError 2xx como 502 JSON+CORS) e entrega consolidada #2027 (Object.hasOwn e tipagem estrita).
- **Símbolos verificados**: `src/rest.js:10` (`const BASE = '/api/v1/comexstat'`), `src/rest.js:13` (`const ROTAS = {`), `src/rest.js:27` (`function json(`), `src/rest.js:36` (`export async function tratarRest(`), `src/rest.js:40` (`'Cache-Control': 'private, no-cache'`)

### `src/tipos.d.ts`
- **Métricas**: 262 linhas LF · 6106 bytes LF · 6106 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Contratos de dados do Worker (MCP, REST, MDIC, JSON Schema, Cache API)
- **Saídas**: Definições TypeScript estritas consumidas via JSDoc @typedef em src/*.js e scripts/gerar-openapi.mjs
- **Dependências (imports)**: nenhum import
- **O que faz**: Declara interfaces e tipos literais para ferramentas, filtros/corpos/respostas da API do MDIC, procedência, resumo, validação JSON Schema, CacheStorage.default do Cloudflare Workers e dependências do app.
- **Por quê**: Entrega consolidada #2027 (D-0093): centraliza a tipagem estrita sem any nem passo de transpilação, mantendo src/*.js executável diretamente pelo Wrangler e Node.js.
- **Símbolos verificados**: `src/tipos.d.ts:3` (`export interface CacheComexstat`), `src/tipos.d.ts:16` (`export interface EsquemaJson`), `src/tipos.d.ts:33` (`export interface DefinicaoFerramenta`), `src/tipos.d.ts:63` (`export interface ClienteComexstat`), `src/tipos.d.ts:164` (`export interface Procedencia`), `src/tipos.d.ts:214` (`export type ResultadoExecucao`)

### `src/validacao.js`
- **Métricas**: 66 linhas LF · 3688 bytes LF · 3675 caracteres UTF-8 · categoria `codigo` · auditoria: incluído
- **Entradas**: Subconjunto de JSON Schema (de ferramentas.json) e valor de entrada
- **Saídas**: Valor validado ou lançamento de ErroEntrada em português
- **Dependências (imports)**: `./codigos.js`
- **O que faz**: Valida recursivamente objetos (required, additionalProperties:false com Object.hasOwn contra chaves herdadas de protótipo, properties), listas (minItems, maxItems, items), strings (enum, pattern, minLength, maxLength), booleanos, inteiros (Number.isInteger, minimum, maximum) e números (Number.isFinite, minimum, maximum).
- **Por quê**: Comentário src/validacao.js:1, commits e36ec9d, 609f9d1 / PR #8 (validação de integer com minimum/maximum) e entrega consolidada #2027 (validação de number com finitude/faixas, Object.hasOwn e tipagem estrita): evita dependências externas no Worker mantendo validação completa do subconjunto de JSON Schema usado.
- **Símbolos verificados**: `src/validacao.js:12` (`export function validar(`), `src/validacao.js:13` (`if (esquema.type === 'object')`), `src/validacao.js:31` (`if (esquema.type === 'array')`), `src/validacao.js:41` (`if (esquema.type === 'string')`), `src/validacao.js:49` (`if (esquema.type === 'boolean')`), `src/validacao.js:53` (`if (esquema.type === 'integer')`), `src/validacao.js:59` (`if (esquema.type === 'number')`)

### `test/ao-vivo.test.js`
- **Métricas**: 54 linhas LF · 3020 bytes LF · 3001 caracteres UTF-8 · categoria `teste` · auditoria: incluído
- **Entradas**: Worker montado com criarCliente() real acessando https://api-comexstat.mdic.gov.br
- **Saídas**: 5 testes node:test contra a API oficial do MDIC (executados manualmente via npm run test:ao-vivo)
- **Dependências (imports)**: `node:test`, `node:assert/strict`, `../src/index.js`, `../src/comexstat.js`
- **O que faz**: Valida ao vivo atualizacao, buscar_produto (café não torrado -> NCM 09011110 / SH4 0901), buscar_pais (China -> 160, Mercosul), consultar_comercio (café MG 2025) e consultar_municipios (MG e capital de SP 3550308 -> city 3450308).
- **Por quê**: Comentário test/ao-vivo.test.js:1 e commit e36ec9d: confirma aderência real dos contratos e traduções contra a API oficial do MDIC.
- **Símbolos verificados**: `test/ao-vivo.test.js:8` (`async function chamar(`), `test/ao-vivo.test.js:18` (`test('atualização'`), `test/ao-vivo.test.js:48` (`test('município de SP pelo código IBGE`)

### `test/unidade.test.js`
- **Métricas**: 749 linhas LF · 39237 bytes LF · 39098 caracteres UTF-8 · categoria `teste` · auditoria: incluído
- **Entradas**: Worker com clienteFalso e ambienteCache (mocks de Date.now, fetch e Cache em memória)
- **Saídas**: 29 testes determinísticos sem rede executados via npm test
- **Dependências (imports)**: `node:test`, `node:assert/strict`, `../src/index.js`, `../src/comexstat.js`, `../src/codigos.js`, `../src/validacao.js`
- **O que faz**: Cobre cache fresco de 6 h, compatibilidade com entradas antigas sem cabeçalho, renovação de cópia vencida, contingência em 503/erro de rede/timeout de 15 s, limite exato de 30 dias, tabela de municípios vencida, procedência em REST /atualizacao, tradução de códigos IBGE, negociação MCP, consultar_comercio, descoberta progressiva (ordenação sem fob e truncamento acima de 500 linhas sem perda silenciosa), consultar_municipios, validação de erros/inteiros/números/finitude e bloqueio de chaves de protótipo sem chamar fonte, HTTP/CORS, REST/OpenAPI com Cache-Control privado e tratamento de SyntaxError 2xx como 502 JSON+CORS, virada de edição do MDIC, preservação de consultado_em, canonização de chave de cache, User-Agent 0.2.0, rejeição de cabeçalho de data corrompido no cache, busca de país sem acento e recusa de quantidade sem ncm.
- **Por quê**: Comentário test/unidade.test.js:1, commits e36ec9d (7 testes iniciais), abde50c / PR #1 (+1 teste de descoberta progressiva), bf48eab / PR #4 (+9 testes de cache/cópia em queda), fb18efa / PR #5 / card #1130 (Cache-Control private, no-cache), bdbed9f / PR #6 / card #1971 (+4 testes de edição/consultado_em/chave), 609f9d1 / PR #8 (+4 testes C-01..C-04), entrega consolidada #2027 (+2 testes de validação numérica/protótipo, User-Agent 0.2.0 e data corrompida no cache) e card #2134 (+2 testes de país sem acento e quantidade sem ncm).
- **Símbolos verificados**: `test/unidade.test.js:9` (`function clienteFalso(`), `test/unidade.test.js:30` (`async function rpc(`), `test/unidade.test.js:43` (`function ambienteCache(`), `test/unidade.test.js:55` (`async function chamarFerramenta(`), `test/unidade.test.js:324` (`test('REST: mesma ferramenta, OpenAPI servido`), `test/unidade.test.js:652` (`test('validação: number e integer`), `test/unidade.test.js:673` (`test('cliente Comex Stat: envia User-Agent 0.2.0`)

### `tsconfig.json`
- **Métricas**: 24 linhas LF · 511 bytes LF · 511 caracteres UTF-8 · categoria `configuracao` · auditoria: incluído
- **Entradas**: Fontes JS/TS em src/ e scripts/gerar-openapi.mjs
- **Saídas**: Configuração de checagem estática estrita do compilador TypeScript (tsc --noEmit)
- **Dependências (imports)**: nenhum import
- **O que faz**: Ativa target ES2022, module/moduleResolution NodeNext, lib ES2023+WebWorker, allowJs, checkJs, resolveJsonModule, strict, noImplicitAny, strictNullChecks, noUncheckedIndexedAccess e noEmit para validar todo o código-fonte sem emitir artefatos.
- **Por quê**: Entrega consolidada #2027 (D-0093): viabiliza migração gradual estrita para TypeScript preservando compatibilidade total com wrangler.jsonc (main: src/index.js) e testes Node.js.
- **Símbolos verificados**: `tsconfig.json:8` (`"allowJs": true`), `tsconfig.json:9` (`"checkJs": true`), `tsconfig.json:11` (`"strict": true`), `tsconfig.json:14` (`"noUncheckedIndexedAccess": true`), `tsconfig.json:15` (`"noEmit": true`)

### `wrangler.jsonc`
- **Métricas**: 14 linhas LF · 566 bytes LF · 564 caracteres UTF-8 · categoria `infraestrutura` · auditoria: incluído
- **Entradas**: Configuração de deploy do Cloudflare Worker transformai-mcp-comexstat
- **Saídas**: Definição de entrypoint src/index.js, compatibility_date 2026-10-23, rotas de produção e observabilidade
- **Dependências (imports)**: nenhum import
- **O que faz**: Configura o Worker sem workers_dev nem preview_urls, publica rotas transformai.app.br/mcp/comexstat* e transformai.app.br/api/v1/comexstat* na zona transformai.app.br e habilita observability sem bindings de banco ou segredos.
- **Por quê**: Comentários wrangler.jsonc:1-2 e commit e36ec9d: publica MCP e API REST no domínio oficial sem segredos nem bancos; motivo não registrado no histórico para a data exata compatibility_date 2026-10-23 e para a habilitação de observability.
- **Símbolos verificados**: `wrangler.jsonc:4` (`"name": "transformai-mcp-comexstat"`), `wrangler.jsonc:5` (`"main": "src/index.js"`), `wrangler.jsonc:6` (`"compatibility_date": "2026-10-23"`), `wrangler.jsonc:10` (`transformai.app.br/mcp/comexstat*`), `wrangler.jsonc:11` (`transformai.app.br/api/v1/comexstat*`)

## 4. Changelog completo (`git log origin/main`)

Histórico em `origin/main` com **22 commits** (8 commits de merge e 14 commits regulares) de 2026-11-24 a 2026-12-25.
Identificadores em `origin/main`: **3 cards do Kanban** (#1130, #1727, #1971), **8 PRs mesclados** (#1, #2, #3, #4, #5, #6, #7, #8), **1 PR aberto fora de main** (#9, consolidado nesta entrega #2027) e **0 issues** abertas no repositório.

### Arquivos e símbolos retirados ou substituídos

- **Arquivos removidos ou renomeados**: nenhum (`0`).
- **`mapaCidades`** (variável de cache em memória de módulo, `src/ferramentas.js`, commit `bf48eab`, PR #4): Removida de cidadesPorNome() para delegar sempre ao cliente com cache de 24 h, permitindo registrar aviso de cópia vencida na procedência em cada consulta.
- **`resumir(linhas) -> resumir(linhas, args) + somar(linhas)`** (assinatura/implementação substituída, `src/ferramentas.js`, commit `abde50c`, PR #1): Substituída a ordenação plana simples por agrupamento por categoria com descoberta progressiva e extração do somatório para somar(linhas).
- **`procedencia(info) -> procedencia(info, args)`** (assinatura substituída, `src/ferramentas.js`, commit `abde50c`, PR #1): Passou a receber args para omitir campos verbosos (como_refazer, especificacao e traducoes vazia) no modo resumo.

### Histórico de commits

| Data | SHA | Merge | Card Kanban / PR / Issue | Resumo | Arquivos afetados |
| --- | --- | --- | --- | --- | --- |
| 2026-12-25 | `2b17938` | sim (633d686 + 4713a90) | Card #1727 · PR #8 | Mescla PR #8 (fix/1727-auditoria-carbon-comexstat): aplica as 4 correções da auditoria Carbon (ordenação sem fob, truncamento acima de 500 linhas em outros, validação de integer e SyntaxError 2xx como 502 JSON+CORS) e sincroniza o Atlas. | M `docs/ATLAS.json`, M `docs/ATLAS.md`, M `src/ferramentas.js`, M `src/rest.js`, M `src/validacao.js`, M `test/unidade.test.js` |
| 2026-12-25 | `4713a90` | não | Card #1727 · PR #8 | Corrige manifesto_cobertura.totais_versionados (removendo chave duplicada total_versionado) e atualiza referências de linhas de comentários em docs/ATLAS.{json,md}. | M `docs/ATLAS.json`, M `docs/ATLAS.md` |
| 2026-12-25 | `609f9d1` | não | Card #1727 · PR #8 | Corrige C-01 (ordenação pela métrica pedida quando fob não é solicitado), C-02 (contabilização em outros de linhas truncadas acima de 500), C-03 (validação de integer com minimum/maximum) e C-04 (REST trata SyntaxError 2xx como 502 JSON com CORS), com 4 novos testes unitários. | M `docs/ATLAS.json`, M `docs/ATLAS.md`, M `src/ferramentas.js`, M `src/rest.js`, M `src/validacao.js`, M `test/unidade.test.js` |
| 2026-12-25 | `633d686` | sim (73e7936 + e1f6319) | Card #1727 · PR #7 | Mescla PR #7 (docs/1727-atlas-comexstat): adiciona o Atlas técnico e Changelog completos em docs/ATLAS.{json,md}. | A `docs/ATLAS.json`, A `docs/ATLAS.md` |
| 2026-12-25 | `e1f6319` | não | Card #1727 · PR #7 | Sincroniza métricas, símbolos e histórico do Atlas com o merge do PR #6 (#1971). | M `docs/ATLAS.json`, M `docs/ATLAS.md` |
| 2026-12-25 | `73af6d5` | não | Card #1727 · PR #7 | Adiciona seção de consumidores registrados (Agente do Agro, Landing, Painel e clientes externos) e ajusta evidências no Atlas. | M `docs/ATLAS.json`, M `docs/ATLAS.md` |
| 2026-12-24 | `725dd54` | não | Card #1727 · PR #7 | Cria docs/ATLAS.json e docs/ATLAS.md cobrindo arquitetura, rotas, ferramentas, inventário de arquivos, changelog e manifesto de cobertura. | A `docs/ATLAS.json`, A `docs/ATLAS.md` |
| 2026-12-25 | `73e7936` | sim (87efabc + bdbed9f) | Card #1971 · PR #6 | Mescla PR #6 (fix/1971-cache-edicao-mdic): amarra cache e procedência à edição do MDIC e preserva o instante real de coleta em consultado_em. | M `src/comexstat.js`, M `src/ferramentas.js`, M `test/unidade.test.js` |
| 2026-12-24 | `bdbed9f` | não | Card #1971 · PR #6 | Inclui edição do MDIC (atualizado_em|ultimo_mes) e prefixo v2 na chave de cache, canoniza ordem/duplicatas de filtros/detalhes/métricas, preserva o instante real de coleta em procedencia.consultado_em e adiciona 4 testes unitários sem rede. | M `src/comexstat.js`, M `src/ferramentas.js`, M `test/unidade.test.js` |
| 2026-12-07 | `87efabc` | sim (21691f5 + fb18efa) | Card #1130 · PR #5 | Mescla PR #5 (fix/1130-cache-openapi): define Cache-Control privado na rota /openapi.json. | M `src/rest.js`, M `test/unidade.test.js` |
| 2026-12-07 | `fb18efa` | não | Card #1130 · PR #5 | Altera Cache-Control de GET /api/v1/comexstat/openapi.json de public, max-age=3600 para private, no-cache e valida no teste unitário. | M `src/rest.js`, M `test/unidade.test.js` |
| 2026-11-26 | `21691f5` | sim (ba2da25 + bf48eab) | PR #4 | Mescla PR #4 (copia-em-queda): entrega cópia em cache de 30 dias em caso de indisponibilidade da API do MDIC. | M `README.md`, M `src/comexstat.js`, M `src/ferramentas.js`, M `test/unidade.test.js` |
| 2026-11-26 | `bf48eab` | não | PR #4 | Adiciona retenção de 30 dias no cache com cabeçalho X-Comexstat-Armazenada-Em, timeout de 15 s quando há cópia, aviso na procedência, remoção do cache em memória mapaCidades e 9 novos testes. | M `README.md`, M `src/comexstat.js`, M `src/ferramentas.js`, M `test/unidade.test.js` |
| 2026-11-25 | `ba2da25` | sim (5a47a3b + 4cadbb3) | PR #3 | Mescla PR #3 (mcp-no-github): redireciona GET HTML de /mcp/comexstat para o repositório no GitHub e atualiza links para a raiz do domínio. | M `openapi.json`, M `scripts/gerar-openapi.mjs`, M `src/comexstat.js`, M `src/mcp.js` |
| 2026-11-25 | `4cadbb3` | não | PR #3 | Aponta GET text/html em /mcp/comexstat para https://github.com/transformAI-app-br/mcp-comexstat e troca referências /dados/ para https://transformai.app.br/ em MCP, User-Agent e OpenAPI. | M `openapi.json`, M `scripts/gerar-openapi.mjs`, M `src/comexstat.js`, M `src/mcp.js` |
| 2026-11-25 | `5a47a3b` | sim (5c7a395 + 621c3ce) | PR #2 | Mescla PR #2 (painel-e-marca): padroniza a marca transformAI e o título comexstat @ transformAI.app.br. | M `LICENSE`, M `README.md`, M `openapi.json`, M `scripts/gerar-openapi.mjs`, M `server.json`, M `src/index.js`, M `src/mcp.js` |
| 2026-11-25 | `621c3ce` | não | PR #2 | Renomeia a marca de Transformaí para transformAI e o título do servidor para comexstat @ transformAI.app.br em código, metadados, OpenAPI, README e LICENSE. | M `LICENSE`, M `README.md`, M `openapi.json`, M `scripts/gerar-openapi.mjs`, M `server.json`, M `src/index.js`, M `src/mcp.js` |
| 2026-11-25 | `5c7a395` | sim (f504d06 + abde50c) | PR #1 | Mescla PR #1 (descoberta-progressiva): implanta respostas resumidas por padrão com opção detalhe completo (versão 0.2.0). | M `README.md`, M `ferramentas.json`, M `openapi.json`, M `package.json`, M `scripts/gerar-openapi.mjs`, M `server.json`, M `src/ferramentas.js`, M `src/mcp.js`, M `src/rest.js`, M `test/unidade.test.js` |
| 2026-11-25 | `abde50c` | não | PR #1 | Implementa descoberta progressiva (resumo com 10 maiores categorias em FOB + outros; completo com até 500 linhas e instruções), adiciona parâmetros limite/detalhe, extrai somar() e eleva a versão para 0.2.0. | M `README.md`, M `ferramentas.json`, M `openapi.json`, M `package.json`, M `scripts/gerar-openapi.mjs`, M `server.json`, M `src/ferramentas.js`, M `src/mcp.js`, M `src/rest.js`, M `test/unidade.test.js` |
| 2026-11-24 | `f504d06` | não | — | Corrige em README.md e src/codigos.js a contagem de UFs com código diferente do IBGE de 15 para 13. | M `README.md`, M `src/codigos.js` |
| 2026-11-24 | `e36ec9d` | não | — | Implementa o Worker Cloudflare (0.1.0) com MCP Streamable HTTP, API REST, tradução IBGE <-> Comex Stat, validação JSON Schema, cache de 6 h/7 d, gerador OpenAPI 3.1, licença Apache-2.0 e testes unitários/ao vivo. | A `.gitignore`, A `LICENSE`, M `README.md`, M `ferramentas.json`, A `openapi.json`, A `package.json`, A `scripts/gerar-openapi.mjs`, A `src/codigos.js`, A `src/comexstat.js`, A `src/ferramentas.js`, A `src/index.js`, A `src/mcp.js`, A `src/rest.js`, A `src/validacao.js`, A `test/ao-vivo.test.js`, A `test/unidade.test.js`, A `wrangler.jsonc` |
| 2026-11-24 | `4c7acdd` | não | — | Commit inicial: propõe a interface das cinco ferramentas somente leitura em ferramentas.json, server.json e README.md. | A `README.md`, A `ferramentas.json`, A `server.json` |

## 5. Manifesto de cobertura para auditoria com código inteiro

| Conjunto | Arquivos | Linhas LF | Bytes LF | Caracteres UTF-8 |
| --- | ---: | ---: | ---: | ---: |
| Total versionado consolidado (exceto `docs/ATLAS.{json,md}`) | 21 | 4153 | 171454 | 170620 |
| Incluídos na auditoria textual | 19 | 3524 | 146234 | 145400 |
| — Incluídos sem testes | 17 | 2721 | 103977 | 103301 |
| — Incluídos somente testes | 2 | 803 | 42257 | 42099 |
| Excluídos da auditoria textual | 2 | 629 | 25220 | 25220 |

### Arquivos excluídos

- `LICENSE`: 202 linhas LF · 11342 bytes LF · 11342 caracteres UTF-8 — Texto integral padrão da Apache License 2.0 (202 linhas), sem lógica executável nem configuração.
- `package-lock.json`: 427 linhas LF · 13878 bytes LF · 13878 caracteres UTF-8 — Lockfile gerado automaticamente pelo npm para devDependencies (@types/node e typescript), sem lógica executável.

### Artefatos locais e dependências externas fora da cobertura

- `node_modules/`: Dependências locais ignoradas em .gitignore.
- `.wrangler/`: Estado local temporário do Wrangler ignorado em .gitignore.
- API pública do Comex Stat (https://api-comexstat.mdic.gov.br)
- Cloudflare Workers runtime (compatibility_date 2026-10-23) e Cache API (caches.default)
- TypeScript 7.x (tsc --noEmit via npm run typecheck)
- wrangler@4.166.0 (executado via npx --yes no script deploy)
- Node.js ESM (node:test, node:assert/strict, node:fs)
