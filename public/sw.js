// Service worker: deixa o app instalável, abre e funciona sem internet e mostra os avisos (push).
// * No build (vite.config.js) a lista de TODOS os arquivos do app entra em ARQUIVOS: tudo fica guardado
//   no aparelho na instalação, inclusive o que só é usado depois (prova para imprimir, lista em PDF).
// * Arquivos com hash no nome (assets/): usa o guardado (nunca mudam).
// * Páginas e demais arquivos: tenta a rede por poucos segundos; sinal fraco ou sem internet, usa o guardado.
// Não intercepta nada do Supabase (outra origem) nem envios (POST).
const VERSAO = 'pemt-v7-3-__BUILD__';
const ARQUIVOS = /*__PRECACHE__*/[];
const PRAZO_REDE = 4000;

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSAO)
      .then(c => Promise.all(['./', ...ARQUIVOS].map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function redeComPrazo(r) {
  return new Promise((ok, falha) => {
    const h = setTimeout(() => falha(new Error('tempo')), PRAZO_REDE);
    fetch(r).then(res => { clearTimeout(h); ok(res); }, err => { clearTimeout(h); falha(err); });
  });
}
const guardar = (r, res) => { if (res && res.ok) { const copia = res.clone(); caches.open(VERSAO).then(c => c.put(r, copia)); } return res; };
const paginaGuardada = r => caches.match(r, { ignoreSearch: true })
  .then(m => m || caches.match(new URL(r.url).pathname.includes('/admin') ? './admin/index.html' : './index.html'))
  .then(m => m || caches.match('./'));

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const url = new URL(r.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/assets/')) {
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => guardar(r, res))));
    return;
  }
  e.respondWith(
    redeComPrazo(r)
      .then(res => guardar(r, res))
      .catch(() => (r.mode === 'navigate' ? paginaGuardada(r) : caches.match(r, { ignoreSearch: true })).then(m => m || Response.error()))
  );
});

// ---------- Avisos (push) ----------
// Conteúdo enviado pela função enviar-push: { titulo, corpo, url, tag }
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { corpo: e.data ? e.data.text() : '' }; }
  const titulo = d.titulo || 'Treinamento PEMT';
  const opcoes = {
    body: d.corpo || '',
    icon: './icon-192.png',
    badge: './badge-96.png',
    tag: d.tag || 'agenda',
    renotify: true,
    lang: 'pt-BR',
    data: { url: d.url || './' }
  };
  e.waitUntil(Promise.all([
    self.registration.showNotification(titulo, opcoes),
    // App aberto: atualiza a lista de agendados na hora
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then(cs => cs.forEach(c => c.postMessage({ tipo: 'aviso', dados: d })))
  ]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const alvo = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope);
  if (alvo.origin !== self.location.origin) alvo.href = self.registration.scope;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
      const app = cs.find(c => new URL(c.url).origin === alvo.origin && !new URL(c.url).pathname.includes('/admin'));
      if (app) {
        app.postMessage({ tipo: 'abrir', url: alvo.href });
        return app.focus();
      }
      return self.clients.openWindow(alvo.href);
    })
  );
});
