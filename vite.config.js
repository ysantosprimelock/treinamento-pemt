import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Depois do build: grava no sw.js a lista de todos os arquivos publicados, para o app inteiro
// ficar guardado no aparelho e funcionar sem internet (ver public/sw.js).
function listaParaOffline() {
  let pasta = 'dist';
  return {
    name: 'lista-para-offline',
    apply: 'build',
    configResolved(c) { pasta = path.resolve(c.root, c.build.outDir); },
    closeBundle() {
      const sw = path.join(pasta, 'sw.js');
      if (!fs.existsSync(sw)) return;
      const arquivos = [];
      const andar = d => {
        for (const n of fs.readdirSync(d)) {
          const p = path.join(d, n);
          if (fs.statSync(p).isDirectory()) andar(p);
          else arquivos.push(path.relative(pasta, p).split(path.sep).join('/'));
        }
      };
      andar(pasta);
      const lista = arquivos.filter(a => a !== 'sw.js' && !a.endsWith('.map') && a !== 'CNAME').sort().map(a => './' + a);
      const hash = crypto.createHash('sha256');
      for (const a of lista) hash.update(a).update(fs.readFileSync(path.join(pasta, a.slice(2))));
      const texto = fs.readFileSync(sw, 'utf8')
        .replace('/*__PRECACHE__*/[]', JSON.stringify(lista))
        .replace('__BUILD__', hash.digest('hex').slice(0, 10));
      fs.writeFileSync(sw, texto);
    }
  };
}

// base './' faz o app funcionar em https://<usuario>.github.io/<repositorio>/ e no domínio próprio.
// Duas páginas: o app do instrutor (index.html) e o painel admin (admin/index.html).
export default defineConfig({
  base: './',
  plugins: [react(), listaParaOffline()],
  build: {
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin/index.html', import.meta.url))
      }
    }
  }
});
