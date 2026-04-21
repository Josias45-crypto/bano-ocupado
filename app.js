// ════════════════════════════════════════════════════════════
//  app.js — ¿Está ocupado el baño?
//
//  SQL ADICIONAL REQUERIDO EN SUPABASE (tabla nueva):
//  ──────────────────────────────────────────────────
//  CREATE TABLE public.bathroom_history (
//      id               BIGSERIAL PRIMARY KEY,
//      sala             TEXT        NOT NULL DEFAULT 'default',
//      mode             TEXT,
//      used_by_device   TEXT,
//      used_by_name     TEXT,
//      duration_seconds INTEGER,
//      occupied_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
//  );
//  CREATE INDEX ON bathroom_history (sala, occupied_at);
//  ALTER TABLE public.bathroom_history ENABLE ROW LEVEL SECURITY;
//  CREATE POLICY "publico" ON public.bathroom_history
//      FOR ALL USING (true) WITH CHECK (true);
//  ALTER PUBLICATION supabase_realtime ADD TABLE bathroom_history;
// ════════════════════════════════════════════════════════════

// ── Constantes ──────────────────────────────────────────────
const TABLE         = 'bathroom_status';
const TABLE_USERS   = 'usuarios';
const TABLE_HISTORY = 'bathroom_history';

const MODES = {
    shower:       { emoji: '🚿',      name: 'Ducha rápida',              seconds: 900  },
    normal:       { emoji: '💩',      name: 'Intestino normal',          seconds: 420  },
    intermediate: { emoji: '😰💩',    name: 'Intestino intermedio',      seconds: 600  },
    emergency:    { emoji: '🔥💩☠️',  name: 'Diablos, tienes problemas', seconds: 900  },
};

// Mensajes graciosos que rotan durante la cuenta regresiva
const FUNNY_MESSAGES = [
    ({ name }) => `Aguanta... ya casi sale 🙏`,
    ({ name }) => `¿Todo bien ahí adentro, ${name}? 👀`,
    ({ mins }) => `El baño lleva ${mins} min secuestrado 💀`,
    ()         => `Modo meditación activado 🧘`,
    ()         => `Señal de vida: ninguna 📡`,
    ({ name }) => `${name} y el inodoro: historia de amor 💕`,
    ()         => `El inodoro está tomado como rehén 🚽`,
    ()         => `¿Quizás se cayó ahí adentro? 😬`,
    ()         => `Por favor no contengas la respiración 🤢`,
    ({ name }) => `${name} en modo ermitaño 🏔️`,
    ()         => `Filosofando en el trono 📚`,
    ()         => `WiFi dentro del baño: 0 barras 📡`,
    ()         => `Esperanza: poca. Paciencia: obligatoria.`,
    ({ name }) => `${name} necesita su espacio ✨`,
];

const REACTION_EMOJIS = ['💀', '🤢', '😂', '🙏', '🚨'];

// ── Estado global ────────────────────────────────────────────
let sbClient       = null;
let realtimeChannel = null;
let usersChannel   = null;

let currentStatus  = null;
let wasOccupied    = false;   // para detectar transición libre→ocupado
let occupiedStartedAt = null; // timestamp de inicio de la ocupación actual

let countdownTimer   = null;
let alarmBannerTimer = null;
let funnyMsgInterval = null;
let funnyMsgIndex    = 0;
let lastSeenInterval = null;

let activeSala   = null;
let currentUser  = null;     // { deviceId, apodo, foto }
let usersInSala  = [];

let tempPhotoBase64  = null;
let isEditingProfile = false;

// ════════════════════════════════════════════════════════════
//  ARRANQUE
// ════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', init);

function init() {
    if (typeof SUPABASE_URL === 'undefined' || SUPABASE_URL.includes('YOUR_PROJECT')) {
        showConfigError();
        return;
    }

    sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    registerSW();
    setupSWMessages();
    requestNotifPermission();

    activeSala = getSala();
    if (!activeSala) {
        showSalaModal();
    } else {
        checkProfile();
    }
}

// ════════════════════════════════════════════════════════════
//  SERVICE WORKER
// ════════════════════════════════════════════════════════════
async function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    try { await navigator.serviceWorker.register('/sw.js'); }
    catch (e) { console.warn('[SW]', e); }
}

function setupSWMessages() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', ({ data }) => {
        if (!data) return;
        if (data.type === 'ALARM_FIRED' || data.type === 'ALARM_CLICKED') {
            playAlarmSound();
            showAlarmBanner();
        }
        if (data.type === 'FREE_BATHROOM') freeBathroom();
    });
}

async function swPost(msg) {
    if (!('serviceWorker' in navigator)) return;
    try { (await navigator.serviceWorker.ready).active?.postMessage(msg); }
    catch {}
}

// ════════════════════════════════════════════════════════════
//  NOTIFICACIONES
// ════════════════════════════════════════════════════════════
async function requestNotifPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') await Notification.requestPermission();
}

// ════════════════════════════════════════════════════════════
//  SALA
// ════════════════════════════════════════════════════════════
function getSala() {
    const fromURL = new URLSearchParams(window.location.search).get('sala');
    return normalizeSala(fromURL) || normalizeSala(localStorage.getItem('bano_sala')) || null;
}

function setSala(raw) {
    activeSala = normalizeSala(raw);
    localStorage.setItem('bano_sala', activeSala);
    const url = new URL(window.location);
    url.searchParams.set('sala', activeSala);
    history.replaceState({}, '', url);
}

function normalizeSala(s) {
    if (!s) return null;
    const clean = s.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '').slice(0, 30);
    return clean || null;
}

function showSalaModal() {
    el('modal-sala').classList.remove('hidden');
    setTimeout(() => el('input-sala').focus(), 120);
}

el('btn-enter-sala').addEventListener('click', enterSala);
el('input-sala').addEventListener('keydown', e => { if (e.key === 'Enter') enterSala(); });

function enterSala() {
    const raw = el('input-sala').value.trim();
    if (!raw) { el('input-sala').focus(); return; }
    setSala(raw);
    el('modal-sala').classList.add('hidden');
    checkProfile();
}

// ════════════════════════════════════════════════════════════
//  PERFIL DE USUARIO
// ════════════════════════════════════════════════════════════
function getOrCreateDeviceId() {
    // Migrar desde clave antigua si existe
    let id = localStorage.getItem('bano_device_id')
           || localStorage.getItem('bano_session_id');
    if (!id) {
        id = crypto.randomUUID?.()
            ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    localStorage.setItem('bano_device_id', id);
    return id;
}

function loadProfileFromStorage() {
    const deviceId = getOrCreateDeviceId();
    // Migrar apodo de clave antigua
    const apodo = localStorage.getItem('bano_apodo')
               || localStorage.getItem('bano_nickname')
               || null;
    const foto = localStorage.getItem('bano_foto') || null;
    if (!apodo) return null;
    return { deviceId, apodo, foto };
}

function checkProfile() {
    const profile = loadProfileFromStorage();
    if (!profile) {
        showProfileModal(false);
    } else {
        currentUser = profile;
        upsertUser().then(startApp);
    }
}

function showProfileModal(editing = false) {
    isEditingProfile = editing;
    el('profile-modal-title').textContent = editing
        ? 'Editar perfil ⚙️'
        : '¡Configura tu perfil! 👤';
    el('btn-save-profile').textContent = editing
        ? 'Guardar cambios ✅'
        : 'Entrar al baño 🚽';
    el('btn-cancel-profile').classList.toggle('hidden', !editing);

    if (editing && currentUser) {
        el('input-profile-name').value = currentUser.apodo || '';
        if (currentUser.foto) showPhotoPreview(currentUser.foto);
        else clearPhotoPreview();
    } else {
        el('input-profile-name').value = '';
        clearPhotoPreview();
    }
    tempPhotoBase64 = null;
    el('modal-profile').classList.remove('hidden');
    setTimeout(() => el('input-profile-name').focus(), 120);
}

function hideProfileModal() {
    el('modal-profile').classList.add('hidden');
    tempPhotoBase64 = null;
}

function showPhotoPreview(src) {
    el('profile-preview-img').src = src;
    el('profile-preview-img').classList.remove('hidden');
    el('profile-avatar-placeholder').classList.add('hidden');
}

function clearPhotoPreview() {
    el('profile-preview-img').src = '';
    el('profile-preview-img').classList.add('hidden');
    el('profile-avatar-placeholder').classList.remove('hidden');
}

// Comprime foto a 200×200 JPEG calidad 0.7 antes de guardar
function compressPhoto(file) {
    return new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = e => {
            const img = new Image();
            img.onload = () => {
                const size = 200;
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = size;
                const ctx = canvas.getContext('2d');
                // Crop cuadrado centrado
                const min = Math.min(img.width, img.height);
                const sx  = (img.width  - min) / 2;
                const sy  = (img.height - min) / 2;
                ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
                resolve(canvas.toDataURL('image/jpeg', 0.7));
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

el('input-photo').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
        tempPhotoBase64 = await compressPhoto(file);
        showPhotoPreview(tempPhotoBase64);
    } catch (err) {
        console.warn('[Photo]', err);
    }
    e.target.value = ''; // reset so same file can be re-picked
});

el('btn-save-profile').addEventListener('click', saveProfile);
el('input-profile-name').addEventListener('keydown', e => { if (e.key === 'Enter') saveProfile(); });
el('btn-cancel-profile').addEventListener('click', hideProfileModal);

async function saveProfile() {
    const apodo = el('input-profile-name').value.trim();
    if (!apodo) { el('input-profile-name').focus(); return; }

    const foto = tempPhotoBase64
        || (isEditingProfile ? currentUser?.foto : null)
        || null;

    localStorage.setItem('bano_apodo', apodo);
    localStorage.setItem('bano_nickname', apodo); // backward compat
    if (foto) localStorage.setItem('bano_foto', foto);
    else if (!isEditingProfile) localStorage.removeItem('bano_foto');

    currentUser = { deviceId: getOrCreateDeviceId(), apodo, foto };
    tempPhotoBase64 = null;

    hideProfileModal();
    el('user-name').textContent = `👤 ${apodo}`;

    if (sbClient && activeSala) {
        await upsertUser();
        if (isEditingProfile) {
            loadUsers(); // refrescar lista de usuarios
        } else {
            startApp();
        }
    }
}

// Upsert del usuario en la tabla 'usuarios' de Supabase
async function upsertUser() {
    if (!sbClient || !activeSala || !currentUser) return;
    try {
        await sbClient.from(TABLE_USERS).upsert({
            device_id:   currentUser.deviceId,
            sala:        activeSala,
            apodo:       currentUser.apodo,
            foto_base64: currentUser.foto || null,
            last_seen:   new Date().toISOString(),
        }, { onConflict: 'device_id' });
    } catch (e) {
        console.warn('[DB] upsertUser:', e);
    }
}

// Actualiza last_seen cada 30 s para el indicador de online/offline
function startLastSeenUpdater() {
    if (lastSeenInterval) clearInterval(lastSeenInterval);
    const update = () => {
        if (!sbClient || !currentUser || !activeSala) return;
        sbClient.from(TABLE_USERS)
            .update({ last_seen: new Date().toISOString() })
            .eq('device_id', currentUser.deviceId)
            .then(() => {});
    };
    update();
    lastSeenInterval = setInterval(update, 30_000);
}

// ════════════════════════════════════════════════════════════
//  ARRANQUE DE APP
// ════════════════════════════════════════════════════════════
function startApp() {
    el('user-name').textContent = `👤 ${currentUser.apodo}`;

    // Realtime primero, luego fetch inicial para no perder eventos
    subscribeRealtime();
    subscribeUsers();
    loadStatus();
    loadUsers();
    loadTodayCount();
    startLastSeenUpdater();
}

// ════════════════════════════════════════════════════════════
//  SUPABASE — Realtime
// ════════════════════════════════════════════════════════════

// Canal principal: cambios de estado del baño + reacciones broadcast
function subscribeRealtime() {
    if (realtimeChannel) sbClient.removeChannel(realtimeChannel);

    realtimeChannel = sbClient
        .channel(`bano-sala-${activeSala}`)
        .on('postgres_changes', {
            event:  '*',
            schema: 'public',
            table:  TABLE,
            filter: `sala=eq.${activeSala}`,
        }, ({ new: row }) => onStatusChange(row))
        .on('broadcast', { event: 'reaction' }, ({ payload }) => {
            // Mostrar reacción de otros usuarios (ignorar la propia)
            if (payload.from !== currentUser?.deviceId) {
                showFloatingReaction(payload.emoji);
            }
        })
        .subscribe(status => {
            if (status === 'SUBSCRIBED')    setConn('connected');
            if (status === 'CHANNEL_ERROR') {
                setConn('error');
                setTimeout(subscribeRealtime, 6000);
            }
        });
}

// Canal de usuarios: actualizaciones del listado de la sala
function subscribeUsers() {
    if (usersChannel) sbClient.removeChannel(usersChannel);

    usersChannel = sbClient
        .channel(`users-sala-${activeSala}`)
        .on('postgres_changes', {
            event:  '*',
            schema: 'public',
            table:  TABLE_USERS,
            filter: `sala=eq.${activeSala}`,
        }, () => loadUsers())
        .subscribe();
}

// ════════════════════════════════════════════════════════════
//  SUPABASE — CRUD del estado del baño
// ════════════════════════════════════════════════════════════
async function loadStatus() {
    setConn('connecting');
    try {
        let { data, error } = await sbClient
            .from(TABLE)
            .select('*')
            .eq('sala', activeSala)
            .maybeSingle();

        // Primera vez que se usa esta sala: crear fila
        if (!data && !error) {
            const res = await sbClient
                .from(TABLE)
                .insert({ sala: activeSala, is_occupied: false })
                .select()
                .single();
            if (res.error) throw res.error;
            data = res.data;
        } else if (error) {
            throw error;
        }

        // Re-programar alarma si soy el ocupante activo
        if (data.is_occupied && data.occupied_by_session === currentUser?.deviceId && data.ends_at) {
            const remaining = new Date(data.ends_at).getTime() - Date.now();
            if (remaining > 0) scheduleAlarm(data.ends_at, data.mode);
        }

        onStatusChange(data);
    } catch (e) {
        console.error('[DB] loadStatus:', e);
        setConn('error');
    }
}

async function loadUsers() {
    if (!activeSala || !sbClient) return;
    try {
        const { data } = await sbClient
            .from(TABLE_USERS)
            .select('device_id, apodo, foto_base64, last_seen')
            .eq('sala', activeSala)
            .order('last_seen', { ascending: false });

        usersInSala = data || [];
        renderUsersList();
    } catch (e) {
        console.warn('[DB] loadUsers:', e);
    }
}

async function occupyBathroom(mode, seconds) {
    const endsAt = new Date(Date.now() + seconds * 1000).toISOString();
    occupiedStartedAt = Date.now();

    const { error } = await sbClient
        .from(TABLE)
        .update({
            is_occupied:         true,
            mode,
            ends_at:             endsAt,
            occupied_by_name:    currentUser.apodo,
            occupied_by_session: currentUser.deviceId,
        })
        .eq('sala', activeSala);

    if (error) { console.error('[DB] occupyBathroom:', error); return; }
    scheduleAlarm(endsAt, mode);
}

async function freeBathroom() {
    swPost({ type: 'CANCEL_ALARM' });

    // Grabar historial si soy el ocupante
    if (currentStatus?.is_occupied && currentStatus.occupied_by_session === currentUser?.deviceId) {
        await recordHistory(currentStatus);
    }

    await sbClient
        .from(TABLE)
        .update({
            is_occupied:         false,
            mode:                null,
            ends_at:             null,
            occupied_by_name:    null,
            occupied_by_session: null,
        })
        .eq('sala', activeSala);
}

// Liberación automática cuando vence el tiempo (cualquier cliente lo puede triggerar)
async function autoRelease() {
    const wasMe = currentStatus?.occupied_by_session === currentUser?.deviceId;
    if (wasMe) await recordHistory(currentStatus);

    await sbClient
        .from(TABLE)
        .update({
            is_occupied:         false,
            mode:                null,
            ends_at:             null,
            occupied_by_name:    null,
            occupied_by_session: null,
        })
        .eq('sala', activeSala)
        .eq('is_occupied', true)
        .lte('ends_at', new Date().toISOString());
}

// Insertar uso en el historial del baño
async function recordHistory(status) {
    if (!status || !activeSala) return;
    try {
        const startMs  = occupiedStartedAt
            ?? (status.ends_at && MODES[status.mode]
                ? new Date(status.ends_at).getTime() - MODES[status.mode].seconds * 1000
                : Date.now());
        const duration = Math.round((Date.now() - startMs) / 1000);

        await sbClient.from(TABLE_HISTORY).insert({
            sala:             activeSala,
            mode:             status.mode,
            used_by_device:   status.occupied_by_session,
            used_by_name:     status.occupied_by_name,
            duration_seconds: duration,
            occupied_at:      new Date(startMs).toISOString(),
        });
    } catch (e) {
        console.warn('[DB] recordHistory — ¿existe la tabla bathroom_history?', e);
    }
}

// ════════════════════════════════════════════════════════════
//  GESTIÓN DE ESTADO
// ════════════════════════════════════════════════════════════
function onStatusChange(status) {
    if (!status) return;
    const prevStatus = currentStatus;
    currentStatus = status;
    stopCountdown();

    const isOccupied = status.is_occupied
        && status.ends_at
        && (new Date(status.ends_at).getTime() > Date.now());

    if (isOccupied) {
        // Transición libre → ocupado: efectos solo al entrar
        if (!wasOccupied) {
            shakeScreen();
            launchConfetti();
            playOccupySound();
            if (status.occupied_by_session === currentUser?.deviceId) {
                occupiedStartedAt = occupiedStartedAt ?? Date.now();
            }
        }
        wasOccupied = true;
        renderOccupied(status);
        startCountdown(status.ends_at, status.occupied_by_session === currentUser?.deviceId);
    } else {
        wasOccupied = false;
        occupiedStartedAt = null;
        stopFunnyMessages();
        renderFree();
        loadTodayCount();
    }

    renderUsersList(); // actualiza quién está como ocupante
}

// ════════════════════════════════════════════════════════════
//  RENDERIZADO
// ════════════════════════════════════════════════════════════
function renderFree() {
    document.body.className = 'free';
    setThemeColor('#22c55e');

    el('btn-emoji').textContent = '🟢';
    el('btn-title').textContent = 'LIBRE';
    el('btn-sub').textContent   = 'Toca para ocupar';
    el('btn-title').classList.remove('hidden');
    el('btn-countdown').classList.add('hidden');

    el('main-btn').classList.remove('is-occupied', 'urgent');
    el('occupied-panel').classList.add('hidden');
    el('occupant-card').classList.add('hidden');
    el('reaction-bar').classList.add('hidden');
    el('my-controls').classList.add('hidden');
    el('funny-message').textContent = '';
}

function renderOccupied(status) {
    const mode  = MODES[status.mode] || { emoji: '🚽', name: 'Ocupado' };
    const isMe  = status.occupied_by_session === currentUser?.deviceId;
    const name  = status.occupied_by_name || 'Alguien';

    document.body.className = 'occupied';
    setThemeColor('#ef4444');

    el('btn-emoji').textContent = mode.emoji;
    el('btn-sub').textContent   = mode.name;
    el('btn-title').classList.add('hidden');
    el('btn-countdown').classList.remove('hidden');

    el('main-btn').classList.add('is-occupied');
    el('main-btn').classList.remove('urgent');

    // Tarjeta del ocupante con foto
    renderOccupantCard(status);

    el('occupied-by').textContent = `Ocupado por: ${name}${isMe ? ' (tú)' : ''}`;
    el('occupied-panel').classList.remove('hidden');

    el('reaction-bar').classList.remove('hidden');

    if (isMe) el('my-controls').classList.remove('hidden');
    else       el('my-controls').classList.add('hidden');

    // Mensajes graciosos mientras corre el timer
    startFunnyMessages(name, status.ends_at);
}

function renderOccupantCard(status) {
    const occupant = usersInSala.find(u => u.device_id === status.occupied_by_session);
    const container = el('occupant-avatar-container');
    container.innerHTML = '';

    if (occupant) {
        const avatarEl = createAvatarEl(occupant, 64);
        avatarEl.classList.add('occupant-avatar-big');
        container.appendChild(avatarEl);
        el('occupant-card').classList.remove('hidden');
    } else {
        // Sin datos en usersInSala todavía: mostrar inicial del nombre
        const div = document.createElement('div');
        div.className = 'user-avatar-circle occupant-avatar-big';
        div.style.cssText = `width:64px;height:64px;background:${getAvatarColor(status.occupied_by_session)};color:#fff;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;`;
        div.textContent = (status.occupied_by_name || '?')[0].toUpperCase();
        container.appendChild(div);
        el('occupant-card').classList.remove('hidden');
    }
}

// Dibuja la tira de usuarios en la parte inferior
function renderUsersList() {
    const strip = el('users-strip');
    if (!strip) return;
    strip.innerHTML = '';

    const now       = Date.now();
    const THRESHOLD = 65_000; // online si last_seen < 65 s

    usersInSala.forEach(user => {
        const isOnline   = user.last_seen && (now - new Date(user.last_seen).getTime()) < THRESHOLD;
        const isOccupant = currentStatus?.is_occupied
            && currentStatus.occupied_by_session === user.device_id;

        const wrap = document.createElement('div');
        wrap.className = `user-bubble${isOccupant ? ' is-occupant' : ''}`;
        wrap.title     = `${user.apodo}${isOnline ? ' · online' : ' · offline'}`;

        const avatar = createAvatarEl(user, 38);
        const dot    = document.createElement('div');
        dot.className = `online-dot ${isOnline ? 'online' : 'offline'}`;

        const name = document.createElement('div');
        name.className   = 'bubble-name';
        name.textContent = (user.apodo || '').slice(0, 8);

        wrap.append(avatar, dot, name);
        strip.appendChild(wrap);
    });
}

// Crea un elemento de avatar (con foto o inicial de color)
function createAvatarEl(user, size) {
    const div = document.createElement('div');
    div.className = 'user-avatar-circle';
    div.style.width  = `${size}px`;
    div.style.height = `${size}px`;
    div.style.borderRadius = '50%';
    div.style.flexShrink   = '0';

    if (user.foto_base64) {
        div.style.backgroundImage    = `url(${user.foto_base64})`;
        div.style.backgroundSize     = 'cover';
        div.style.backgroundPosition = 'center';
    } else {
        div.style.background     = getAvatarColor(user.device_id);
        div.style.color          = '#fff';
        div.style.display        = 'flex';
        div.style.alignItems     = 'center';
        div.style.justifyContent = 'center';
        div.style.fontSize       = `${Math.round(size * 0.42)}px`;
        div.style.fontWeight     = '700';
        div.textContent          = ((user.apodo || '?')[0]).toUpperCase();
    }
    return div;
}

// Color determinista basado en el device_id
function getAvatarColor(id) {
    if (!id) return '#6b7280';
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) & 0x7fffffff;
    const palette = ['#ff6b6b','#ff9f43','#ffd93d','#6bcb77','#4d96ff','#c77dff','#f368e0','#1dd1a1'];
    return palette[h % palette.length];
}

// ════════════════════════════════════════════════════════════
//  CUENTA REGRESIVA
// ════════════════════════════════════════════════════════════
function startCountdown(endsAtISO, isMySession) {
    stopCountdown();
    const endsMs = new Date(endsAtISO).getTime();

    countdownTimer = setInterval(() => {
        const remaining = endsMs - Date.now();

        if (remaining <= 0) {
            stopCountdown();
            el('btn-countdown').textContent = '00:00';
            if (isMySession) { playAlarmSound(); showAlarmBanner(); }
            setTimeout(autoRelease, 800);
            return;
        }

        const mins = Math.floor(remaining / 60000);
        const secs = Math.floor((remaining % 60000) / 1000);
        el('btn-countdown').textContent =
            `${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;

        if (remaining < 60_000) el('main-btn').classList.add('urgent');
    }, 500);
}

function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    el('main-btn').classList.remove('urgent');
}

// ════════════════════════════════════════════════════════════
//  MENSAJES GRACIOSOS
// ════════════════════════════════════════════════════════════
function startFunnyMessages(name, endsAt) {
    stopFunnyMessages();
    funnyMsgIndex = Math.floor(Math.random() * FUNNY_MESSAGES.length);

    const showNext = () => {
        if (!currentStatus?.is_occupied) return;
        const elapsedMs = endsAt
            ? Date.now() - (new Date(endsAt).getTime() - (MODES[currentStatus.mode]?.seconds ?? 600) * 1000)
            : 0;
        const mins = Math.max(0, Math.floor(elapsedMs / 60000));
        const msgFn = FUNNY_MESSAGES[funnyMsgIndex % FUNNY_MESSAGES.length];
        const msgEl = el('funny-message');
        if (msgEl) {
            msgEl.classList.remove('msg-in');
            void msgEl.offsetWidth; // reflow para re-triggerar animación
            msgEl.textContent = msgFn({ name, mins });
            msgEl.classList.add('msg-in');
        }
        funnyMsgIndex++;
    };

    showNext();
    funnyMsgInterval = setInterval(showNext, 8000);
}

function stopFunnyMessages() {
    if (funnyMsgInterval) { clearInterval(funnyMsgInterval); funnyMsgInterval = null; }
}

// ════════════════════════════════════════════════════════════
//  EFECTOS VISUALES
// ════════════════════════════════════════════════════════════

// Confetti de inodoro explosivo 🎉
function launchConfetti() {
    const colors = ['#ff6b6b','#ffd93d','#6bcb77','#4d96ff','#ff9f43','#c77dff','#f368e0','#1dd1a1'];
    const count  = 55;

    for (let i = 0; i < count; i++) {
        setTimeout(() => {
            const p     = document.createElement('div');
            p.className = 'confetti-piece';
            const angle = (i / count) * 360 + (Math.random() - 0.5) * 50;
            const rad   = angle * Math.PI / 180;
            const dist  = 90 + Math.random() * 140;
            p.style.cssText = [
                `--cx:${Math.round(Math.cos(rad) * dist)}vw`,
                `--cy:${Math.round(-Math.abs(Math.sin(rad) * dist) * 0.75)}vh`,
                `--cr:${Math.round(-360 + Math.random() * 720)}deg`,
                `--cd:${(0.65 + Math.random() * 0.9).toFixed(2)}s`,
                `background:${colors[i % colors.length]}`,
                `width:${7 + Math.floor(Math.random() * 9)}px`,
                `height:${7 + Math.floor(Math.random() * 9)}px`,
                `border-radius:${Math.random() > 0.45 ? '50%' : '2px'}`,
                `left:${38 + Math.random() * 24}%`,
                `top:45%`,
                `animation-delay:${(Math.random() * 0.25).toFixed(2)}s`,
            ].join(';');
            document.body.appendChild(p);
            setTimeout(() => p.remove(), 2200);
        }, 0);
    }
}

// Shake de pantalla al ocupar
function shakeScreen() {
    const app = el('app');
    app.classList.add('shake-once');
    app.addEventListener('animationend', () => app.classList.remove('shake-once'), { once: true });
}

// Reacción flotante de emoji
function showFloatingReaction(emoji) {
    const div = document.createElement('div');
    div.className   = 'floating-reaction';
    div.textContent = emoji;
    div.style.left  = `${8 + Math.random() * 80}vw`;
    div.style.bottom = `${15 + Math.random() * 35}vh`;
    document.body.appendChild(div);
    setTimeout(() => div.remove(), 2600);
}

async function sendReaction(emoji) {
    showFloatingReaction(emoji); // mostrar inmediatamente para el sender
    try {
        await realtimeChannel.send({
            type: 'broadcast',
            event: 'reaction',
            payload: { emoji, from: currentUser?.deviceId },
        });
    } catch (e) { console.warn('[Reaction]', e); }
}

// ════════════════════════════════════════════════════════════
//  SONIDOS
// ════════════════════════════════════════════════════════════

// Sonido cómico al OCUPAR el baño
function playOccupySound() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const now = ctx.currentTime;

        // Plop descendente
        const osc  = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(420, now);
        osc.frequency.exponentialRampToValueAtTime(95, now + 0.35);
        gain.gain.setValueAtTime(0.45, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
        osc.start(now); osc.stop(now + 0.5);

        // Redoble
        [0.55, 0.62, 0.69, 0.76, 0.83].forEach((t, i) => {
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.connect(g); g.connect(ctx.destination);
            o.type = 'sawtooth';
            o.frequency.setValueAtTime(90 + i * 18, now + t);
            g.gain.setValueAtTime(0.14, now + t);
            g.gain.exponentialRampToValueAtTime(0.001, now + t + 0.09);
            o.start(now + t); o.stop(now + t + 0.12);
        });

        setTimeout(() => ctx.close(), 1600);
    } catch {}
}

// Alarma de FIN de tiempo (fanfarria + plops)
function playAlarmSound() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const now = ctx.currentTime;

        [[523,0.00,'square'],[659,0.17,'square'],[784,0.34,'square'],[1047,0.51,'square']]
            .forEach(([freq, t, type]) => {
                const osc = ctx.createOscillator(), gain = ctx.createGain();
                osc.connect(gain); gain.connect(ctx.destination);
                osc.type = type;
                osc.frequency.setValueAtTime(freq, now + t);
                gain.gain.setValueAtTime(0, now + t);
                gain.gain.linearRampToValueAtTime(0.18, now + t + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.001, now + t + 0.22);
                osc.start(now + t); osc.stop(now + t + 0.28);
            });

        [0.95, 1.12, 1.29].forEach((t, i) => {
            const osc = ctx.createOscillator(), gain = ctx.createGain();
            osc.connect(gain); gain.connect(ctx.destination);
            osc.type = 'sine';
            osc.frequency.setValueAtTime(360 - i * 50, now + t);
            osc.frequency.exponentialRampToValueAtTime(80, now + t + 0.22);
            gain.gain.setValueAtTime(0.45, now + t);
            gain.gain.exponentialRampToValueAtTime(0.001, now + t + 0.26);
            osc.start(now + t); osc.stop(now + t + 0.32);
        });

        setTimeout(() => ctx.close(), 2600);
    } catch (e) { console.warn('[Audio]', e); }
}

function scheduleAlarm(endsAt, mode) {
    swPost({ type: 'SCHEDULE_ALARM', endsAt, mode });
}

// ════════════════════════════════════════════════════════════
//  BANNER DE ALARMA
// ════════════════════════════════════════════════════════════
function showAlarmBanner() {
    el('alarm-banner').classList.add('show');
    clearTimeout(alarmBannerTimer);
    alarmBannerTimer = setTimeout(() => el('alarm-banner').classList.remove('show'), 9000);
}

// ════════════════════════════════════════════════════════════
//  HISTORIAL Y RANKING
// ════════════════════════════════════════════════════════════
async function loadTodayCount() {
    if (!activeSala) return;
    try {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const { count } = await sbClient
            .from(TABLE_HISTORY)
            .select('*', { count: 'exact', head: true })
            .eq('sala', activeSala)
            .gte('occupied_at', today.toISOString());

        el('today-count').textContent = `🚽 Hoy: ${count ?? 0}`;
    } catch {
        el('today-count').textContent = '🚽 Hoy: —';
    }
}

async function loadWeeklyRanking() {
    if (!activeSala) return [];
    try {
        const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        const { data } = await sbClient
            .from(TABLE_HISTORY)
            .select('used_by_device, used_by_name')
            .eq('sala', activeSala)
            .gte('occupied_at', weekAgo);

        if (!data?.length) return [];

        const map = {};
        data.forEach(r => {
            const k = r.used_by_device || r.used_by_name || '?';
            if (!map[k]) map[k] = { name: r.used_by_name || 'Anónimo', count: 0 };
            map[k].count++;
        });
        return Object.values(map).sort((a, b) => b.count - a.count).slice(0, 10);
    } catch {
        return [];
    }
}

async function showRankingModal() {
    const medals = ['🥇','🥈','🥉'];
    const list   = el('ranking-list');
    list.innerHTML = '<p style="color:#888;font-size:13px">Cargando...</p>';
    el('modal-ranking').classList.remove('hidden');

    const ranking = await loadWeeklyRanking();

    if (!ranking.length) {
        list.innerHTML = '<p style="color:#888;text-align:center">Aún no hay datos esta semana 🥲<br><small>Crea la tabla bathroom_history (ver app.js)</small></p>';
        return;
    }

    list.innerHTML = '';
    ranking.forEach((entry, i) => {
        const row = document.createElement('div');
        row.className = 'ranking-row';
        row.innerHTML = `
            <span class="rank-pos">${medals[i] ?? `${i + 1}.`}</span>
            <span class="rank-name">${entry.name}</span>
            <span class="rank-count">${entry.count} vez${entry.count !== 1 ? 'es' : ''}</span>
        `;
        list.appendChild(row);
    });
}

// ════════════════════════════════════════════════════════════
//  INTERACCIONES — Event Listeners
// ════════════════════════════════════════════════════════════

// Botón central
el('main-btn').addEventListener('click', () => {
    if (!currentStatus) return;
    if (currentStatus.is_occupied) {
        if (currentStatus.occupied_by_session === currentUser?.deviceId) freeBathroom();
    } else {
        showModeModal();
    }
});

el('btn-free-now').addEventListener('click', freeBathroom);

// Modal de modo
function showModeModal() { el('modal-mode').classList.remove('hidden'); }
function hideModeModal()  { el('modal-mode').classList.add('hidden'); }

el('btn-cancel-mode').addEventListener('click', hideModeModal);
el('modal-mode').addEventListener('click', e => { if (e.target === el('modal-mode')) hideModeModal(); });

document.querySelectorAll('.mode-option').forEach(btn => {
    btn.addEventListener('click', () => {
        const mode    = btn.dataset.mode;
        const seconds = parseInt(btn.dataset.seconds, 10);
        hideModeModal();
        occupyBathroom(mode, seconds);
    });
});

// Botones de reacción
document.querySelectorAll('.reaction-btn').forEach(btn => {
    btn.addEventListener('click', () => sendReaction(btn.dataset.emoji));
});

// Ranking
el('btn-ranking').addEventListener('click', showRankingModal);
el('btn-close-ranking').addEventListener('click', () => el('modal-ranking').classList.add('hidden'));
el('modal-ranking').addEventListener('click', e => { if (e.target === el('modal-ranking')) el('modal-ranking').classList.add('hidden'); });

// Configuración (editar perfil)
el('btn-settings').addEventListener('click', () => showProfileModal(true));

// ════════════════════════════════════════════════════════════
//  CONEXIÓN
// ════════════════════════════════════════════════════════════
function setConn(state) {
    el('conn-pill').className = `conn-${state}`;
    el('conn-text').textContent = { connected: 'En vivo', connecting: 'Conectando', error: 'Sin conexión' }[state] ?? state;
}

// ════════════════════════════════════════════════════════════
//  CONFIG ERROR
// ════════════════════════════════════════════════════════════
function showConfigError() {
    document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
    el('config-error').classList.remove('hidden');
    el('app').style.filter       = 'blur(2px) opacity(0.4)';
    el('app').style.pointerEvents = 'none';
}

// ════════════════════════════════════════════════════════════
//  UTILIDADES
// ════════════════════════════════════════════════════════════
function el(id) { return document.getElementById(id); }

function setThemeColor(color) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', color);
}
