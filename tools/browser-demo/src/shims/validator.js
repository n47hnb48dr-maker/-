'use strict';
// Interpreting JSON-schema validator for pages whose content security policy forbids eval (Ajv
// compiles schemas with new Function). Covers the keywords Davylen's routes use, with Ajv's
// Fastify defaults: coerceTypes 'array', removeAdditional, useDefaults.
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const fits = (v, t) => { const k = typeOf(v); return k === t || (t === 'number' && k === 'integer'); };
function coerce(v, t) {
  const k = typeOf(v);
  if (k === 'array' && t !== 'array') { if (v.length === 1) return coerce(v[0], t); return undefined; }
  switch (t) {
    case 'string': if (k === 'number' || k === 'integer' || k === 'boolean') return String(v); if (k === 'null') return ''; break;
    case 'number': case 'integer': {
      let n;
      if (k === 'string' && v !== '' && Number.isFinite(+v)) n = +v; else if (k === 'boolean') n = v ? 1 : 0; else if (k === 'null') n = 0;
      if (n !== undefined && (t === 'number' || Number.isInteger(n))) return n; break;
    }
    case 'boolean': if (v === 'true' || v === 1) return true; if (v === 'false' || v === 0 || v === null) return false; break;
    case 'null': if (v === '' || v === 0 || v === false) return null; break;
    case 'array': return [v];
  }
  return undefined;
}
const len = (s) => [...s].length;
function check(schema, value, path, errors) {
  // returns [ok, value]
  if (!schema || typeof schema !== 'object') return [true, value];
  const types = schema.type ? [].concat(schema.type) : null;
  if (types && !types.some((t) => fits(value, t))) {
    let c;
    for (const t of types) { c = coerce(value, t); if (c !== undefined) break; }
    if (c === undefined) { errors.push({ instancePath: path, message: `must be ${types.join(',')}`, params: {} }); return [false, value]; }
    value = c;
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) { errors.push({ instancePath: path, message: 'must be equal to one of the allowed values', params: {} }); return [false, value]; }
  if (typeof value === 'string') {
    if (schema.maxLength !== undefined && len(value) > schema.maxLength) { errors.push({ instancePath: path, message: `must NOT have more than ${schema.maxLength} characters`, params: {} }); return [false, value]; }
    if (schema.minLength !== undefined && len(value) < schema.minLength) { errors.push({ instancePath: path, message: `must NOT have fewer than ${schema.minLength} characters`, params: {} }); return [false, value]; }
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) { errors.push({ instancePath: path, message: `must match pattern "${schema.pattern}"`, params: {} }); return [false, value]; }
    if (schema.format === 'email' && !EMAIL.test(value)) { errors.push({ instancePath: path, message: 'must match format "email"', params: {} }); return [false, value]; }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) { errors.push({ instancePath: path, message: `must be >= ${schema.minimum}`, params: {} }); return [false, value]; }
    if (schema.maximum !== undefined && value > schema.maximum) { errors.push({ instancePath: path, message: `must be <= ${schema.maximum}`, params: {} }); return [false, value]; }
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) { errors.push({ instancePath: path, message: `must be > ${schema.exclusiveMinimum}`, params: {} }); return [false, value]; }
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) { errors.push({ instancePath: path, message: `must NOT have more than ${schema.maxItems} items`, params: {} }); return [false, value]; }
    if (schema.minItems !== undefined && value.length < schema.minItems) { errors.push({ instancePath: path, message: `must NOT have fewer than ${schema.minItems} items`, params: {} }); return [false, value]; }
    if (schema.items) for (let i = 0; i < value.length; i++) { const [ok, v] = check(schema.items, value[i], `${path}/${i}`, errors); if (!ok) return [false, value]; value[i] = v; }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties || {};
    if (schema.additionalProperties === false) for (const k of Object.keys(value)) if (!(k in props)) delete value[k];
    for (const [k, s] of Object.entries(props)) {
      if (value[k] === undefined) { if (s && s.default !== undefined) value[k] = JSON.parse(JSON.stringify(s.default)); continue; }
      const [ok, v] = check(s, value[k], `${path}/${k}`, errors); if (!ok) return [false, value]; value[k] = v;
    }
    for (const r of schema.required || []) if (value[r] === undefined) { errors.push({ instancePath: path, message: `must have required property '${r}'`, params: { missingProperty: r } }); return [false, value]; }
  }
  return [true, value];
}
function compile(schema) {
  const fn = (data) => { const errors = []; const [ok] = check(schema, data, '', errors); fn.errors = ok ? null : errors; return ok; };
  return fn;
}
module.exports = { compile };
