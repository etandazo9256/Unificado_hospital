const API_URL = '';
let socket;
let currentTurnoId = null;
let videoTimeout = null;
let proximos = [];
let ultimoTiempoPromedio = 8;
let intervaloEspera = null;
let fallosConsecutivosSala = 0;
let salaSeq = 0;
let rellamando = false;                       // evita doble disparo del boton / Espacio
// true: tocar una tarjeta de PROXIMOS pide confirmación y luego llama a ese paciente.
// false: las tarjetas son solo informativas (recomendado si esta pantalla es solo TV).
const PERMITIR_LLAMAR_DESDE_TARJETA = true;

const VIDEOS = [
    '/frontend/assets/videos/video2.mp4',
    '/frontend/assets/videos/video3.mp4',
    '/frontend/assets/videos/video4.mp4',
    '/frontend/assets/videos/video5.mp4'
];
let videoIndex = 0;

function escaparHtml(valor) {
    return String(valor == null ? '' : valor)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}



const PRIORIDAD_COLORS = {
    'ROJO': 'pri-rojo',
    'NARANJA': 'pri-naranja',
    'AMARILLO': 'pri-amarillo',
    'VERDE': 'pri-verde',
    'AZUL': 'pri-azul',
    'P1-RESUCITACION': 'pri-rojo',
    'P2-EMERGENCIA': 'pri-naranja',
    'P3-URGENCIA': 'pri-amarillo',
    'P4-MENOS_URGENTE': 'pri-verde',
    'P5-NO_URGENTE': 'pri-azul',
    'SIN CLASIFICAR': 'pri-sin-clasificar'
};

// ---- Reloj ----
function actualizarReloj() {
    const ahora = new Date();
    const hora = ahora.toLocaleTimeString('es-EC', { hour12: false });
    const fecha = ahora.toLocaleDateString('es-EC', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    document.getElementById('reloj').innerHTML = `${hora}<br><span class="reloj-fecha">${fecha}</span>`;
}

// ---- Conexión ----
let avisoTimer = null;
function actualizarConexion(conectado) {
    const dot = document.getElementById('connDot');
    const text = document.getElementById('connText');
    if (dot && text) {
        dot.classList.toggle('disconnected', !conectado);
        text.textContent = conectado ? 'Conectado' : 'Desconectado';
    }
}

// Muestra un error breve de una acción (llamar/rellamar) en el indicador de conexión
// y luego restaura el estado real de Socket.IO.
function mostrarAviso(mensaje) {
    const dot = document.getElementById('connDot');
    const text = document.getElementById('connText');
    if (!dot || !text) return;
    dot.classList.add('disconnected');
    text.textContent = mensaje;
    clearTimeout(avisoTimer);
    avisoTimer = setTimeout(() => {
        actualizarConexion(!!(socket && socket.connected));
    }, 5000);
}

// ---- Formatear tiempo ----
function formatearTiempo(minutos) {
    if (minutos < 1) return 'Espera estimada: 5 min';
    if (minutos < 60) return `Espera estimada: ${Math.round(minutos)} min`;
    const h = Math.floor(minutos / 60);
    const m = Math.round(minutos % 60);
    return m > 0 ? `Espera estimada: ${h} h ${m} min` : `Espera estimada: ${h} h`;
}

// Normalizar prioridad al sistema ROJO/NARANJA/AMARILLO/VERDE/AZUL
function normalizarPrioridad(p) {
    const map = {
        'P1-RESUCITACION': 'ROJO',
        'P2-EMERGENCIA': 'NARANJA',
        'P3-URGENCIA': 'AMARILLO',
        'P4-MENOS_URGENTE': 'VERDE',
        'P5-NO_URGENTE': 'AZUL'
    };
    return map[p] || p || 'SIN CLASIFICAR';
}

// Tiempo de consulta estimado (minutos) según el área de atención
const AREA_CONSULTA_MIN = {
    'Cardiología': 20,
    'Pediatría': 15,
    'Ginecología': 20,
    'Medicina Interna': 15,
    'Emergencia': 10,
    'Nutricionista': 20,
    'Cirugía General': 25,
    'Neurología': 20,
    'Traumatología': 20,
    'Dermatología': 15
};

// Tiempo restante estimado para un paciente
function calcularEspera(p, index, totalPendientes, tiempoPromedio, lista) {
    const prioNorm = normalizarPrioridad(p.prioridad);
    if (prioNorm === 'ROJO') return 0;

    lista = lista || proximos;
    const topes = { 'ROJO': 0, 'NARANJA': 10, 'AMARILLO': 60, 'VERDE': 120, 'AZUL': 240 };

    // Base: tope máximo Manchester de su prioridad
    let espera = topes[prioNorm] || 60;

    // Cada paciente de la MISMA prioridad que está delante suma el
    // tiempo de consulta del área a la que va a atender
    const mismoPrio = lista.filter(p2 => normalizarPrioridad(p2.prioridad) === prioNorm);
    const pos = mismoPrio.indexOf(p);
    for (let i = 0; i < pos; i++) {
        const area = (mismoPrio[i].consultorio || '').trim();
        espera += AREA_CONSULTA_MIN[area] || 15;
    }

    return espera;
}

// ---- Actualizar tiempos de espera ----
function actualizarEspera() {
    const cards = document.querySelectorAll('.turno-card');
    cards.forEach((card, i) => {
        const p = proximos[i];
        const prioNorm = normalizarPrioridad(p?.prioridad);
        if (!p || prioNorm === 'ROJO') return;
        const espera = calcularEspera(p, i, proximos.length, ultimoTiempoPromedio, proximos);
        const span = card.querySelector('.card-espera');
        if (span) span.textContent = formatearTiempo(espera);
    });
}

// ---- Cargar datos de sala ----
async function cargarSala() {
    const seq = ++salaSeq;
    try {
        const url = window.conHospitalActivo
            ? window.conHospitalActivo(`${API_URL}/api/turnos/sala`)
            : `${API_URL}/api/turnos/sala`;
        const res = await fetch(url, { cache: 'no-store' });
        const data = await res.json();
        if (seq !== salaSeq) return; // respuesta vieja de otro hospital o petición
        if (!data.success) return;
        fallosConsecutivosSala = 0;

        // Misma fuente que el cuadro grande: el turno actual nunca aparece en PROXIMOS
        proximos = (data.proximos || []).filter(p => !data.turnoActual || p.id !== data.turnoActual.id);

        mostrarLlamado(data.turnoActual);
        renderProximos(proximos, data.stats?.tiempoPromedio, data);
        actualizarStats(data.stats);
        actualizarEsperaPrioridad(data.esperaPrioridad);
    } catch (e) {
        console.error('Error al cargar sala:', e);
        fallosConsecutivosSala++;
        if (fallosConsecutivosSala >= 3) {
            // Después de varios fallos, asumir que el turno actual ya no es válido
            // y limpiar el banner para evitar turnos fantasmas.
            limpiarLlamado();
            fallosConsecutivosSala = 0;
        }
    }
}

// Objetivo de tiempo máximo (Manchester) por prioridad en minutos
const OBJETIVO_PRIORIDAD_MIN = {
    'ROJO': 0, 'NARANJA': 10, 'AMARILLO': 60, 'VERDE': 120, 'AZUL': 240
};

function normalizarPrioParaStats(p) {
    const map = {
        'P1-RESUCITACION': 'ROJO',
        'P2-EMERGENCIA': 'NARANJA',
        'P3-URGENCIA': 'AMARILLO',
        'P4-MENOS_URGENTE': 'VERDE',
        'P5-NO_URGENTE': 'AZUL'
    };
    return map[p] || p;
}

function formatearMin(num) {
    if (num === 0 || num === undefined || num === null) return '0';
    if (num < 60) return Math.round(num);
    const h = Math.floor(num / 60);
    const m = Math.round(num % 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function actualizarEsperaPrioridad(lista) {
    const valores = {};
    (lista || []).forEach(r => {
        const p = normalizarPrioParaStats(r.prioridad);
        valores[p] = r.esperaPromedioMin;
    });

    const orden = ['ROJO', 'NARANJA', 'AMARILLO', 'VERDE', 'AZUL'];
    const sufijos = { 'ROJO': 'Rojo', 'NARANJA': 'Naranja', 'AMARILLO': 'Amarillo', 'VERDE': 'Verde', 'AZUL': 'Azul' };

    orden.forEach(p => {
        const objEl = document.getElementById(`prioObj${sufijos[p]}`);
        const realEl = document.getElementById(`prioReal${sufijos[p]}`);
        if (objEl) objEl.textContent = OBJETIVO_PRIORIDAD_MIN[p];
        if (!realEl) return;
        // Sin cola en vivo la espera es 0: depende de los turnos actuales, no del histórico.
        realEl.textContent = formatearMin(valores[p]);
        realEl.title = '';
    });
}

function maskCedula(val) {
    if (!val || typeof val !== 'string') return 'Sin identificar';
    const nums = val.replace(/\D/g, '');
    if (nums.length >= 10) {
        return nums.slice(0, 3) + 'xxxxx' + nums.slice(-2);
    }
    if (nums.length >= 4) {
        return nums.slice(0, 1) + 'xxxx' + nums.slice(-2);
    }
    return nums;
}

// ---- Limpiar banner de turno actual ----
function limpiarLlamado() {
    clearTimeout(videoTimeout);
    const panel = document.getElementById('callPanel');
    const content = document.getElementById('callContent');
    const video = document.getElementById('videoContainer');
    const btnRellamar = document.getElementById('btnRellamar');
    const videoEl = document.getElementById('tvVideo');
    panel.classList.add('sin-turno');
    panel.style.background = '';
    btnRellamar.style.display = 'none';
    document.getElementById('callTurno').textContent = '---';
    document.getElementById('callPaciente').textContent = '';
    document.getElementById('callDetalles').style.display = 'none';
    document.getElementById('callHora').style.display = 'none';
    currentTurnoId = null;
    video.style.display = 'none';
    if (videoEl) videoEl.pause();
    content.style.display = 'block';
}

// ---- Mostrar paciente llamado ----
function mostrarLlamado(turno) {
    const panel = document.getElementById('callPanel');
    const content = document.getElementById('callContent');
    const video = document.getElementById('videoContainer');
    const prioridadBg = {
        'ROJO':    { bg: 'linear-gradient(145deg, #7F1D1D 0%, #EF4444 100%)' },
        'NARANJA': { bg: 'linear-gradient(145deg, #9A3412 0%, #F97316 100%)' },
        'AMARILLO':{ bg: 'linear-gradient(145deg, #92400E 0%, #F59E0B 100%)' },
        'VERDE':   { bg: 'linear-gradient(145deg, #064E3B 0%, #10B981 100%)' },
        'AZUL':    { bg: 'linear-gradient(145deg, #0B2F5C 0%, #2E86C1 100%)' }
    };

    const btnRellamar = document.getElementById('btnRellamar');
    const videoEl = document.getElementById('tvVideo');
    if (!videoEl._listenerInit) {
        videoEl._listenerInit = true;
        videoEl.addEventListener('ended', () => {
            videoIndex = (videoIndex + 1) % VIDEOS.length;
            videoEl.src = VIDEOS[videoIndex];
            videoEl.play().catch(() => {});
        });
    }

    if (!turno) {
        limpiarLlamado();
        return;
    }

    const prioNorm = normalizarPrioridad(turno.prioridad);

    // Si el turno ya no está en estado activo (llamado/en_triage), es un
    // turno "fantasma" (cambiado desde otra pantalla). Limpiar el banner.
    if (turno.estado && !['llamado', 'en_triage'].includes(turno.estado)) {
        limpiarLlamado();
        return;
    }

    // FIX: antes, si era el mismo turno (p. ej. un rellamado) solo se
    // actualizaba el color de fondo y no se restauraba la vista del
    // paciente si ya había cambiado al video. Ahora, si la pantalla ya
    // está en modo video, se vuelve a mostrar el panel del paciente y se
    // reinicia el timeout de 10s, igual que en una llamada nueva.
    if (currentTurnoId === turno.id) {
        const estilo = prioridadBg[prioNorm];
        panel.style.background = estilo ? estilo.bg : '';

        if (video.style.display !== 'none') {
            clearTimeout(videoTimeout);
            video.style.display = 'none';
            if (videoEl) videoEl.pause();

            content.style.display = 'block';
            content.style.animation = 'none';
            void content.offsetHeight;
            content.style.animation = 'fadeInUp 0.6s ease';

            videoTimeout = setTimeout(() => {
                content.style.display = 'none';
                video.style.display = 'flex';
                if (videoEl) {
                    if (!videoEl.src) videoEl.src = VIDEOS[0];
                    videoEl.play().catch(() => {});
                }
            }, 10000);
        }
        return;
    }

    clearTimeout(videoTimeout);

    panel.classList.remove('sin-turno');
    btnRellamar.style.display = 'block';
    btnRellamar.textContent = `${turno.turno}`;

    const estilo = prioridadBg[prioNorm];
    panel.style.background = estilo ? estilo.bg : '';

    currentTurnoId = turno.id;
    document.getElementById('callTurno').textContent = turno.turno;
    document.getElementById('callDetalles').style.display = 'none';
    document.getElementById('callHora').style.display = 'none';
    document.getElementById('callPaciente').textContent = '';

    content.style.display = 'block';
    content.style.animation = 'none';
    void content.offsetHeight;
    content.style.animation = 'fadeInUp 0.6s ease';

    video.style.display = 'none';
    if (videoEl) videoEl.pause();

    videoTimeout = setTimeout(() => {
        content.style.display = 'none';
        video.style.display = 'flex';
        if (videoEl) {
            if (!videoEl.src) videoEl.src = VIDEOS[0];
            videoEl.play().catch(() => {});
        }
    }, 10000);
}

// ---- Render próximos turnos ----
function renderProximos(lista, tiempoPromedio, data) {
    const container = document.getElementById('proximosLista');
    ultimoTiempoPromedio = tiempoPromedio || 8;

    if (intervaloEspera) clearInterval(intervaloEspera);

    if (!lista || lista.length === 0) {
        const rm = data && data.resumenMatriz;
        const m = data && data.matriz;
        let detalle = '';
        if (rm && Number(rm.totalPacientes) > 0) {
            const prefijo = m && m.id
                ? `Matrices del hospital · última #${escaparHtml(m.id)} · `
                : 'Matrices del hospital · ';
            detalle = `<small>${prefijo}${Number(rm.totalPacientes).toLocaleString('es-EC')} turnos · ` +
                `${Number(rm.atendidos).toLocaleString('es-EC')} atendidos · ` +
                `${Number(rm.ausentes).toLocaleString('es-EC')} ausentes</small>`;
        } else if (m && m.id) {
            detalle = `<small>Última matriz #${escaparHtml(m.id)} sin pacientes registrados</small>`;
        }
        container.innerHTML = `<div class="empty-proximos">No hay pacientes en espera${detalle}</div>`;
        return;
    }

    container.innerHTML = '';
    lista.forEach((p, i) => {
        const espera = calcularEspera(p, i, lista.length, ultimoTiempoPromedio, lista);
        const prioNorm = normalizarPrioridad(p.prioridad);
        const colorClass = PRIORIDAD_COLORS[p.prioridad] || PRIORIDAD_COLORS[prioNorm] || '';

        const card = document.createElement('div');
        card.className = `turno-card ${colorClass}`;
        if (PERMITIR_LLAMAR_DESDE_TARJETA) {
            // Evita llamados accidentales con un clic: pide confirmación antes de llamar.
            card.onclick = () => {
                if (window.confirm(`¿Llamar al turno ${p.turno}?`)) llamarTurno(p.id);
            };
        }
        const tiempoHTML = prioNorm === 'ROJO'
            ? '<div class="card-espera" style="font-weight:800;">Atención inmediata</div>'
            : `<div class="card-espera">${formatearTiempo(espera)}</div>`;
        card.innerHTML = `
            <div class="card-turno">${escaparHtml(p.turno)}</div>
            <div class="card-info">
                <div class="card-paciente">${maskCedula(p.paciente)}</div>
                <div class="card-especialidad">${escaparHtml(p.consultorio || '')}</div>
                ${tiempoHTML}
            </div>
        `;
        container.appendChild(card);
    });

    intervaloEspera = setInterval(actualizarEspera, 60000);
}

// ---- Actualizar estadísticas ----
function actualizarStats(stats) {
    if (!stats) return;
    document.getElementById('statPendientes').textContent = stats.pendientes || 0;
    document.getElementById('statTriage').textContent = stats.enTriage || 0;
    document.getElementById('statConsulta').textContent = stats.enConsulta || 0;
    document.getElementById('statAtendidos').textContent = stats.atendidos || 0;

    // Tiempo promedio basado en la cola en vivo; si no hay cola, mostrar el
    // promedio histórico de la última matriz para reflejar sus datos.
    if (proximos && proximos.length > 0) {
        const total = proximos.reduce((sum, p, i) => sum + calcularEspera(p, i, proximos.length, ultimoTiempoPromedio, proximos), 0);
        const promedio = Math.round(total / proximos.length);
        document.getElementById('statPromedio').textContent = promedio;
    } else {
        document.getElementById('statPromedio').textContent = stats.promedioMin ?? stats.tiempoPromedio ?? 0;
    }
}

// ---- Llamar turno (click en tarjeta) ----
async function llamarTurno(id) {
    if (typeof reproducirSonidoLlamada === 'function') reproducirSonidoLlamada();
    try {
        const ruta = `${API_URL}/api/turnos/${id}/llamar`;
        const url = typeof window.conHospitalActivo === 'function' ? window.conHospitalActivo(ruta) : ruta;
        const res = await fetch(url, { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            console.error('No se pudo llamar al turno:', data.message || data.error || `HTTP ${res.status}`);
            mostrarAviso('No se pudo llamar al turno');
            cargarSala();
            return;
        }
        if (typeof reproducirVozLlamada === 'function') {
            reproducirVozLlamada(data.turno.turno, data.turno.paciente);
        }
    } catch (e) {
        console.error('Error al llamar turno:', e);
        mostrarAviso('Sin conexión con el servidor');
    }
}

// ---- Rellamar ----
// Solo vuelve a anunciar el turno que se ve en pantalla. NUNCA llama a otro ni avanza la cola.
async function rellamar() {
    if (!currentTurnoId || rellamando) return;
    rellamando = true;
    const id = currentTurnoId;                // el turno visible en este momento
    if (typeof reproducirSonidoLlamada === 'function') reproducirSonidoLlamada();
    try {
        const ruta = `${API_URL}/api/turnos/${id}/rellamar`;
        const url = typeof window.conHospitalActivo === 'function' ? window.conHospitalActivo(ruta) : ruta;
        const res = await fetch(url, { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            console.error('No se pudo rellamar:', data.message || data.error || `HTTP ${res.status}`);
            mostrarAviso('No se pudo rellamar');
            // El turno cambio desde otra pantalla: re-sincronizar con el servidor
            // (mostrarLlamado limpia o actualiza el banner segun la fuente de verdad).
            cargarSala();
            return;
        }
        if (typeof reproducirVozLlamada === 'function') {
            reproducirVozLlamada(data.turno.turno, data.turno.paciente);
        }
    } catch (e) {
        console.error('Error al rellamar:', e);   // un fallo de red no borra el banner
        mostrarAviso('Sin conexión con el servidor');
    } finally {
        setTimeout(() => { rellamando = false; }, 1500);
    }
}

// ---- Inicialización ----
document.addEventListener('DOMContentLoaded', function () {
    if (window.alCambiarHospitalActivo) window.alCambiarHospitalActivo(() => cargarSala());
    cargarSala();
    if (window.cargarBadgeHospital) window.cargarBadgeHospital('badgeMatriz');

    if (typeof io === 'undefined') {
        actualizarConexion(false);
        console.error('Socket.IO no cargó; la pantalla seguirá refrescándose cada 15 s');
    } else {
        try {
            socket = io(API_URL, { transports: ['websocket', 'polling'] });
            socket.on('connect', () => actualizarConexion(true));
            socket.on('disconnect', () => actualizarConexion(false));
            socket.on('connect_error', () => actualizarConexion(false));

            socket.on('turno:llamado',          () => cargarSala());
            socket.on('turno:rellamado',        () => cargarSala());
            socket.on('turno:en_triage',        () => cargarSala());
            socket.on('turno:pendiente_medico', () => cargarSala());
            socket.on('turno:en_atencion',      () => cargarSala());
            socket.on('turno:finalizado',       () => cargarSala());
            socket.on('turno:no_asiste',        () => cargarSala());
            socket.on('turno:cancelado',        () => cargarSala());
            socket.on('turno:reiniciado',       () => cargarSala());
            socket.on('matriz:actualizada',     (d) => {
                if (window.adoptarHospitalDeEventoMatriz) window.adoptarHospitalDeEventoMatriz(d);
                cargarSala();
                if (window.cargarBadgeHospital) window.cargarBadgeHospital('badgeMatriz');
            });
        } catch (e) {
            console.error('No se pudo conectar Socket.IO:', e);
            actualizarConexion(false);
        }
    }

    // Refresco automático periódico: cualquier cambio en la BD
    // (incluido un UPDATE hecho directamente con SQL) se refleja
    // en la sala de espera sin necesidad de recargar la página.
    setInterval(cargarSala, 15000);

    document.addEventListener('click', () => {
        if (typeof getAudioCtx === 'function') getAudioCtx();
    }, { once: true });

    setInterval(actualizarReloj, 1000);
    actualizarReloj();
});

// Keyboard shortcut: Space to rellamar
document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat && e.target.id !== 'btnRellamar') rellamar();   // el boton ya reacciona solo al Espacio
    }
});