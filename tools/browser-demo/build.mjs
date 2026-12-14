import * as esbuild from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
const D = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(D, '../..');
const S = (f) => path.join(D, 'src/shims', f);
const REDIRECT = {
  [path.join(REPO, 'server/db.js')]: path.join(D, 'src/db-pglite.js'),
  [path.join(REPO, 'server/lib/realtime.js')]: S('realtime.js'),
};
const BARE = {
  fastify: S('fastify.js'), pg: S('empty.js'), nodemailer: S('nodemailer.js'), 'web-push': S('webpush.js'),
  pdfkit: path.join(REPO, 'node_modules/pdfkit/js/pdfkit.standalone.js'),
  'node:crypto': S('crypto.js'), crypto: S('crypto.js'), 'node:fs': S('fs.js'), fs: S('fs.js'), 'node:fs/promises': S('fs-promises.js'), 'fs/promises': S('fs-promises.js'),
  'node:path': path.join(D, 'node_modules/path-browserify/index.js'), path: path.join(D, 'node_modules/path-browserify/index.js'),
  'node:events': path.join(D, 'node_modules/events/events.js'), events: path.join(D, 'node_modules/events/events.js'),
  buffer: path.join(D, 'node_modules/buffer/index.js'), 'node:buffer': path.join(D, 'node_modules/buffer/index.js'),
  __DB__: path.join(D, 'src/db-pglite.js'),
};
const EMPTY_NODE = /^(node:)?(readline|http|https|net|tls|os|child_process|worker_threads|url|util|stream|zlib|module|perf_hooks|async_hooks|diagnostics_channel|string_decoder|querystring|assert|dns|v8|vm)$/;
const plugin = {
  name: 'demo',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => {
      if (BARE[a.path]) return { path: BARE[a.path] };
      if (/^@fastify\//.test(a.path)) return { path: S('plugin-stub.js') };
      if (EMPTY_NODE.test(a.path)) return { path: S('empty.js') };
      if (a.path.startsWith('.') || a.path.startsWith('/')) {
        let abs = path.resolve(a.resolveDir, a.path);
        for (const c of [abs, abs + '.js']) if (REDIRECT[c]) return { path: REDIRECT[c] };
      }
      return undefined;
    });
    b.onLoad({ filter: /server\/app\.js$/ }, (a) => {
      let src = fs.readFileSync(a.path, 'utf8');
      const names = fs.readdirSync(path.join(REPO, 'server/routes')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
      const map = '({' + names.map((n) => `'${n}': () => require('./routes/${n}.js')`).join(',') + '})';
      const before = src;
      src = src.replace('require(`./routes/${r}`)', `${map}[r]()`);
      if (src === before) throw new Error('app.js patch failed');
      return { contents: src, loader: 'js' };
    });
    b.onLoad({ filter: /server\/lib\/pdf\.js$/ }, (a) => {
      let src = fs.readFileSync(a.path, 'utf8');
      src = src.replace("doc.registerFont('r', FONT); doc.registerFont('b', BOLD);", "doc.registerFont('r', globalThis.__DEMO_FONTS.r); doc.registerFont('b', globalThis.__DEMO_FONTS.b);");
      src = src.replace('function render(', 'async function render(o) { await globalThis.__loadDemoFonts(); return render0(o); }\nfunction render0(');
      if (!src.includes('render0') || !src.includes('__DEMO_FONTS.r')) throw new Error('pdf.js patch failed');
      return { contents: src, loader: 'js' };
    });
  },
};
await esbuild.build({
  entryPoints: [path.join(D, 'src/server-entry.js')], bundle: true, format: 'iife', globalName: 'DavylenServer', platform: 'browser',
  outfile: path.join(D, 'out/server.js'), plugins: [plugin], minify: !process.env.DEV, sourcemap: false, target: 'es2022',
  define: { 'import.meta.url': 'location.href', __dirname: '"/app/server"', __filename: '"/app/server/x.js"', 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
  loader: { '.sql': 'text' }, legalComments: 'none',
});
console.log('server bundle', fs.statSync(path.join(D, 'out/server.js')).size);
