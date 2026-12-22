/* ============================================================================
   Menú principal — diseño menu_muestra con datos REALES de la API
   - Reloj y fecha (pie)
   - KPIs, dona, gráfico línea, tabla recientes, resumen del día -> API real
   - Campana de alertas (espera prolongada) -> API real
   - Botón Importar Matriz (CSV/Excel) en el header
   - Socket.IO: escucha matriz:actualizada y eventos de turnos
   menu actualizado para usar el backend con los nuevos cambios 
   ========================================================================== */

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Hospital activo (se guarda en el navegador; opcionalmente ?hospital=<id>)
// ---------------------------------------------------------------------------
const CLAVE_HOSPITAL = 'hospitalActivoId';
let catalogoHospitales = [];
let hospitalActivo = null;

function hospitalDeUrl() {
    const n = Number(new URLSearchParams(location.search).get('hospital'));
    return Number.isInteger(n) && n > 0 ? n : null;
}

function leerHospitalGuardado() {
    const n = Number(localStorage.getItem(CLAVE_HOSPITAL));
    return Number.isInteger(n) && n > 0 ? n : null;
}

function guardarHospitalActivo(id) {
    hospitalActivo = Number(id) || null;
    if (hospitalActivo) localStorage.setItem(CLAVE_HOSPITAL, String(hospitalActivo));
    else localStorage.removeItem(CLAVE_HOSPITAL);
}

function hospitalActual() {
    return catalogoHospitales.find(h => h.id === hospitalActivo) || null;
}

const NOMBRE_HOSPITAL_POR_DEFECTO = 'Hospital de Especialidades Portoviejo';

// Pinta el título de la página y el panel de hospital activo del encabezado.
// Se llama al iniciar, al subir una matriz y al recibir matriz:actualizada.
function pintarHospitalActivo(nombrePreferido) {
    const h = hospitalActual();
    const nombre = h ? h.nombre : (nombrePreferido || NOMBRE_HOSPITAL_POR_DEFECTO);
    const titulo = $('tituloMenuHospital');
    if (titulo) titulo.textContent = nombre;
    const panel = $('hospitalActivoDisplay');
    if (panel) panel.textContent = nombre;
    document.title = `Menú principal - ${nombre}`;
    return nombre;
}

function conHospital(url) {
    if (!hospitalActivo) return url;
    return url + (url.includes('?') ? '&' : '?') + 'hospital=' + encodeURIComponent(hospitalActivo);
}

async function cargarCatalogoHospitales() {
    const d = await getJSON('/api/hospitales');
    catalogoHospitales = d.hospitales || [];
    return catalogoHospitales;
}

function hospitalesDeProvincia(provincia) {
    return catalogoHospitales.filter(h => h.provincia === provincia);
}

function pintarSelectoresImportar() {
    const selProv = $('selProvinciaImportar');
    const selHosp = $('selHospitalImportar');
    if (!selProv || !selHosp) return;

    const provincias = [...new Set(catalogoHospitales.map(h => h.provincia))].sort((a, b) => a.localeCompare(b, 'es'));
    selProv.innerHTML = provincias.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');

    const actual = hospitalActual();
    if (actual) selProv.value = actual.provincia;
    if (!selProv.value && provincias.length) selProv.value = provincias[0];

    const llenarHospitales = (prov) => {
        const lista = hospitalesDeProvincia(prov);
        selHosp.innerHTML = lista.map(h => `<option value="${h.id}">${esc(h.nombre)}</option>`).join('');
        if (actual && actual.provincia === prov) selHosp.value = String(actual.id);
        else if (lista.length) selHosp.value = String(lista[0].id);
        actualizarAvisoHospitalImportar();
    };

    selProv.onchange = () => llenarHospitales(selProv.value);
    llenarHospitales(selProv.value);
}

function actualizarAvisoHospitalImportar() {
    const selHosp = $('selHospitalImportar');
    const aviso = $('avisoHospitalImportar');
    const btn = $('btnElegirArchivo');
    const h = catalogoHospitales.find(x => x.id === Number(selHosp && selHosp.value));
    if (aviso) {
        aviso.textContent = h
            ? `La matriz se guardará para ${h.nombre} (${h.provincia}).`
            : 'Selecciona la provincia y el hospital antes de elegir el archivo.';
    }
    if (btn) btn.disabled = !h;
}

async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status} en ${url}`);
    return r.json();
}

function numero(valor) {
    if (valor === null || valor === undefined || valor === '' || Number.isNaN(Number(valor))) return '0';
    return String(Number(valor));
}

function setTexto(id, valor) {
    const el = $(id);
    if (el) el.textContent = valor;
}

function esc(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

// Colores oficiales de prioridad
const COLOR_PRIORIDAD = {
    ROJO: '#DC2626',
    NARANJA: '#F97316',
    AMARILLO: '#EAB308',
    VERDE: '#16A34A',
    AZUL: '#2563EB',
    'SIN CLASIFICAR': '#94A3B8'
};

const ALIAS_PRIORIDAD = {
    'P1-RESUCITACION': 'ROJO',
    'P2-EMERGENCIA': 'NARANJA',
    'P3-URGENCIA': 'AMARILLO',
    'P4-MENOS_URGENTE': 'VERDE',
    'P5-NO_URGENTE': 'AZUL'
};

const ORDEN_PRIORIDAD = ['ROJO', 'NARANJA', 'AMARILLO', 'VERDE', 'AZUL', 'SIN CLASIFICAR'];

function nombrePrioridad(p) {
    if (!p) return 'Sin clasificar';
    const clave = ALIAS_PRIORIDAD[p] || p;
    if (clave === 'SIN CLASIFICAR') return 'Sin clasificar';
    return clave.charAt(0) + clave.slice(1).toLowerCase();
}

const ESTADOS = {
    pendiente: ['En espera', 'esp'],
    llamado: ['Llamado', 'esp'],
    en_triage: ['En triage', 'lil'],
    pendiente_medico: ['Pend. médico', 'lil'],
    en_atencion_medica: ['En atención', 'at'],
    finalizado: ['Atendido', 'ok'],
    no_asiste: ['No asistió', 'no'],
    cancelado: ['Cancelado', 'no']
};

// ---------------------------------------------------------------------------
// Reloj y fecha (pie)
// ---------------------------------------------------------------------------
function actualizarReloj() {
    const ahora = new Date();
    const f = ahora.toLocaleDateString('es-EC', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    const fecha = $('fecha');
    if (fecha) fecha.textContent = f.charAt(0).toUpperCase() + f.slice(1);
    const hora = $('hora');
    if (hora) hora.textContent = ahora.toLocaleTimeString('es-EC', { hour12: false });
    const fechaTop = $('fechaTop');
    if (fechaTop) {
        fechaTop.textContent = ahora.toLocaleDateString('es-EC', { day: '2-digit', month: 'short', year: 'numeric' });
    }
}
setInterval(actualizarReloj, 1000);
actualizarReloj();

// ---------------------------------------------------------------------------
// 1. KPIs de la sala (misma API que la Sala de Espera)
// ---------------------------------------------------------------------------
async function cargarKPIs() {
    try {
        const [d, resumen] = await Promise.all([
            getJSON(conHospital('/api/turnos/sala')),
            getJSON(conHospital('/api/kpis/resumen?matriz=acumulada'))
        ]);
        const s = d.stats || {};
        const pendientes = (s.pendientes === null || s.pendientes === undefined)
            ? (Array.isArray(d.proximos) ? d.proximos.length : 0)
            : s.pendientes;
        // Mismo cálculo que el dashboard (PROMEDIO ESTANCIA): suma de las etapas
        // del resumen de KPIs; si no hay etapas, usa el tiempo total de triage.
        const sumaEtapas = ['avg_espera_signos', 'avg_duracion_signos', 'avg_espera_triage', 'avg_duracion_triage']
            .reduce((acc, k) => acc + (Number(resumen[k]) || 0), 0);
        const promedio = sumaEtapas > 0
            ? Math.round(sumaEtapas)
            : Math.round(Number(resumen.avg_total_triage) || 0);

        setTexto('kpiAtendidos', numero(s.atendidos));
        setTexto('kpiTendAtendidos', Number(s.enConsulta) > 0 ? `+${s.enConsulta} en consulta médica` : 'Sin consultas activas');
        setTexto('kpiPendientes', numero(pendientes));
        setTexto('kpiTendPendientes', 'Esperando llamado (Triage)');
        setTexto('kpiPromedio', numero(promedio));
        setTexto('kpiTendPromedio', 'Tiempo promedio general');
        pintarTiemposPrioridad(d.esperaPrioridad);
        marcarConexion(true);
    } catch {
        marcarConexion(false);
    }
}

function formatearMin(min) {
    const n = Number(min);
    if (!Number.isFinite(n) || n <= 0) return '0 min';
    if (n < 60) return `${Math.round(n)} min`;
    const h = Math.floor(n / 60);
    const m = Math.round(n % 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function pintarTiemposPrioridad(filas) {
    const map = {};
    (filas || []).forEach(f => {
        const clave = ALIAS_PRIORIDAD[f.prioridad] || f.prioridad || 'SIN CLASIFICAR';
        map[clave] = f.esperaPromedioMin;
    });
    const ids = { ROJO: 'promRojo', NARANJA: 'promNaranja', AMARILLO: 'promAmarillo', VERDE: 'promVerde', AZUL: 'promAzul' };
    ORDEN_PRIORIDAD.forEach(p => {
        if (p === 'SIN CLASIFICAR' || !ids[p]) return;
        const el = $(ids[p]);
        if (!el) return;
        // Sin cola en vivo la espera es 0: depende de los turnos actuales, no del histórico.
        el.textContent = formatearMin(map[p]);
        el.title = '';
    });
}

// ---------------------------------------------------------------------------
// 2. Resumen del día (Totales / Atendidos / Pendientes / Cancelados)
// ---------------------------------------------------------------------------
async function cargarResumen() {
    try {
        const hoy = new Date();
        const hoyISO = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;
        let res = await getJSON(conHospital(`/api/kpis/resumen?fechaInicio=${hoyISO}&fechaFin=${hoyISO}&matriz=acumulada`));
        if ((res.total_pacientes || 0) === 0) {
            res = await getJSON(conHospital('/api/kpis/resumen?matriz=acumulada'));
            setTexto('chipPeriodo', 'General');
        } else {
            setTexto('chipPeriodo', 'Hoy');
        }
        setTexto('resTotales', numero(res.total_pacientes));
        setTexto('resAtendidos', numero(res.total_atendidos));
        setTexto('resPendientes', numero(res.total_pendientes));
        // Ausentes: agrupa los turnos no asistidos y los cancelados.
        setTexto('resCancelados', numero(res.total_ausentes));
    } catch {}
}

// ---------------------------------------------------------------------------
// 5. Última matriz subida (mostrar en header/header-actions)
// ---------------------------------------------------------------------------
async function cargarUltimaMatriz() {
    try {
        const res = await getJSON(conHospital('/api/matriz/ultima'));
        const total = Number(res.total_matrices) || 0;
        const chip = $('chipMatrices');
        if (chip) chip.textContent = `${total} ${total === 1 ? 'matriz' : 'matrices'}`;
        const kpiMatrices = $('kpiMatrices');
        if (kpiMatrices) kpiMatrices.textContent = total;
        const info = $('infoMatriz');
        if (!info) return;
        if (!res.success) {
            info.innerHTML = `<b>Sin matrices para este hospital</b><small>${total} ${total === 1 ? 'matriz' : 'matrices'} en la red</small>`;
            return;
        }
        const m = res.matriz;
        const validada = m.validada ? '✓ Validada' : '✗ Pendiente';
        const fecha = m.fecha_subida ? new Date(m.fecha_subida).toLocaleString('es-EC', { dateStyle: 'short', timeStyle: 'short' }) : '';
        info.innerHTML = `
            <b>Última matriz #${m.id}</b> · ${esc(m.hospital || 'Sin hospital')}
            <small>${esc(m.nombre_archivo)} · ${m.total_filas || 0} filas · ${validada}${fecha ? ' · ' + esc(fecha) : ''}</small>
            <small><b>${total}</b> ${total === 1 ? 'matriz subida' : 'matrices subidas'} en total</small>
        `;
    } catch (e) {
        const info = $('infoMatriz');
        if (info) info.innerHTML = 'Error al cargar la última matriz';
    }
}

// ---------------------------------------------------------------------------
// 3. Dona: Turnos por Especialidad (usamos prioridades reales)
// ---------------------------------------------------------------------------
function pintarDonut(filas) {
    const anillo = $('anilloPrioridad');
    const valor = $('donaValor');
    const etiqueta = $('donaEtiqueta');
    const leyenda = $('leyendaPrioridad');

    const acumulado = {};
    (filas || []).forEach(f => {
        const clave = ALIAS_PRIORIDAD[f.prioridad] || f.prioridad || 'SIN CLASIFICAR';
        acumulado[clave] = (acumulado[clave] || 0) + (parseInt(f.cantidad, 10) || 0);
    });

    const grupos = ORDEN_PRIORIDAD.filter(p => acumulado[p] > 0).map(p => ({ nombre: p, cantidad: acumulado[p] }));
    const total = grupos.reduce((a, g) => a + g.cantidad, 0);

    if (!total) {
        anillo.style.background = 'conic-gradient(#e3e9f4 0 100%)';
        valor.textContent = '--';
        etiqueta.textContent = 'Sin datos';
        leyenda.innerHTML = '<li style="color:var(--suave)">Sin turnos registrados</li>';
        return;
    }

    let acumuladoPct = 0;
    const paradas = grupos.map(g => {
        const desde = acumuladoPct / total * 100;
        acumuladoPct += g.cantidad;
        const hasta = acumuladoPct / total * 100;
        return `${COLOR_PRIORIDAD[g.nombre]} ${desde.toFixed(2)}% ${hasta.toFixed(2)}%`;
    });
    anillo.style.background = `conic-gradient(${paradas.join(',')})`;

    const principal = grupos.slice().sort((a, b) => b.cantidad - a.cantidad)[0];
    valor.textContent = Math.round(principal.cantidad / total * 100) + '%';
    etiqueta.textContent = nombrePrioridad(principal.nombre);

    leyenda.innerHTML = grupos.map(g => {
        const pct = Math.round(g.cantidad / total * 100);
        return `<li style="--c:${COLOR_PRIORIDAD[g.nombre]}">${esc(nombrePrioridad(g.nombre))}<span>${pct}%</span></li>`;
    }).join('');
}

// ---------------------------------------------------------------------------
// 4. Línea: Evolución de Turnos (por hora del día)
// ---------------------------------------------------------------------------
function pintarLinea(filas) {
    const svg = $('graficoEvolucion');
    const tooltip = $('tooltipEvolucion');
    const ocultarTooltip = () => {
        if (tooltip) tooltip.hidden = true;
        const guia = $('guiaEvolucion');
        const punto = $('puntoActivoEvolucion');
        if (guia) guia.setAttribute('visibility', 'hidden');
        if (punto) punto.setAttribute('visibility', 'hidden');
    };
    svg.onpointermove = null;
    svg.onpointerleave = null;
    ocultarTooltip();

    const porHora = new Array(24).fill(0);
    (filas || []).forEach(f => {
        const h = parseInt(f.hora, 10);
        if (h >= 0 && h < 24) porHora[h] = parseInt(f.cantidad, 10) || 0;
    });
    const total = porHora.reduce((a, b) => a + b, 0);
    if (!total) {
        svg.innerHTML = '<text x="210" y="85" text-anchor="middle" font-size="12" fill="#5d6c87">Sin turnos registrados</text>';
        return;
    }

    const X0 = 30, X1 = 410, Y0 = 20, Y1 = 140;
    const max = Math.max(...porHora);
    const px = h => X0 + (X1 - X0) * h / 23;
    const py = v => Y1 - (Y1 - Y0) * v / max;

    let rejilla = '';
    for (let i = 0; i <= 4; i++) {
        const y = Y0 + (Y1 - Y0) * i / 4;
        rejilla += `<line x1="${X0}" y1="${y}" x2="${X1}" y2="${y}" stroke="#EEF2F7"/>`;
    }

    const puntos = porHora.map((v, h) => `${px(h).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
    const horas = [0, 4, 8, 12, 16, 20].map(h => `<text x="${px(h).toFixed(1)}" y="160" text-anchor="middle" font-size="10" fill="#5C6B82">${String(h).padStart(2,'0')}:00</text>`).join('');

    svg.innerHTML = `
        <defs>
            <linearGradient id="gradEvolucion" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#1A56DB" stop-opacity=".22"/>
                <stop offset="100%" stop-color="#1A56DB" stop-opacity="0"/>
            </linearGradient>
        </defs>
        ${rejilla}
        <line id="guiaEvolucion" x1="0" y1="${Y0}" x2="0" y2="${Y1}" stroke="#1A56DB" stroke-opacity=".22" stroke-dasharray="3 3" visibility="hidden" pointer-events="none"/>
        <polyline fill="url(#gradEvolucion)" stroke="none" points="${puntos} ${X1},${Y1} ${X0},${Y1}"/>
        <polyline fill="none" stroke="#1A56DB" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${puntos}"/>
        <circle id="puntoActivoEvolucion" r="4.5" fill="#1A56DB" stroke="#fff" stroke-width="2" visibility="hidden" pointer-events="none"/>
        ${horas}
        <g font-size="10" fill="#5C6B82">
            <circle cx="20" cy="10" r="4" fill="#1A56DB"/>
            <text x="28" y="13">Turnos registrados · total ${total}</text>
        </g>`;

    const guia = $('guiaEvolucion');
    const punto = $('puntoActivoEvolucion');
    const horaTooltip = $('tooltipEvolucionHora');
    const valorTooltip = $('tooltipEvolucionValor');

    const mostrarHora = (h) => {
        const valor = porHora[h];
        const x = px(h);
        const y = py(valor);
        if (guia) {
            guia.setAttribute('x1', x.toFixed(1));
            guia.setAttribute('x2', x.toFixed(1));
            guia.setAttribute('visibility', 'visible');
        }
        if (punto) {
            punto.setAttribute('cx', x.toFixed(1));
            punto.setAttribute('cy', y.toFixed(1));
            punto.setAttribute('visibility', 'visible');
        }
        if (!tooltip) return;
        if (horaTooltip) horaTooltip.textContent = `${String(h).padStart(2, '0')}:00`;
        if (valorTooltip) valorTooltip.textContent = String(valor);
        tooltip.hidden = false;

        const rectSvg = svg.getBoundingClientRect();
        const wrap = svg.parentElement;
        const rectWrap = wrap.getBoundingClientRect();
        const ancho = tooltip.offsetWidth;
        const alto = tooltip.offsetHeight;
        const anchorX = (rectSvg.left - rectWrap.left) + (x / 420) * rectSvg.width;
        const anchorY = (rectSvg.top - rectWrap.top) + (y / 170) * rectSvg.height;
        let left = anchorX - ancho / 2;
        left = Math.max(4, Math.min(left, rectWrap.width - ancho - 4));
        let top = anchorY - alto - 12;
        if (top < 0) top = anchorY + 14;
        if (top + alto > rectWrap.height) top = Math.max(0, anchorY - alto - 12);
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;
    };

    svg.onpointermove = (ev) => {
        const ctm = svg.getScreenCTM();
        if (!ctm) return;
        const pt = svg.createSVGPoint();
        pt.x = ev.clientX;
        pt.y = ev.clientY;
        const loc = pt.matrixTransform(ctm.inverse());
        let h = Math.round(((loc.x - X0) / (X1 - X0)) * 23);
        h = Math.max(0, Math.min(23, h));
        mostrarHora(h);
    };
    svg.onpointerleave = ocultarTooltip;
}

// ---------------------------------------------------------------------------
// 5. Tabla Turnos Recientes
// ---------------------------------------------------------------------------
function fechaReferencia(t) {
    const f = t.fecha_llamado || t.fecha_triage || t.fecha_turno;
    const ms = f ? new Date(f).getTime() : 0;
    return Number.isNaN(ms) ? 0 : ms;
}
function horaCorta(f) {
    if (!f) return '--:--';
    const d = new Date(f);
    if (Number.isNaN(d.getTime())) return '--:--';
    return d.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false });
}
async function cargarRecientes() {
    // El menú actual no tiene tabla de recientes: evita la petición si no existe el destino.
    if (!$('cuerpoTablaRecientes')) return;
    try {
        const turnos = await getJSON(conHospital('/api/turnos?matriz=ultima'));
        const recientes = (turnos || []).slice().sort((a, b) => fechaReferencia(b) - fechaReferencia(a)).slice(0, 3);
        const cuerpo = $('cuerpoTablaRecientes');
        if (!cuerpo) return;
        if (!recientes.length) {
            cuerpo.innerHTML = '<tr><td colspan="5" class="vacío">Sin turnos registrados</td></tr>';
            return;
        }
        cuerpo.innerHTML = recientes.map(t => {
            const [texto, clase] = ESTADOS[t.estado] || [t.estado || '—', 'no'];
            const especialidad = t.medico_responsable || 'General';
            const paciente = t.paciente ? (t.paciente.length > 18 ? t.paciente.slice(0, 17) + '…' : t.paciente) : '—';
            return `<tr>
                <td>${esc(paciente)}</td>
                <td>${esc(especialidad)}</td>
                <td><b>${esc(t.turno || '—')}</b></td>
                <td><span class="est ${clase}">${texto}</span></td>
                <td>${horaCorta(t.fecha_llamado || t.fecha_triage || t.fecha_turno)}</td>
            </tr>`;
        }).join('');
    } catch {}
}

// ---------------------------------------------------------------------------
// 6. Alertas (badge de la campana)
// ---------------------------------------------------------------------------
async function cargarAlertas() {
    // El menú actual no tiene campana/badge de alertas: evita la petición si no existe el destino.
    if (!$('alertasCount')) return;
    try {
        const d = await getJSON(conHospital('/api/kpis/alertas'));
        const total = parseInt(d.total, 10) || 0;
        const badge = $('alertasCount');
        if (!badge) return;
        badge.textContent = total > 99 ? '99+' : total;
        badge.classList.toggle('oculto', total === 0);
    } catch {}
}

// ---------------------------------------------------------------------------
// Refresco periódico
// ---------------------------------------------------------------------------
async function refrescarTodo() {
    await Promise.allSettled([cargarKPIs(), cargarResumen(), cargarAlertas(), cargarRecientes()]);
}

async function inicializarMenu() {
    try {
        await cargarCatalogoHospitales();
    } catch (e) {
        console.error('No se pudo cargar el catálogo de hospitales:', e);
    }
    const deUrl = hospitalDeUrl();
    const guardado = leerHospitalGuardado();
    // Solo se aceptan hospitales del catálogo visible (MSP). Si había guardado un IESS,
    // se descarta y se elige un hospital MSP válido.
    const existe = (id) => !!id && catalogoHospitales.some(h => Number(h.id) === Number(id));
    const conMatrices = catalogoHospitales.find(h => Number(h.matrices) > 0);
    const porDefecto = (existe(deUrl) ? deUrl : null)
        || (existe(guardado) ? guardado : null)
        || (conMatrices ? conMatrices.id : (catalogoHospitales[0] && catalogoHospitales[0].id))
        || null;
    guardarHospitalActivo(porDefecto);
    pintarHospitalActivo();
    pintarSelectoresImportar();
    await Promise.allSettled([cargarUltimaMatriz(), refrescarTodo(), cargarGraficos()]);
}

inicializarMenu();
setInterval(cargarKPIs, 15000);
setInterval(() => Promise.allSettled([cargarResumen(), cargarAlertas(), cargarRecientes()]), 60000);

// Si el hospital activo cambia desde otra pestaña, este menú se actualiza también.
window.addEventListener('storage', (e) => {
    if (e.key !== CLAVE_HOSPITAL) return;
    const n = Number(e.newValue);
    if (!Number.isInteger(n) || n <= 0 || n === hospitalActivo) return;
    guardarHospitalActivo(n);
    pintarHospitalActivo();
    Promise.allSettled([cargarUltimaMatriz(), refrescarTodo(), cargarGraficos()]);
});

// ---------------------------------------------------------------------------
// Cargar gráficos una vez (y al cambiar filtro de fecha si existiera)
// ---------------------------------------------------------------------------
async function cargarGraficos() {
    try {
        const hoy = new Date();
        const hoyISO = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;
        const [prioridades, horas] = await Promise.all([
            getJSON(conHospital('/api/kpis/prioridad?matriz=acumulada')),
            getJSON(conHospital('/api/kpis/tendencia-hora?matriz=acumulada'))
        ]);
        pintarDonut(prioridades);
        pintarLinea(horas);
    } catch {}
}

// ---------------------------------------------------------------------------
// Socket.IO: refresco instantáneo ante eventos de turnos y matriz actualizada
// ---------------------------------------------------------------------------
let temporizadorRefresco = null;
function refrescarPronto() {
    if (temporizadorRefresco) return;
    temporizadorRefresco = setTimeout(() => {
        temporizadorRefresco = null;
        Promise.allSettled([cargarKPIs(), cargarResumen(), cargarAlertas(), cargarRecientes(), cargarGraficos()]);
    }, 1200);
}
// Cuando llega nueva matriz, actualizar el badge en el header
if (window.io) {
    try {
        const socket = io();
        socket.on('connect', () => marcarConexion(true));
        socket.on('disconnect', () => marcarConexion(false));
        ['turno:llamado', 'turno:en_triage', 'turno:en_atencion',
        'turno:finalizado', 'turno:no_asiste', 'turno:cancelado',
        'turno:reiniciado'].forEach(evento => socket.on(evento, refrescarPronto));
        socket.on('matriz:actualizada', async (d) => {
            // El evento trae el hospital de la matriz recién subida, incluso si
            // la subida se hizo desde otra PC. Es la fuente de verdad del título.
            if (d && d.hospitalId) guardarHospitalActivo(d.hospitalId);
            if (d && (d.hospitalId || d.hospital)) pintarHospitalActivo(d.hospital);
            await Promise.allSettled([cargarUltimaMatriz(), refrescarTodo(), cargarGraficos()]);
        });
    } catch {}
}

// ---------------------------------------------------------------------------
// Importar Matriz de Turnos (CSV/Excel) — botón en el header
// ---------------------------------------------------------------------------
const btnImportarMatriz = $('btnImportarMatriz');
const inputMatrizMenu = $('fileMatrizMenu');
const msgMatriz = $('msgMatriz');
const textoBtnMatriz = $('textoBtnMatriz');
const modalMatriz = $('modalMatriz');
let temporizadorMsg = null, archivoMatriz = null, analisisMatriz = null;

function mostrarMensajeMatriz(clase, texto, ms) {
    clearTimeout(temporizadorMsg);
    msgMatriz.className = 'msg-matriz ' + clase;
    msgMatriz.textContent = texto;
    if (ms) temporizadorMsg = setTimeout(() => { msgMatriz.className = 'msg-matriz'; }, ms);
}

// ---- Ventana emergente ----
function reiniciarModal() {
    archivoMatriz = null; analisisMatriz = null;
    $('pasoArchivo').hidden = false; $('pasoMapeo').hidden = true;
    $('btnOtroArchivo').hidden = true; $('btnConfirmarMatriz').disabled = true;
    $('errorModal').textContent = ''; $('cuerpoMapeo').innerHTML = '';
    inputMatrizMenu.value = '';
    pintarSelectoresImportar();
}
function abrirModal() {
    if (btnImportarMatriz.classList.contains('ocupado')) return;
    reiniciarModal();
    modalMatriz.hidden = false;
    document.body.classList.add('modal-abierto');
    const sel = $('selHospitalImportar');
    if (sel) sel.focus();
    else $('btnElegirArchivo').focus();
}
function cerrarModal() {
    modalMatriz.hidden = true;
    document.body.classList.remove('modal-abierto');
    btnImportarMatriz.focus();
}

btnImportarMatriz.addEventListener('click', (e) => { e.preventDefault(); abrirModal(); });
modalMatriz.addEventListener('click', (e) => {
    if (e.target === modalMatriz || e.target.closest('[data-cerrar]')) cerrarModal();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modalMatriz.hidden) cerrarModal(); });

$('btnElegirArchivo').addEventListener('click', () => {
    if (!$('selHospitalImportar').value) {
        const aviso = $('errorModal');
        aviso.className = 'error-modal';
        aviso.textContent = 'Primero selecciona el hospital al que pertenece la matriz.';
        return;
    }
    inputMatrizMenu.click();
});
$('btnOtroArchivo').addEventListener('click', reiniciarModal);
inputMatrizMenu.addEventListener('change', (e) => {
    const archivo = e.target.files[0];
    if (archivo) analizarArchivo(archivo);
});
const zona = $('zonaArchivo');
['dragenter', 'dragover'].forEach(ev => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add('arrastrando'); }));
['dragleave', 'drop'].forEach(ev => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.remove('arrastrando'); }));
zona.addEventListener('drop', (e) => {
    const archivo = e.dataTransfer.files[0];
    if (archivo) analizarArchivo(archivo);
});

// ---- Paso 1: leer el archivo y pedir sugerencias de emparejamiento ----
async function analizarArchivo(archivo) {
    const hospitalId = Number($('selHospitalImportar').value);
    if (!hospitalId) {
        const aviso = $('errorModal');
        aviso.className = 'error-modal';
        aviso.textContent = 'Selecciona el hospital antes de leer el archivo.';
        return;
    }
    const aviso = $('errorModal');
    aviso.className = 'error-modal info';
    aviso.textContent = 'Leyendo ' + archivo.name + '…';
    try {
        const formData = new FormData();
        formData.append('archivo', archivo);
        const r = await fetch('/api/matriz/analizar', { method: 'POST', body: formData });
        let d = null;
        try { d = await r.json(); } catch { d = null; }
        if (!d && r.status === 404) throw new Error('El servidor no reconoce la ruta de análisis (404). Reemplaza backend/server.js por el nuevo y reinicia el servidor.');
        if (!d || !d.success) throw new Error((d && d.error) || `No se pudo leer el archivo (el servidor respondió ${r.status}).`);
        archivoMatriz = archivo; analisisMatriz = d;
        pintarMapeo(d);
    } catch (err) {
        aviso.className = 'error-modal';
        aviso.textContent = err.message;
        inputMatrizMenu.value = '';
    }
}

// ---- Paso 2: tabla de emparejamiento ----
function pintarMapeo(d) {
    $('pasoArchivo').hidden = true; $('pasoMapeo').hidden = false; $('btnOtroArchivo').hidden = false;
    const h = catalogoHospitales.find(x => x.id === Number($('selHospitalImportar').value));
    $('resumenArchivo').textContent = `${d.archivo} · ${d.totalFilas} filas · ${d.columnas.length} columnas${h ? ' · ' + h.nombre : ''}`;
    const cuerpo = $('cuerpoMapeo');
    cuerpo.innerHTML = '';
    d.campos.forEach(c => {
        const tr = document.createElement('tr');
        const tdCampo = document.createElement('td');
        tdCampo.textContent = c.etiqueta;
        if (c.requerido) { const m = document.createElement('span'); m.className = 'req-m'; m.textContent = ' *'; tdCampo.appendChild(m); }
        const tdSel = document.createElement('td');
        const sel = document.createElement('select');
        sel.dataset.campo = c.campo;
        sel.setAttribute('aria-label', 'Columna del archivo para ' + c.etiqueta);
        const vacio = document.createElement('option');
        vacio.value = ''; vacio.textContent = '— No importar —';
        sel.appendChild(vacio);
        d.columnas.forEach(col => {
            const o = document.createElement('option');
            o.value = col; o.textContent = col;
            sel.appendChild(o);
        });
        sel.value = c.sugerida || '';
        sel.addEventListener('change', actualizarMapeo);
        tdSel.appendChild(sel);
        const tdEj = document.createElement('td');
        tdEj.className = 'ej';
        tr.append(tdCampo, tdSel, tdEj);
        cuerpo.appendChild(tr);
    });
    actualizarMapeo();
}

function leerMapeo() {
    const m = {};
    document.querySelectorAll('#cuerpoMapeo select').forEach(s => { m[s.dataset.campo] = s.value; });
    return m;
}

function actualizarMapeo() {
    const d = analisisMatriz, m = leerMapeo();
    document.querySelectorAll('#cuerpoMapeo select').forEach(s => {
        const campo = d.campos.find(c => c.campo === s.dataset.campo);
        s.classList.toggle('falta', campo.requerido && !s.value);
        const celda = s.closest('tr').querySelector('.ej');
        celda.textContent = s.value ? (d.muestra[s.value] || '') : '';
    });
    const faltan = d.campos.filter(c => c.requerido && !m[c.campo]);
    $('avisoMapeo').textContent = faltan.length ? 'Falta asignar: ' + faltan.map(c => c.etiqueta).join(', ') : '';
    $('btnConfirmarMatriz').disabled = faltan.length > 0;
}

$('btnConfirmarMatriz').addEventListener('click', async () => {
    if (!archivoMatriz) return;
    const hospitalId = Number($('selHospitalImportar').value);
    if (!hospitalId) {
        $('errorModal').className = 'error-modal';
        $('errorModal').textContent = 'Selecciona el hospital al que pertenece la matriz.';
        return;
    }
    const archivo = archivoMatriz, mapeo = leerMapeo();
    cerrarModal();
    await subirMatriz(archivo, mapeo, hospitalId);
});

// ---- Paso 3: importar con el emparejamiento elegido ----
async function subirMatriz(archivo, mapeo, hospitalId) {
    mostrarMensajeMatriz('cargando', 'Subiendo ' + archivo.name + '… (las matrices grandes pueden tardar unos minutos)');
    btnImportarMatriz.classList.add('ocupado');
    if (textoBtnMatriz) textoBtnMatriz.textContent = 'Subiendo…';
    const ctrl = new AbortController();
    // Las matrices grandes (decenas de miles de filas) pueden tardar más de un minuto en Supabase.
    const corte = setTimeout(() => ctrl.abort(), 300000);
    try {
        const formData = new FormData();
        formData.append('archivo', archivo);
        formData.append('mapeo', JSON.stringify(mapeo));
        formData.append('hospital_id', String(hospitalId));
        const r = await fetch('/api/matriz/importar', { method: 'POST', body: formData, signal: ctrl.signal });
        let d = null;
        try { d = await r.json(); } catch { d = null; }
        console.log('Importar matriz -> HTTP', r.status, d);
        if (!d) {
            mostrarMensajeMatriz('error', `El servidor respondió ${r.status} sin un mensaje válido.`, 8000);
        } else if (d.success) {
            // La matriz recién subida pasa a ser el hospital activo del Menú.
            guardarHospitalActivo(hospitalId);
            pintarHospitalActivo();
            mostrarMensajeMatriz('ok', d.mensaje || 'Matriz importada.', 6000);
            await Promise.allSettled([cargarUltimaMatriz(), cargarKPIs(), cargarResumen(), cargarAlertas(), cargarRecientes(), cargarGraficos()]);
        } else {
            mostrarMensajeMatriz('error', d.error || d.mensaje || 'Error al importar', 8000);
        }
    } catch (err) {
        console.error('Importar matriz falló:', err);
        mostrarMensajeMatriz('error', err.name === 'AbortError'
            ? 'El servidor tardó demasiado en responder. Intenta de nuevo.'
            : 'Error de conexión al subir la matriz.', 8000);
    } finally {
        clearTimeout(corte);
        btnImportarMatriz.classList.remove('ocupado');
        if (textoBtnMatriz) textoBtnMatriz.textContent = '+ Subir matriz';
    }
}

function marcarConexion(conectado) {
    // Guarda el estado real de la conexión sin agregar elementos visuales nuevos.
    document.body.dataset.conexion = conectado ? 'online' : 'offline';
}
