const API_URL = '';
let esperaSeq = 0;

// ---- Reloj y conexión ----
function actualizarReloj() {
    const ahora = new Date();
    document.getElementById('reloj').innerText = ahora.toLocaleTimeString('es-EC', { hour12: false });
}
setInterval(actualizarReloj, 1000);
actualizarReloj();

function actualizarConexion(conectado) {
    const dot = document.getElementById('connDot');
    if (dot) dot.classList.toggle('disconnected', !conectado);
}

// ---- Socket.IO: actualización en tiempo real ----
function conectarSocket() {
    if (typeof io === 'undefined') return;
    const socket = io(API_URL, { transports: ['websocket', 'polling'] });
    socket.on('connect', () => actualizarConexion(true));
    socket.on('disconnect', () => actualizarConexion(false));
    socket.on('connect_error', () => actualizarConexion(false));
    socket.on('turno:llamado',          cargarEspera);
    socket.on('turno:rellamado',        cargarEspera);
    socket.on('turno:en_triage',        cargarEspera);
    socket.on('turno:pendiente_medico', cargarEspera);
    socket.on('turno:en_atencion',      cargarEspera);
    socket.on('turno:finalizado',       cargarEspera);
    socket.on('turno:no_asiste',        cargarEspera);
    socket.on('turno:cancelado',        cargarEspera);
    socket.on('turno:reiniciado',       cargarEspera);
    socket.on('matriz:actualizada',     (d) => {
        if (window.adoptarHospitalDeEventoMatriz) window.adoptarHospitalDeEventoMatriz(d);
        cargarEspera();
        if (window.cargarBadgeHospital) window.cargarBadgeHospital('badgeMatriz');
    });
}

// ---- Normalización y tiempos ----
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

const TOPES_PRIORIDAD_MIN = {
    'ROJO': 0, 'NARANJA': 10, 'AMARILLO': 60, 'VERDE': 120, 'AZUL': 240
};

// Misma base que la sala de espera: tope Manchester +
// tiempo de consulta de TODOS los pacientes que ya están en cola en esa
// prioridad (incluido el último), que es lo que esperaría un paciente nuevo.
// Antes se tomaba la espera del último sin su propia consulta: faltaba un puesto.
function calcularEsperaPrioridad(prio, lista) {
    if (prio === 'ROJO') return 0;

    let espera = TOPES_PRIORIDAD_MIN[prio] || 60;
    const mismos = lista.filter(x => normalizarPrioridad(x.prioridad) === prio);
    for (const p of mismos) {
        const area = (p.consultorio || '').trim();
        espera += AREA_CONSULTA_MIN[area] || 15;
    }
    return espera;
}

function formatearTiempo(min) {
    if (min === undefined || min === null) return '--';
    if (min === 0) return '0 min';
    if (min < 60) return `${Math.round(min)} min`;
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

// ---- Carga de datos ----
const IDS_PRIORIDAD = {
    'ROJO': 'tiempoRojo',
    'NARANJA': 'tiempoNaranja',
    'AMARILLO': 'tiempoAmarillo',
    'VERDE': 'tiempoVerde',
    'AZUL': 'tiempoAzul'
};

async function cargarEspera() {
    const seq = ++esperaSeq;
    try {
        const url = window.conHospitalActivo
            ? window.conHospitalActivo(`${API_URL}/api/turnos/sala`)
            : `${API_URL}/api/turnos/sala`;
        const res = await fetch(url, { cache: 'no-store' });
        const data = await res.json();
        if (seq !== esperaSeq) return; // respuesta vieja de otro hospital o petición
        if (!data.success) return;

        const proximos = data.proximos || [];
        // Los tiempos de espera Manchester son en vivo: dependen de la cola actual
        // de turnos. Si no hay pacientes en espera, se muestran en 0.
        Object.keys(IDS_PRIORIDAD).forEach(prio => {
            const deEstaPrio = proximos.filter(x => normalizarPrioridad(x.prioridad) === prio);
            const ultimo = deEstaPrio[deEstaPrio.length - 1];
            const el = document.getElementById(IDS_PRIORIDAD[prio]);
            if (!el) return;
            el.textContent = formatearTiempo(ultimo ? calcularEsperaPrioridad(prio, proximos) : 0);
            el.title = '';
        });

        const nota = document.getElementById('notaEspera');
        if (nota) {
            nota.textContent = 'Los tiempos son estimados y pueden variar según la demanda y la prioridad de los pacientes.';
        }
    } catch (e) {
        console.error('Error al cargar espera:', e);
        actualizarConexion(false);
    }
}

if (window.alCambiarHospitalActivo) window.alCambiarHospitalActivo(() => cargarEspera());
cargarEspera();
if (window.cargarBadgeHospital) window.cargarBadgeHospital('badgeMatriz');
setInterval(cargarEspera, 15000);
conectarSocket();
