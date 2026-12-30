// Validação mínima de JSON Schema, só com o que as ferramentas usam.
import { ErroEntrada } from './codigos.js';

/** @typedef {import('./tipos.js').EsquemaJson} EsquemaJson */

/**
 * @param {EsquemaJson} esquema
 * @param {unknown} valor
 * @param {string} [caminho]
 * @returns {unknown}
 */
export function validar(esquema, valor, caminho = 'entrada') {
  if (esquema.type === 'object') {
    const entrada = valor === undefined || valor === null ? {} : valor;
    if (typeof entrada !== 'object' || Array.isArray(entrada)) throw new ErroEntrada(`${caminho} deve ser um objeto.`);
    const obj = /** @type {Record<string, unknown>} */ (entrada);
    const propriedades = esquema.properties ?? {};
    for (const campo of esquema.required ?? []) {
      if (obj[campo] === undefined) throw new ErroEntrada(`Falta o campo obrigatório "${campo}".`);
    }
    if (esquema.additionalProperties === false) {
      for (const campo of Object.keys(obj)) {
        if (!Object.hasOwn(propriedades, campo)) throw new ErroEntrada(`Campo desconhecido: "${campo}".`);
      }
    }
    for (const [campo, sub] of Object.entries(propriedades)) {
      if (sub !== undefined && obj[campo] !== undefined) validar(sub, obj[campo], campo);
    }
    return obj;
  }
  if (esquema.type === 'array') {
    if (!Array.isArray(valor)) throw new ErroEntrada(`"${caminho}" deve ser uma lista.`);
    if (esquema.maxItems !== undefined && valor.length > esquema.maxItems) throw new ErroEntrada(`"${caminho}" aceita no máximo ${esquema.maxItems} itens.`);
    if (esquema.minItems !== undefined && valor.length < esquema.minItems) throw new ErroEntrada(`"${caminho}" precisa de pelo menos ${esquema.minItems} item.`);
    if (esquema.items) {
      const esquemaItem = esquema.items;
      valor.forEach((item, i) => validar(esquemaItem, item, `${caminho}[${i}]`));
    }
    return valor;
  }
  if (esquema.type === 'string') {
    if (typeof valor !== 'string') throw new ErroEntrada(`"${caminho}" deve ser texto.`);
    if (esquema.enum && !esquema.enum.includes(valor)) throw new ErroEntrada(`"${caminho}" deve ser um de: ${esquema.enum.join(', ')}.`);
    if (esquema.pattern && !new RegExp(esquema.pattern).test(valor)) throw new ErroEntrada(`"${caminho}" com formato inválido: ${valor}.`);
    if (esquema.minLength !== undefined && valor.length < esquema.minLength) throw new ErroEntrada(`"${caminho}" muito curto.`);
    if (esquema.maxLength !== undefined && valor.length > esquema.maxLength) throw new ErroEntrada(`"${caminho}" muito longo.`);
    return valor;
  }
  if (esquema.type === 'boolean') {
    if (typeof valor !== 'boolean') throw new ErroEntrada(`"${caminho}" deve ser true ou false.`);
    return valor;
  }
  if (esquema.type === 'integer') {
    if (typeof valor !== 'number' || !Number.isInteger(valor)) throw new ErroEntrada(`"${caminho}" deve ser um número inteiro.`);
    if (esquema.minimum !== undefined && valor < esquema.minimum) throw new ErroEntrada(`"${caminho}" deve ser no mínimo ${esquema.minimum}.`);
    if (esquema.maximum !== undefined && valor > esquema.maximum) throw new ErroEntrada(`"${caminho}" deve ser no máximo ${esquema.maximum}.`);
    return valor;
  }
  if (esquema.type === 'number') {
    if (typeof valor !== 'number' || !Number.isFinite(valor)) throw new ErroEntrada(`"${caminho}" deve ser um número.`);
    if (esquema.minimum !== undefined && valor < esquema.minimum) throw new ErroEntrada(`"${caminho}" deve ser no mínimo ${esquema.minimum}.`);
    if (esquema.maximum !== undefined && valor > esquema.maximum) throw new ErroEntrada(`"${caminho}" deve ser no máximo ${esquema.maximum}.`);
    return valor;
  }
  return valor;
}

// Palavras-chave de JSON Schema que conferirEsquema confere (description e title são só documentação).
// Os outputSchema de ferramentas.json só podem usar estas: qualquer outra é apontada como erro, não ignorada.
export const PALAVRAS_ESQUEMA = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'pattern',
  'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'description', 'title',
]);

/**
 * @param {unknown} valor
 * @returns {string}
 */
function tipoJson(valor) {
  if (valor === null) return 'null';
  if (Array.isArray(valor)) return 'array';
  if (typeof valor === 'number') return Number.isInteger(valor) ? 'integer' : 'number';
  return typeof valor;
}

/**
 * Confere um valor contra um esquema de saída e devolve a lista de desvios (vazia quando confere).
 * Ao contrário de validar(), não corrige nem interrompe no primeiro erro: null não vale como objeto,
 * tipos podem vir em lista (["string", "null"]) e additionalProperties pode ser um esquema.
 * @param {EsquemaJson} esquema
 * @param {unknown} valor
 * @param {string} [caminho]
 * @returns {string[]}
 */
export function conferirEsquema(esquema, valor, caminho = '$') {
  /** @type {string[]} */
  const erros = [];
  for (const palavra of Object.keys(esquema)) {
    if (!PALAVRAS_ESQUEMA.has(palavra)) erros.push(`${caminho}: o esquema usa "${palavra}", que este validador não confere.`);
  }
  const tipo = tipoJson(valor);
  if (esquema.type !== undefined) {
    const aceitos = typeof esquema.type === 'string' ? [esquema.type] : esquema.type;
    const finito = typeof valor !== 'number' || Number.isFinite(valor);
    if (!finito || !(aceitos.includes(tipo) || (tipo === 'integer' && aceitos.includes('number')))) {
      erros.push(`${caminho}: esperado ${aceitos.join(' ou ')}, veio ${finito ? tipo : 'número não finito'}.`);
      return erros;
    }
  }
  if (esquema.enum && !(typeof valor === 'string' && esquema.enum.includes(valor))) erros.push(`${caminho}: deve ser um de ${esquema.enum.join(', ')}.`);
  if (typeof valor === 'string') {
    if (esquema.pattern && !new RegExp(esquema.pattern).test(valor)) erros.push(`${caminho}: formato inválido.`);
    if (esquema.minLength !== undefined && valor.length < esquema.minLength) erros.push(`${caminho}: menos de ${esquema.minLength} caracteres.`);
    if (esquema.maxLength !== undefined && valor.length > esquema.maxLength) erros.push(`${caminho}: mais de ${esquema.maxLength} caracteres.`);
  } else if (typeof valor === 'number') {
    if (esquema.minimum !== undefined && valor < esquema.minimum) erros.push(`${caminho}: abaixo de ${esquema.minimum}.`);
    if (esquema.maximum !== undefined && valor > esquema.maximum) erros.push(`${caminho}: acima de ${esquema.maximum}.`);
  } else if (Array.isArray(valor)) {
    if (esquema.minItems !== undefined && valor.length < esquema.minItems) erros.push(`${caminho}: menos de ${esquema.minItems} itens.`);
    if (esquema.maxItems !== undefined && valor.length > esquema.maxItems) erros.push(`${caminho}: mais de ${esquema.maxItems} itens.`);
    const esquemaItem = esquema.items;
    if (esquemaItem) valor.forEach((item, i) => erros.push(...conferirEsquema(esquemaItem, item, `${caminho}[${i}]`)));
  } else if (typeof valor === 'object' && valor !== null) {
    const objeto = /** @type {Record<string, unknown>} */ (valor);
    const propriedades = esquema.properties ?? {};
    for (const campo of esquema.required ?? []) {
      if (!Object.hasOwn(objeto, campo)) erros.push(`${caminho}.${campo}: falta o campo obrigatório.`);
    }
    for (const [campo, conteudo] of Object.entries(objeto)) {
      const declarado = Object.hasOwn(propriedades, campo) ? propriedades[campo] : undefined;
      if (declarado) erros.push(...conferirEsquema(declarado, conteudo, `${caminho}.${campo}`));
      else if (esquema.additionalProperties === false) erros.push(`${caminho}.${campo}: campo fora do esquema.`);
      else if (typeof esquema.additionalProperties === 'object') erros.push(...conferirEsquema(esquema.additionalProperties, conteudo, `${caminho}.${campo}`));
    }
  }
  return erros;
}
