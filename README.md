# 🚽 ¿Está ocupado el baño?

PWA móvil con salas independientes, perfiles con foto, reacciones en vivo, ranking semanal y alarma sonora.

---

## Setup en 5 minutos

### 1 — Crea un proyecto en Supabase

1. Ve a [supabase.com](https://supabase.com) y crea un proyecto gratuito.
2. Espera a que el proyecto esté activo (~1 min).

### 2 — Ejecuta todo el SQL de una vez

Ve a **SQL Editor** en el panel de Supabase y ejecuta:

```sql
-- ── Estado del baño (una fila por sala) ──────────────────────
CREATE TABLE public.bathroom_status (
    id                   BIGSERIAL    PRIMARY KEY,
    sala                 TEXT         NOT NULL DEFAULT 'default',
    is_occupied          BOOLEAN      NOT NULL DEFAULT FALSE,
    mode                 TEXT,
    ends_at              TIMESTAMPTZ,
    occupied_by_name     TEXT,
    occupied_by_session  TEXT,
    updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
ALTER TABLE public.bathroom_status ENABLE ROW LEVEL SECURITY;
CREATE POLICY "publico" ON public.bathroom_status FOR ALL USING (true) WITH CHECK (true);
ALTER PUBLICATION supabase_realtime ADD TABLE public.bathroom_status;

-- ── Usuarios (apodo + foto por sala) ─────────────────────────
CREATE TABLE public.usuarios (
    device_id    TEXT         PRIMARY KEY,
    sala         TEXT         NOT NULL DEFAULT 'default',
    apodo        TEXT         NOT NULL,
    foto_base64  TEXT,
    last_seen    TIMESTAMPTZ  DEFAULT NOW()
);
ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
CREATE POLICY "publico" ON public.usuarios FOR ALL USING (true) WITH CHECK (true);
ALTER PUBLICATION supabase_realtime ADD TABLE public.usuarios;

-- ── Historial de usos (para conteo diario y ranking) ─────────
CREATE TABLE public.bathroom_history (
    id               BIGSERIAL    PRIMARY KEY,
    sala             TEXT         NOT NULL DEFAULT 'default',
    mode             TEXT,
    used_by_device   TEXT,
    used_by_name     TEXT,
    duration_seconds INTEGER,
    occupied_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX ON bathroom_history (sala, occupied_at);
ALTER TABLE public.bathroom_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY "publico" ON public.bathroom_history FOR ALL USING (true) WITH CHECK (true);
ALTER PUBLICATION supabase_realtime ADD TABLE bathroom_history;

-- ── Fila inicial para la sala "default" ──────────────────────
-- (la app crea nuevas filas automáticamente para cada sala nueva)
INSERT INTO public.bathroom_status (id, is_occupied)
VALUES (1, FALSE);

-- Permitir acceso público (sin login, red de confianza interna)
ALTER TABLE public.bathroom_status ENABLE ROW LEVEL SECURITY;

CREATE POLICY "acceso_publico" ON public.bathroom_status
    FOR ALL USING (true) WITH CHECK (true);

-- Habilitar Realtime para la tabla
ALTER PUBLICATION supabase_realtime ADD TABLE public.bathroom_status;
```

### 3 — Configura `config.js`

1. Abre `config.js` en el proyecto.
2. Ve a tu proyecto Supabase → **Settings → API**.
3. Copia el **Project URL** y el **anon public key** y pégalos:

```js
const SUPABASE_URL     = 'https://xxxxxxxxxxxx.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOi...';
```

### 4 — Sirve la app con HTTPS

La PWA requiere HTTPS para Service Workers y notificaciones push.

**Opción A — red local con mkcert (recomendado para casa):**
```bash
npx serve . --ssl-cert cert.pem --ssl-key key.pem
```
o simplemente:
```bash
npx serve .
```
y accede desde el mismo PC (localhost funciona sin HTTPS para SW).

**Opción B — deploy gratuito en Netlify / Vercel / Cloudflare Pages:**
Arrastra la carpeta al panel de Netlify y listo.

**Opción C — GitHub Pages:**
Sube el repo, activa Pages, y comparte la URL `https://tuusuario.github.io/repo/`.

### 5 — Instala la app en el móvil

En Chrome (Android) o Safari (iOS):
- Abre la URL en el navegador del móvil.
- Toca **"Agregar a pantalla de inicio"**.
- ¡Listo! Ahora funciona como app nativa con notificaciones.

---

## Íconos PNG (opcional para máxima compatibilidad)

El SVG funciona en la mayoría de navegadores modernos.  
Para generar los PNGs de 192×512 px, abre `icons/generate.html` en un navegador y descárgalos.

---

## Cómo funciona

| Estado | Color | Botón |
|--------|-------|-------|
| Libre  | 🟢 Verde | Toca para ocupar |
| Ocupado | 🔴 Rojo | Cuenta regresiva visible para todos |

**Modos de ocupación:**

| Emoji | Nombre | Tiempo |
|-------|--------|--------|
| 🚿 | Ducha rápida | 12 min |
| 💩 | Intestino normal | 6 min |
| 🔥💩 | Emergencia digestiva | 25 min |

- El baño se libera automáticamente al terminar el tiempo.
- El usuario que lo ocupó recibe una notificación push + alarma sonora al vencer el tiempo.
- La notificación funciona aunque la app esté en segundo plano.
- El apodo se guarda en `localStorage` (sin registro ni login).

---

## Estructura

```
.
├── index.html      — App shell
├── style.css       — Estilos (mobile-first)
├── app.js          — Lógica de la app
├── sw.js           — Service Worker (caché offline + alarmas)
├── manifest.json   — PWA manifest
├── config.js       — ← PON AQUÍ TUS CREDENCIALES DE SUPABASE
└── icons/
    ├── icon.svg
    ├── icon-192.png  (generar con icons/generate.html)
    └── icon-512.png  (generar con icons/generate.html)
```
