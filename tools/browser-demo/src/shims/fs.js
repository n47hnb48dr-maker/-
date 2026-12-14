'use strict';
// In-memory file system for uploaded files (lost when the page is reloaded).
const files = new Map();
const promises = {
  mkdir: async () => {}, writeFile: async (p, d) => { files.set(String(p), Buffer.from(d)); },
  readFile: async (p) => { if (!files.has(String(p))) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return files.get(String(p)); },
  rm: async (p) => { files.delete(String(p)); }, unlink: async (p) => { files.delete(String(p)); }, stat: async (p) => ({ size: files.get(String(p))?.length || 0 }),
};
module.exports = { promises, existsSync: (p) => files.has(String(p)), readFileSync: (p) => { if (!files.has(String(p))) throw new Error('ENOENT ' + p); return files.get(String(p)); }, readdirSync: () => [], writeFileSync: (p, d) => files.set(String(p), Buffer.from(d)), mkdirSync() {}, files };
