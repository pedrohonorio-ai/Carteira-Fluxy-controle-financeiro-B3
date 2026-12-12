/**
 * Service worker do Fluxy (PWA).
 *
 * Regras de cache — segurança e frescor antes de economia de rede:
 * - NUNCA cachear `/api/*` (dados de mercado e IA) nem nenhuma resposta
 *   de requisição autenticada (com header Authorization). O proxy de
 *   mercado já tem cache no servidor (20 min); cachear no cliente
 *   esconderia dados de outro usuário ou dados vencidos.
 * - Navegação (HTML): network-first, com fallback para o cache — o usuário
 *   nunca fica preso numa versão antiga do app, nem sem rede.
 * - Arquivos estáticos do build (JS/CSS/imagens, mesmo domínio):
 *   stale-while-revalidate — serve o cache e atualiza em segundo plano.
 *
 * Fluxo de atualização: quando um service worker novo é instalado, a
 * página mostra "Nova versão disponível" (ver PwaUpdateBanner). Ao tocar
 * em "Atualizar", a página envia { type: 'SKIP_WAITING' }, o worker novo
 * assume e a página recarrega. Sem isso, o navegador só trocaria de
 * versão quando todas as abas fechassem — o usuário ficaria preso na
 * versão antiga sem saber.
 *
 * Versionar: a cada mudança neste arquivo, subir o número de CACHE_NAME.
 * Cache antigo é apagado no evento `activate`.
 */

const CACHE_NAME = 'fluxy-v1';
const PRECACHE_URLS = ['/', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isApiRequest(url) {
  return url.pathname.startsWith('/api/');
}

function isAuthenticated(request) {
  return request.headers.has('Authorization');
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // API e requisições autenticadas: rede sempre, sem tocar no cache.
  if (isApiRequest(url) || isAuthenticated(request) || url.origin !== self.location.origin) {
    event.respondWith(fetch(request));
    return;
  }

  // Navegação: network-first (nunca servir HTML velho), fallback ao cache.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('/'))),
    );
    return;
  }

  // Estáticos do mesmo domínio: stale-while-revalidate.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
