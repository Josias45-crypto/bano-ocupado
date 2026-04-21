// ════════════════════════════════════════════════════════════
//  app.js — ¿Está ocupado el baño?
// ════════════════════════════════════════════════════════════

// ── Constantes ──────────────────────────────────────────────
const TABLE  = 'bathroom_status';
const ROW_ID = 1;

const MODES = {
    shower:       { emoji: '🚿',      name: 'Ducha rápida',              seconds: 900  }, // 15 min
    normal:       { emoji: '💩',      name: 'Intestino normal',          seconds: 420  }, // 7 min
    intermediate: { emoji: '😰💩',    name: 'Intestino intermedio',      seconds: 600  }, // 10 min
    emergency:    { emoji: '🔥💩☠️',  name: 'Diablos, tienes problemas', seconds: 900  }, // 15 min
};

// ── Estado global ────────────────────────────────────────────
let sbClient        = null;
let realtimeChannel = null;
let currentStatus   = null;
let countdownTimer  = null;
let alarmBannerTimer = null;

const sessionId = getOrCreateSessionId();
let myNickname  = localStorage.getItem('bano_nickname') || null;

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

    if (!myNickname) {
        showNicknameModal();
    } else {
        startApp();
    }
}

// ════════════════════════════════════════════════════════════
//  SERVICE WORKER
// ════════════════════════════════════════════════════════════
async function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    try {
        await navigator.serviceWorker.register('/sw.js');
    } catch (e) {
        console.warn('[SW] registro fallido:', e);
    }
}

function setupSWMessages() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', ({ data }) => {
        if (!data) return;
        if (data.type === 'ALARM_FIRED' || data.type === 'ALARM_CLICKED') {
            playAlarmSound();
            showAlarmBanner();
        }
        if (data.type === 'FREE_BATHROOM') {
            freeBathroom();
        }
    });
}

async function swPost(msg) {
    if (!('serviceWorker' in navigator)) return;
    try {
        const sw = await navigator.serviceWorker.ready;
        sw.active?.postMessage(msg);
    } catch (e) { /* SW no disponible */ }
}

// ════════════════════════════════════════════════════════════
//  NOTIFICACIONES
// ════════════════════════════════════════════════════════════
async function requestNotifPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') {
        await Notification.requestPermission();
    }
}

// ════════════════════════════════════════════════════════════
//  SESIÓN & APODO
// ════════════════════════════════════════════════════════════
function getOrCreateSessionId() {
    let id = localStorage.getItem('bano_session_id');
    if (!id) {
        id = (typeof crypto !== 'undefined' && crypto.randomUUID)
            ? crypto.randomUUID()
            : Math.random().toString(36).slice(2) + Date.now().toString(36);
        localStorage.setItem('bano_session_id', id);
    }
    return id;
}

function showNicknameModal() {
    el('modal-nickname').classList.remove('hidden');
    setTimeout(() => el('input-nickname').focus(), 120);
}

function hideNicknameModal() {
    el('modal-nickname').classList.add('hidden');
}

el('btn-save-nickname').addEventListener('click', saveNickname);
el('input-nickname').addEventListener('keydown', e => { if (e.key === 'Enter') saveNickname(); });
el('btn-edit-name').addEventListener('click', () => {
    el('input-nickname').value = myNickname || '';
    showNicknameModal();
});

function saveNickname() {
    const val = el('input-nickname').value.trim();
    if (!val) { el('input-nickname').focus(); return; }
    myNickname = val;
    localStorage.setItem('bano_nickname', val);
    hideNicknameModal();
    if (sbClient) startApp();
}

// ════════════════════════════════════════════════════════════
//  ARRANQUE DE APP
// ════════════════════════════════════════════════════════════
function startApp() {
    el('user-name').textContent = `👤 ${myNickname}`;
    loadStatus();
    subscribeRealtime();
}

// ════════════════════════════════════════════════════════════
//  SUPABASE — Lectura y escritura
// ════════════════════════════════════════════════════════════
async function loadStatus() {
    setConn('connecting');
    try {
        const { data, error } = await sbClient
            .from(TABLE)
            .select('*')
            .eq('id', ROW_ID)
            .single();

        if (error) throw error;

        // Re-programar alarma si soy el ocupante activo
        if (data.is_occupied && data.occupied_by_session === sessionId && data.ends_at) {
            const remaining = new Date(data.ends_at).getTime() - Date.now();
            if (remaining > 0) scheduleAlarm(data.ends_at, data.mode);
        }

        onStatusChange(data);
    } catch (e) {
        console.error('[DB] loadStatus:', e);
        setConn('error');
    }
}

function subscribeRealtime() {
    if (realtimeChannel) sbClient.removeChannel(realtimeChannel);

    realtimeChannel = sbClient
        .channel('bathroom-live')
        .on('postgres_changes', {
            event: '*',
            schema: 'public',
            table: TABLE,
            filter: `id=eq.${ROW_ID}`,
        }, ({ new: row }) => onStatusChange(row))
        .subscribe(status => {
            if (status === 'SUBSCRIBED')    setConn('connected');
            if (status === 'CHANNEL_ERROR') {
                setConn('error');
                setTimeout(subscribeRealtime, 6000);
            }
        });
}

async function occupyBathroom(mode, seconds) {
    const endsAt = new Date(Date.now() + seconds * 1000).toISOString();
    const { error } = await sbClient
        .from(TABLE)
        .update({
            is_occupied:          true,
            mode,
            ends_at:              endsAt,
            occupied_by_name:     myNickname,
            occupied_by_session:  sessionId,
        })
        .eq('id', ROW_ID);

    if (error) { console.error('[DB] occupyBathroom:', error); return; }
    scheduleAlarm(endsAt, mode);
}

async function freeBathroom() {
    swPost({ type: 'CANCEL_ALARM' });
    const { error } = await sbClient
        .from(TABLE)
        .update({
            is_occupied:         false,
            mode:                null,
            ends_at:             null,
            occupied_by_name:    null,
            occupied_by_session: null,
        })
        .eq('id', ROW_ID);

    if (error) console.error('[DB] freeBathroom:', error);
}

async function autoRelease() {
    await sbClient
        .from(TABLE)
        .update({
            is_occupied:         false,
            mode:                null,
            ends_at:             null,
            occupied_by_name:    null,
            occupied_by_session: null,
        })
        .eq('id', ROW_ID)
        .eq('is_occupied', true)
        .lte('ends_at', new Date().toISOString());
}

// ════════════════════════════════════════════════════════════
//  GESTIÓN DE ESTADO
// ════════════════════════════════════════════════════════════
function onStatusChange(status) {
    if (!status) return;
    currentStatus = status;
    stopCountdown();

    if (status.is_occupied && status.ends_at) {
        const remaining = new Date(status.ends_at).getTime() - Date.now();
        if (remaining > 0) {
            renderOccupied(status);
            startCountdown(status.ends_at, status.occupied_by_session === sessionId);
        } else {
            renderFree();
            autoRelease();
        }
    } else {
        renderFree();
    }
}

// ════════════════════════════════════════════════════════════
//  RENDERIZADO
// ════════════════════════════════════════════════════════════
function renderFree() {
    document.body.className = 'free';
    setThemeColor('#22c55e');

    el('btn-emoji').textContent    = '🟢';
    el('btn-title').textContent    = 'LIBRE';
    el('btn-sub').textContent      = 'Toca para ocupar';
    el('btn-title').classList.remove('hidden');
    el('btn-countdown').classList.add('hidden');

    el('main-btn').classList.remove('is-occupied', 'urgent');
    el('occupied-panel').classList.add('hidden');
    el('my-controls').classList.add('hidden');
}

function renderOccupied(status) {
    const mode     = MODES[status.mode] || { emoji: '🚽', name: status.mode || 'Ocupado' };
    const isMe     = status.occupied_by_session === sessionId;
    const byName   = status.occupied_by_name || 'Alguien';

    document.body.className = 'occupied';
    setThemeColor('#ef4444');

    el('btn-emoji').textContent    = mode.emoji;
    el('btn-sub').textContent      = mode.name;
    el('btn-title').classList.add('hidden');
    el('btn-countdown').classList.remove('hidden');

    el('main-btn').classList.add('is-occupied');
    el('main-btn').classList.remove('urgent');

    el('occupied-by').textContent  = `Ocupado por: ${byName}${isMe ? ' (tú)' : ''}`;
    el('occupied-panel').classList.remove('hidden');

    if (isMe) el('my-controls').classList.remove('hidden');
    else       el('my-controls').classList.add('hidden');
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
            if (isMySession) {
                playAlarmSound();
                showAlarmBanner();
            }
            setTimeout(autoRelease, 800);
            return;
        }

        const mins = Math.floor(remaining / 60000);
        const secs = Math.floor((remaining % 60000) / 1000);
        el('btn-countdown').textContent =
            `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

        if (remaining < 60_000) el('main-btn').classList.add('urgent');
    }, 500);
}

function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    el('main-btn').classList.remove('urgent');
}

// ════════════════════════════════════════════════════════════
//  INTERACCIONES
// ════════════════════════════════════════════════════════════
el('main-btn').addEventListener('click', () => {
    if (!currentStatus) return;

    if (currentStatus.is_occupied) {
        if (currentStatus.occupied_by_session === sessionId) freeBathroom();
        // otros usuarios no pueden liberar el baño ajeno
    } else {
        showModeModal();
    }
});

el('btn-free-now').addEventListener('click', freeBathroom);

// Modal de modo
function showModeModal() {
    el('modal-mode').classList.remove('hidden');
}

function hideModeModal() {
    el('modal-mode').classList.add('hidden');
}

el('btn-cancel-mode').addEventListener('click', hideModeModal);

document.querySelectorAll('.mode-option').forEach(btn => {
    btn.addEventListener('click', () => {
        const mode    = btn.dataset.mode;
        const seconds = parseInt(btn.dataset.seconds, 10);
        hideModeModal();
        occupyBathroom(mode, seconds);
    });
});

// Cerrar modales al tocar el fondo
el('modal-mode').addEventListener('click', e => {
    if (e.target === el('modal-mode')) hideModeModal();
});

// ════════════════════════════════════════════════════════════
//  ALARMA SONORA — Web Audio API
// ════════════════════════════════════════════════════════════
function playAlarmSound() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const now = ctx.currentTime;

        // Fanfarria cómica: Do Mi Sol Do↑
        const fanfare = [
            [523, 0.00, 0.14, 'square'],
            [659, 0.17, 0.14, 'square'],
            [784, 0.34, 0.14, 'square'],
            [1047, 0.51, 0.28, 'square'],
        ];
        fanfare.forEach(([freq, t, dur, type]) => {
            const osc  = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain); gain.connect(ctx.destination);
            osc.type = type;
            osc.frequency.setValueAtTime(freq, now + t);
            gain.gain.setValueAtTime(0, now + t);
            gain.gain.linearRampToValueAtTime(0.18, now + t + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.001, now + t + dur);
            osc.start(now + t);
            osc.stop(now + t + dur + 0.05);
        });

        // Tres "plop" graciosos
        [0.95, 1.12, 1.29].forEach((t, i) => {
            const osc  = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain); gain.connect(ctx.destination);
            osc.type = 'sine';
            osc.frequency.setValueAtTime(360 - i * 50, now + t);
            osc.frequency.exponentialRampToValueAtTime(80, now + t + 0.22);
            gain.gain.setValueAtTime(0.45, now + t);
            gain.gain.exponentialRampToValueAtTime(0.001, now + t + 0.26);
            osc.start(now + t);
            osc.stop(now + t + 0.32);
        });

        setTimeout(() => ctx.close(), 2500);
    } catch (e) {
        console.warn('[Audio]', e);
    }
}

function scheduleAlarm(endsAt, mode) {
    swPost({ type: 'SCHEDULE_ALARM', endsAt, mode });
}

// ════════════════════════════════════════════════════════════
//  BANNER DE ALARMA
// ════════════════════════════════════════════════════════════
function showAlarmBanner() {
    const banner = el('alarm-banner');
    banner.classList.add('show');
    clearTimeout(alarmBannerTimer);
    alarmBannerTimer = setTimeout(() => banner.classList.remove('show'), 9000);
}

// ════════════════════════════════════════════════════════════
//  CONEXIÓN
// ════════════════════════════════════════════════════════════
function setConn(state) {
    const pill   = el('conn-pill');
    const labels = { connected: 'En vivo', connecting: 'Conectando', error: 'Sin conexión' };
    pill.className = `conn-${state}`;
    el('conn-text').textContent = labels[state] || state;
}

// ════════════════════════════════════════════════════════════
//  CONFIG ERROR
// ════════════════════════════════════════════════════════════
function showConfigError() {
    el('modal-nickname').classList.add('hidden');
    el('config-error').classList.remove('hidden');
    document.getElementById('app').style.pointerEvents = 'none';
    document.getElementById('app').style.filter = 'blur(2px) opacity(0.4)';
}

// ════════════════════════════════════════════════════════════
//  UTILIDADES
// ════════════════════════════════════════════════════════════
function el(id) { return document.getElementById(id); }

function setThemeColor(color) {
    el('meta-theme').setAttribute('content', color);
    // Meta theme-color para el navegador
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', color);
}
