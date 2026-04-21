// ════════════════════════════════════════════════════════════
//  sw.js — Service Worker
//  Caché offline + alarma de notificación
// ════════════════════════════════════════════════════════════

const CACHE_NAME = 'bano-v2';
const CACHE_URLS = [
    '/',
    '/index.html',
    '/style.css',
    '/app.js',
    '/manifest.json',
    '/config.js',
    '/icons/icon.svg',
];

let alarmTimeout = null;

// ── Instalación ──────────────────────────────────────────────
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(CACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

// ── Activación ───────────────────────────────────────────────
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

// ── Fetch (cache-first para assets propios) ───────────────────
self.addEventListener('fetch', event => {
    const url = event.request.url;

    // Dejar pasar llamadas externas sin interceptar
    if (event.request.method !== 'GET')    return;
    if (url.includes('supabase.co'))       return;
    if (url.includes('jsdelivr.net'))      return;

    event.respondWith(
        caches.match(event.request).then(cached => {
            if (cached) return cached;
            return fetch(event.request).then(response => {
                if (response && response.ok) {
                    const clone = response.clone();
                    caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
                }
                return response;
            }).catch(() => cached);
        })
    );
});

// ── Mensajes desde la app ─────────────────────────────────────
self.addEventListener('message', event => {
    const { type, endsAt, mode } = event.data || {};

    if (type === 'SCHEDULE_ALARM') {
        if (alarmTimeout) clearTimeout(alarmTimeout);

        const delay = Math.max(0, new Date(endsAt).getTime() - Date.now());

        alarmTimeout = setTimeout(() => {
            alarmTimeout = null;

            const modeNames = {
                shower:       '🚿 Ducha rápida',
                normal:       '💩 Intestino normal',
                intermediate: '😰💩 Intestino intermedio',
                emergency:    '🔥💩☠️ Diablos, tienes problemas',
            };

            self.registration.showNotification('¡Baño libre! 🚽', {
                body:            '¡Oye! Ya terminó tu tiempo en el baño 🚽 ¡Libera el baño ya!',
                icon:            '/icons/icon.svg',
                badge:           '/icons/icon.svg',
                tag:             'bathroom-alarm',
                requireInteraction: true,
                renotify:        true,
                vibrate:         [300, 100, 300, 100, 600, 200, 600, 200, 600],
                data:            { mode, endsAt },
            });

            // Avisar a las ventanas abiertas para reproducir sonido
            self.clients
                .matchAll({ type: 'window', includeUncontrolled: true })
                .then(clients => clients.forEach(c => c.postMessage({ type: 'ALARM_FIRED', mode })));
        }, delay);
    }

    if (type === 'CANCEL_ALARM') {
        if (alarmTimeout) { clearTimeout(alarmTimeout); alarmTimeout = null; }
    }
});

// ── Click en notificación ─────────────────────────────────────
self.addEventListener('notificationclick', event => {
    event.notification.close();

    event.waitUntil(
        self.clients
            .matchAll({ type: 'window', includeUncontrolled: true })
            .then(clients => {
                const focused = clients.find(c => c.focused);
                const any     = clients[0];

                if (focused) {
                    focused.postMessage({ type: 'ALARM_CLICKED' });
                    return focused.focus();
                }
                if (any) {
                    any.postMessage({ type: 'ALARM_CLICKED' });
                    return any.focus();
                }
                return self.clients.openWindow('/');
            })
    );
});
