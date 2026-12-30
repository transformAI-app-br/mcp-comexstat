// Texto do campo content do MCP: os mesmos dados em formato curto, com o nome de cada campo uma vez só.
// Campo simples vira "chave: valor"; objeto simples vira "chave: a=1 | b=2"; lista de objetos simples vira tabela,
// com as colunas no cabeçalho e uma linha por item. É texto para leitura, não para ser interpretado como JSON.

/**
 * @param {unknown} valor
 * @returns {boolean}
 */
const simples = (valor) => valor === null || typeof valor !== 'object';

/**
 * @param {unknown} valor
 * @returns {valor is Record<string, unknown>}
 */
const objeto = (valor) => typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/**
 * @param {unknown} valor
 * @returns {valor is Record<string, unknown>}
 */
const objetoSimples = (valor) => objeto(valor) && Object.values(valor).every(simples);

/**
 * @param {unknown} valor
 * @returns {string}
 */
const celula = (valor) => (valor === null || valor === undefined ? '' : String(valor).replace(/\s+/g, ' '));

/**
 * @param {string} chave
 * @param {unknown} valor
 * @param {string} recuo
 * @returns {string[]}
 */
function campo(chave, valor, recuo) {
  if (valor === undefined) return [];
  if (simples(valor)) return [`${recuo}${chave}: ${celula(valor)}`];
  if (Array.isArray(valor)) {
    if (valor.every(simples)) return [`${recuo}${chave}: ${valor.length ? valor.map(celula).join(' | ') : '[]'}`];
    if (valor.every(objetoSimples)) {
      const colunas = [...new Set(valor.flatMap((item) => Object.keys(item)))];
      return [`${recuo}${chave} (${colunas.join(' | ')}):`, ...valor.map((item) => `${recuo} ${colunas.map((c) => celula(item[c])).join(' | ')}`)];
    }
    return [`${recuo}${chave}:`, ...valor.flatMap((item) => {
      if (!objeto(item)) return [`${recuo} - ${JSON.stringify(item)}`];
      const linhas = Object.entries(item).flatMap(([k, v]) => campo(k, v, `${recuo}   `));
      return linhas.map((linha, i) => (i === 0 ? `${recuo} - ${linha.slice(recuo.length + 3)}` : linha));
    })];
  }
  if (objetoSimples(valor)) return [`${recuo}${chave}: ${Object.entries(valor).map(([k, v]) => `${k}=${celula(v)}`).join(' | ')}`];
  return [`${recuo}${chave}:`, ...Object.entries(/** @type {Record<string, unknown>} */ (valor)).flatMap(([k, v]) => campo(k, v, `${recuo} `))];
}

/**
 * @param {Record<string, unknown>} dados
 * @returns {string}
 */
export function emTexto(dados) {
  return Object.entries(dados).flatMap(([chave, valor]) => campo(chave, valor, '')).join('\n');
}
