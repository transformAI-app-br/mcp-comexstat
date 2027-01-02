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

// O que validar() confere em cada tipo. Ao ensinar uma palavra-chave nova a validar(), inclua-a aqui.
/** @type {Record<string, readonly string[]>} */
const PALAVRAS_POR_TIPO = {
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items', 'minItems', 'maxItems'],
  string: ['enum', 'pattern', 'minLength', 'maxLength'],
  boolean: [],
  integer: ['minimum', 'maximum'],
  number: ['minimum', 'maximum'],
};
const PALAVRAS_COMUNS = ['type', 'description', 'title'];

/** @type {ReadonlySet<string>} */
export const TIPOS_ENTRADA = new Set(Object.keys(PALAVRAS_POR_TIPO));
/** @type {ReadonlySet<string>} */
export const PALAVRAS_ENTRADA = new Set([...PALAVRAS_COMUNS, ...Object.values(PALAVRAS_POR_TIPO).flat()]);

/**
 * Lista o que o esquema de entrada promete e validar() ignoraria. Lista vazia: tudo é conferido.
 * @param {EsquemaJson} esquema
 * @param {string} [caminho]
 * @returns {string[]}
 */
export function verificarEsquemaEntrada(esquema, caminho = 'entrada') {
  /** @type {string[]} */
  const desvios = [];
  const { type: tipo } = esquema;
  const tipoValido = typeof tipo === 'string' && TIPOS_ENTRADA.has(tipo);
  if (tipo === undefined) desvios.push(`${caminho}: type ausente`);
  else if (!tipoValido) desvios.push(`${caminho}: type sem suporte: ${JSON.stringify(tipo)}`);

  const doTipo = tipoValido ? PALAVRAS_POR_TIPO[tipo] ?? [] : [...PALAVRAS_ENTRADA];
  for (const palavra of Object.keys(esquema)) {
    if (!PALAVRAS_COMUNS.includes(palavra) && !doTipo.includes(palavra)) desvios.push(`${caminho}: palavra-chave sem suporte: ${palavra}`);
  }
  if (esquema.additionalProperties !== undefined && typeof esquema.additionalProperties !== 'boolean') {
    desvios.push(`${caminho}: additionalProperties só tem suporte como true ou false`);
  }
  for (const [campo, sub] of Object.entries(esquema.properties ?? {})) {
    if (sub !== undefined) desvios.push(...verificarEsquemaEntrada(sub, `${caminho}.${campo}`));
  }
  if (esquema.items) desvios.push(...verificarEsquemaEntrada(esquema.items, `${caminho}[]`));
  return desvios;
}
