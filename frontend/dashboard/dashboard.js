// ============================================================
// Dashboard KPI - Red de Hospitales
// Vista general (tarjetas) + detalle del hospital en modal
// ============================================================

const API_URL = '/api';
const AUTO_REFRESH_MS = 30000;

let datosRed = null;
let hospitalActual = null;
let autoRefreshEnabled = true;
let autoRefreshInterval = null;
let socketTiempoReal = null;
let socketRefreshTimer = null;
let chartDemandaHora = null;
let chartPrioridades = null;
let chartEdad = null;
let ultimaDemandaHora = null;
let ultimasPrioridades = null;
let ultimaEdad = null;
let ultimoBotonDetalle = null;
// Secuencias para descartar respuestas viejas si se cambia de período rápido.
let detalleSeq = 0;
let redSeq = 0;

// Filtros de período por hospital (se guardan aunque se vuelva a pintar la red).
const filtrosCards = new Map();

// ------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------
function esc(v) {
    return String(v == null ? '' : v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function num(v) {
    return Number(v || 0).toLocaleString('es-EC');
}

function isoLocal(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dia = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dia}`;
}

function valor(id) {
    const el = document.getElementById(id);
    return el ? el.value : '';
}

function lista(x) {
    if (Array.isArray(x)) return x;
    if (x && Array.isArray(x.value)) return x.value;
    return [];
}

function ubicacionDe(h) {
    return h.ciudad ? `${h.ciudad}, ${h.provincia}` : (h.provincia || 'Sin ubicación');
}

// Zonas administrativas de salud (MSP) por provincia. El esquema aún no
// guarda la zona, así que se deriva de la provincia del hospital.
const ZONA_POR_PROVINCIA = new Map([
    ['Esmeraldas', 'Zona 1'], ['Carchi', 'Zona 1'], ['Imbabura', 'Zona 1'], ['Sucumbíos', 'Zona 1'],
    ['Napo', 'Zona 2'], ['Orellana', 'Zona 2'],
    ['Cotopaxi', 'Zona 3'], ['Tungurahua', 'Zona 3'], ['Chimborazo', 'Zona 3'], ['Pastaza', 'Zona 3'],
    ['Manabí', 'Zona 4'], ['Santo Domingo de los Tsáchilas', 'Zona 4'],
    ['Bolívar', 'Zona 5'], ['Los Ríos', 'Zona 5'], ['Santa Elena', 'Zona 5'], ['Galápagos', 'Zona 5'],
    ['Azuay', 'Zona 6'], ['Cañar', 'Zona 6'], ['Morona Santiago', 'Zona 6'],
    ['El Oro', 'Zona 7'], ['Loja', 'Zona 7'], ['Zamora Chinchipe', 'Zona 7'],
    ['Guayas', 'Zona 8'],
    ['Pichincha', 'Zona 9']
]);

function zonaDe(h) {
    const provincia = h.provincia || '';
    const zona = ZONA_POR_PROVINCIA.get(provincia);
    if (zona) return `${zona} · ${provincia}`;
    return provincia ? `Sin zona · ${provincia}` : 'Sin zona';
}

function filtrosDeHospital(id) {
    const clave = Number(id);
    if (!filtrosCards.has(clave)) {
        filtrosCards.set(clave, { periodo: 'todos', desde: '', hasta: '' });
    }
    return filtrosCards.get(clave);
}

function setPeriodoActivo(periodo) {
    try { periodoActivo = periodo || 'todos'; } catch (e) { /* la exportación usa su propio valor */ }
}

function rangoPeriodo(periodo) {
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    let desde = null;
    let hasta = null;

    switch (periodo) {
        case 'semana_actual': {
            const lunes = new Date(hoy);
            const dia = (lunes.getDay() + 6) % 7;
            lunes.setDate(lunes.getDate() - dia);
            desde = lunes;
            hasta = hoy;
            break;
        }
        case 'semana_anterior': {
            const lunes = new Date(hoy);
            const dia = (lunes.getDay() + 6) % 7;
            lunes.setDate(lunes.getDate() - dia - 7);
            desde = lunes;
            hasta = new Date(lunes);
            hasta.setDate(lunes.getDate() + 6);
            break;
        }
        case 'mes_actual':
            desde = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
            hasta = hoy;
            break;
        case 'mes_anterior':
            desde = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
            hasta = new Date(hoy.getFullYear(), hoy.getMonth(), 0);
            break;
        case 'trimestre':
            desde = new Date(hoy);
            desde.setMonth(desde.getMonth() - 3);
            hasta = hoy;
            break;
        case 'anio_actual':
            desde = new Date(hoy.getFullYear(), 0, 1);
            hasta = hoy;
            break;
        case 'anio_anterior':
            desde = new Date(hoy.getFullYear() - 1, 0, 1);
            hasta = new Date(hoy.getFullYear() - 1, 11, 31);
            break;
        default:
            return null;
    }

    return { desde, hasta };
}

// ------------------------------------------------------------
// Inicio
// ------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('btnRefresh').addEventListener('click', refrescar);
    document.getElementById('btnAutoRefresh').addEventListener('click', toggleAutoRefresh);
    document.getElementById('btnCerrarDetalle').addEventListener('click', cerrarDetalle);
    document.getElementById('btnVolverRed').addEventListener('click', cerrarDetalle);
    document.getElementById('modalBackdrop').addEventListener('click', cerrarDetalle);
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !document.getElementById('modalDetalle').hidden) cerrarDetalle();
    });

    document.getElementById('fZona').addEventListener('change', renderRed);
    document.getElementById('fProvincia').addEventListener('change', renderRed);
    document.getElementById('fTipo').addEventListener('change', renderRed);

    const grid = document.getElementById('redGrid');
    grid.addEventListener('click', manejarClickRed);

    document.querySelectorAll('#detalleChipsPeriodo button').forEach(btn => {
        btn.addEventListener('click', () => aplicarPeriodoDetalle(btn.dataset.periodo, btn));
    });
    document.getElementById('detalleFechaDesde').addEventListener('change', alCambiarFechaDetalle);
    document.getElementById('detalleFechaHasta').addEventListener('change', alCambiarFechaDetalle);

    document.getElementById('btnExportExcel').addEventListener('click', () => {
        if (!hospitalActual || typeof exportarExcel !== 'function') return;
        const f = filtrosDeHospital(hospitalActual.id);
        setPeriodoActivo(f.periodo);
        exportarExcel(f.desde, f.hasta, hospitalActual.id, hospitalActual.nombre);
    });
    document.getElementById('btnExportPDF').addEventListener('click', () => {
        if (!hospitalActual || typeof exportarPDF !== 'function') return;
        const f = filtrosDeHospital(hospitalActual.id);
        setPeriodoActivo(f.periodo);
        exportarPDF(f.desde, f.hasta, hospitalActual.id, hospitalActual.nombre);
    });

    cargarRed();
    startAutoRefresh();
    iniciarSocket();
});

// ------------------------------------------------------------
// Vista general de la red
// ------------------------------------------------------------
async function cargarRed() {
    const seq = ++redSeq;
    const grid = document.getElementById('redGrid');
    if (grid && !datosRed) {
        grid.innerHTML = '<div class="red-vacio">Cargando hospitales con matrices…</div>';
    }
    try {
        const res = await fetch(`${API_URL}/red/resumen`, { cache: 'no-store' }).then(r => r.json());
        if (seq !== redSeq) return; // ya hay una respuesta más nueva
        if (!res.success) throw new Error(res.error || 'No se pudo cargar la red');
        datosRed = res;
        llenarFiltros(res.hospitales || []);
        renderRed();
    } catch (e) {
        if (seq !== redSeq) return;
        console.error('Error cargando la red:', e);
        if (grid) {
            grid.innerHTML = '<div class="red-vacio">No se pudo cargar la red de hospitales. Verifica la conexión con el servidor.</div>';
        }
    }
}

function llenarFiltros(hospitales) {
    const zonas = [...new Set(hospitales.map(zonaDe).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    const provincias = [...new Set(hospitales.map(h => h.provincia).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
    const tipos = [...new Set(hospitales.map(h => h.tipo).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));

    llenarSelect('fZona', zonas, 'Todas');
    llenarSelect('fProvincia', provincias, 'Todas');
    llenarSelect('fTipo', tipos, 'Todos');
}

function llenarSelect(id, valores, etiquetaTodos) {
    const sel = document.getElementById(id);
    if (!sel) return;
    const actual = sel.value;
    sel.innerHTML = `<option value="">${etiquetaTodos}</option>` +
        valores.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    if (valores.includes(actual)) sel.value = actual;
}

function renderRed() {
    const grid = document.getElementById('redGrid');
    if (!grid || !datosRed) return;

    const zona = valor('fZona');
    const provincia = valor('fProvincia');
    const tipo = valor('fTipo');

    const listaFiltrada = (datosRed.hospitales || []).filter(h => {
        if (zona && zonaDe(h) !== zona) return false;
        if (provincia && h.provincia !== provincia) return false;
        if (tipo && h.tipo !== tipo) return false;
        return true;
    });

    listaFiltrada.sort((a, b) => {
        const pa = Number(a.pacientes) || 0;
        const pb = Number(b.pacientes) || 0;
        if (pb !== pa) return pb - pa;
        return String(a.nombre).localeCompare(String(b.nombre), 'es');
    });

    const contador = document.getElementById('redContador');
    if (contador) {
        const total = (datosRed.hospitales || []).length;
        contador.textContent = `${listaFiltrada.length} de ${total} hospital${total === 1 ? '' : 'es'}`;
    }

    if (listaFiltrada.length === 0) {
        grid.innerHTML = '<div class="red-vacio">No hay hospitales que coincidan con los filtros seleccionados.</div>';
        return;
    }

    grid.innerHTML = listaFiltrada.map(h => tarjetaHospital(h)).join('');
}

function manejarClickRed(e) {
    const descarga = e.target.closest('.btn-descarga-card');
    if (descarga) {
        descargarReporteCard(Number(descarga.dataset.hospital), descarga.dataset.formato, descarga);
        return;
    }

    const verMas = e.target.closest('.btn-ver-mas');
    if (verMas) {
        abrirHospital(Number(verMas.dataset.hospital), verMas);
    }
}

// Acento pastel de cada tarjeta en modo claro. Usa la misma paleta suave del
// menú principal y reparte los cinco tonos entre los hospitales.
const TONOS_HOSPITAL = ['cielo', 'menta', 'rosa', 'lavanda', 'crema'];

function tonoHospital(h) {
    const id = Math.abs(Number(h.id) || 0);
    return TONOS_HOSPITAL[id % TONOS_HOSPITAL.length];
}

function formatearSegundosSS(ss) {
    if (ss === null || ss === undefined || isNaN(ss)) return 'Sin datos';
    const total = Math.round(ss);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function tarjetaHospital(h) {
    return `
        <article class="tarjeta-hospital tarjeta-tono-${tonoHospital(h)}" data-hospital="${h.id}">
            <div class="tarjeta-cabecera">
                <div class="tarjeta-cabecera-texto">
                    <h3 class="tarjeta-nombre">${esc(h.nombre)}</h3>
                    <div class="tarjeta-ubicacion">${esc(ubicacionDe(h))}</div>
                </div>
                <div class="tarjeta-descargas">
                    <button type="button" class="btn-descarga-card" data-hospital="${h.id}" data-formato="excel"
                            title="Descargar reporte en Excel" aria-label="Descargar reporte en Excel">
                        <img src="/frontend/assets/img/icono-excel.png" alt="Excel">
                    </button>
                    <button type="button" class="btn-descarga-card" data-hospital="${h.id}" data-formato="pdf"
                            title="Descargar reporte en PDF" aria-label="Descargar reporte en PDF">
                        <img src="/frontend/assets/img/icono-pdf.png" alt="PDF">
                    </button>
                </div>
            </div>
            <div class="tarjeta-cuerpo">
                <div class="tarjeta-icono" aria-hidden="true">
                    <svg viewBox="0 0 64 64" role="img">
                        <rect x="10" y="20" width="44" height="38" rx="3" fill="#24476b"></rect>
                        <rect x="18" y="12" width="28" height="10" rx="2" fill="#2f5a86"></rect>
                        <rect x="26" y="6" width="12" height="8" rx="1" fill="#3b82f6"></rect>
                        <path d="M30 26h4v6h6v4h-6v6h-4v-6h-6v-4h6z" fill="#e2e8f0"></path>
                        <rect x="16" y="44" width="6" height="6" fill="#93c5fd"></rect>
                        <rect x="42" y="44" width="6" height="6" fill="#93c5fd"></rect>
                        <rect x="29" y="44" width="6" height="10" fill="#93c5fd"></rect>
                    </svg>
                </div>
                <div class="tarjeta-metricas">
                    <div class="fila-metrica"><span>Especialidades:</span><b>${num(h.especialidades)}</b></div>
                    <div class="fila-metrica"><span>Médicos:</span><b>${num(h.medicos)}</b></div>
                    <div class="fila-metrica"><span>Atenciones:</span><b>${num(h.pacientes)}</b></div>
                    <div class="fila-metrica"><span>Atenciones grupo prioritario:</span><b>${h.atenciones_grupo_prioritario || 'Sin datos'}</b></div>
                    <div class="fila-metrica"><span>Espera a signos vitales (mediana):</span><b>${formatearSegundosSS(h.espera_signos_mediana_seconds)}</b></div>
                </div>
            </div>
            <button class="btn-ver-mas" data-hospital="${h.id}">
                VER MÁS INFO Y ESTADÍSTICA DETALLADA &gt;
            </button>
        </article>
    `;
}

function sincronizarFiltrosDetalle(hospital) {
    const f = filtrosDeHospital(hospital.id);
    const desde = document.getElementById('detalleFechaDesde');
    const hasta = document.getElementById('detalleFechaHasta');
    if (desde) desde.value = f.desde;
    if (hasta) hasta.value = f.hasta;
    document.querySelectorAll('#detalleChipsPeriodo button').forEach(b => {
        b.classList.toggle('activo', b.dataset.periodo === f.periodo);
    });
}

function aplicarPeriodoDetalle(periodo, boton) {
    if (!hospitalActual) return;
    const rango = rangoPeriodo(periodo);
    if (!rango) return;

    const f = filtrosDeHospital(hospitalActual.id);
    f.periodo = periodo;
    f.desde = isoLocal(rango.desde);
    f.hasta = isoLocal(rango.hasta);
    setPeriodoActivo(periodo);

    const desde = document.getElementById('detalleFechaDesde');
    const hasta = document.getElementById('detalleFechaHasta');
    if (desde) desde.value = f.desde;
    if (hasta) hasta.value = f.hasta;

    document.querySelectorAll('#detalleChipsPeriodo button').forEach(b => {
        b.classList.toggle('activo', b === boton);
    });

    cargarDetalle(hospitalActual);
}

function alCambiarFechaDetalle() {
    if (!hospitalActual) return;
    const f = filtrosDeHospital(hospitalActual.id);
    f.periodo = 'todos';
    f.desde = document.getElementById('detalleFechaDesde').value;
    f.hasta = document.getElementById('detalleFechaHasta').value;
    setPeriodoActivo('todos');
    document.querySelectorAll('#detalleChipsPeriodo button').forEach(b => b.classList.remove('activo'));
    cargarDetalle(hospitalActual);
}

async function descargarReporteCard(id, formato, boton) {
    const hospital = (datosRed && datosRed.hospitales || []).find(h => Number(h.id) === Number(id));
    if (!hospital) return;

    const f = filtrosDeHospital(id);
    setPeriodoActivo(f.periodo);

    const htmlOriginal = boton.innerHTML;
    boton.disabled = true;
    boton.innerHTML = '<span class="punto-carga" aria-hidden="true"></span>';
    try {
        if (formato === 'pdf' && typeof exportarPDF === 'function') {
            await exportarPDF(f.desde, f.hasta, hospital.id, hospital.nombre);
        } else if (typeof exportarExcel === 'function') {
            await exportarExcel(f.desde, f.hasta, hospital.id, hospital.nombre);
        }
    } finally {
        boton.disabled = false;
        boton.innerHTML = htmlOriginal;
    }
}

// ------------------------------------------------------------
// Modal de detalle
// ------------------------------------------------------------
function abrirHospital(id, boton) {
    const hospital = (datosRed && datosRed.hospitales || []).find(h => Number(h.id) === Number(id));
    if (!hospital) return;

    hospitalActual = hospital;
    ultimoBotonDetalle = boton || null;
    window.hospitalDashboardActual = hospital.id;
    window.nombreHospitalDashboard = hospital.nombre;
    setPeriodoActivo(filtrosDeHospital(hospital.id).periodo);
    sincronizarFiltrosDetalle(hospital);

    const modal = document.getElementById('modalDetalle');
    modal.hidden = false;
    document.body.classList.add('sin-scroll');
    modal.querySelector('.modal-panel').scrollTop = 0;

    document.getElementById('tituloDetalle').textContent = `VISTA DETALLADA: ${hospital.nombre}`;
    document.getElementById('detalleUbicacion').textContent =
        `${ubicacionDe(hospital)} · ${hospital.tipo || 'MSP'}${hospital.nivel ? ' · Nivel ' + hospital.nivel : ''}`;

    document.getElementById('detEstancia').textContent = '—';
    document.getElementById('detFinalizados').textContent = '—';
    document.getElementById('detFinalizadosTotal').textContent = '— PACIENTES';
    document.getElementById('detAusentismo').textContent = '—';
    document.getElementById('detAusentismoTotal').textContent = '— PACIENTES';
    const resumenEdad = document.getElementById('edadResumen');
    if (resumenEdad) resumenEdad.textContent = '';

    document.getElementById('btnCerrarDetalle').focus();
    cargarDetalle(hospital);
}

async function cargarDetalle(hospital) {
    const seq = ++detalleSeq;
    const f = filtrosDeHospital(hospital.id);
    const desde = f.desde;
    const hasta = f.hasta;

    const params = new URLSearchParams();
    params.set('hospital', hospital.id);
    // El detalle suma todas las matrices distintas del hospital, igual que la tarjeta.
    params.set('matriz', 'acumulada');
    if (desde) params.set('fechaInicio', desde);
    if (hasta) params.set('fechaFin', hasta);

    const btn = document.getElementById('btnRefresh');
    // Guarda el texto original una sola vez: si dos peticiones se solapan, no se
    // restaura el texto "Cargando" de la petición anterior.
    if (!btn.dataset.htmlOriginal) btn.dataset.htmlOriginal = btn.innerHTML;
    const htmlOriginal = btn.dataset.htmlOriginal;
    btn.disabled = true;
    btn.innerHTML = '<span class="icono-btn">…</span> Cargando';
    try {
        const [datos, resumen, prioridades, tendenciaHora, edad] = await Promise.all([
            fetch(`${API_URL}/hospitales/${hospital.id}/datos`, { cache: 'no-store' }).then(r => r.json()),
            fetch(`${API_URL}/kpis/resumen?${params.toString()}`, { cache: 'no-store' }).then(r => r.json()),
            fetch(`${API_URL}/kpis/prioridad?${params.toString()}`, { cache: 'no-store' }).then(r => r.json()),
            fetch(`${API_URL}/kpis/tendencia-hora?${params.toString()}`, { cache: 'no-store' }).then(r => r.json()),
            fetch(`${API_URL}/kpis/edad?${params.toString()}`, { cache: 'no-store' }).then(r => r.json())
        ]);

        if (seq !== detalleSeq) return; // ya hay una respuesta más nueva
        if (!datos || !datos.success) throw new Error(datos && datos.error ? datos.error : 'Sin datos del hospital');
        if (!hospitalActual || Number(hospitalActual.id) !== Number(hospital.id)) return;

        pintarDetalle(datos, resumen || {}, prioridades, tendenciaHora, edad);
    } catch (e) {
        if (seq !== detalleSeq) return;
        console.error('Error cargando el detalle del hospital:', e);
        const resumenEdad = document.getElementById('edadResumen');
        if (resumenEdad) resumenEdad.textContent = 'No se pudieron cargar los datos de edad.';
    } finally {
        if (seq === detalleSeq) {
            btn.disabled = false;
            btn.innerHTML = htmlOriginal;
        }
    }
}

function pintarDetalle(datos, resumen, prioridades, tendenciaHora, edad) {
    const sumaEtapas = ['avg_espera_signos', 'avg_duracion_signos', 'avg_espera_triage', 'avg_duracion_triage']
        .reduce((acc, k) => acc + (Number(resumen[k]) || 0), 0);
    const estancia = sumaEtapas > 0 ? Math.round(sumaEtapas) : Math.round(Number(resumen.avg_total_triage) || 0);
    document.getElementById('detEstancia').textContent = estancia > 0 ? String(estancia) : '—';

    const pctFinalizados = Number(resumen.pct_finalizados);
    const totalFinalizados = Number(resumen.total_atendidos);
    document.getElementById('detFinalizados').textContent =
        resumen.pct_finalizados != null && !isNaN(pctFinalizados) ? `${pctFinalizados.toFixed(1)}%` : '—';
    document.getElementById('detFinalizadosTotal').textContent =
        Number.isFinite(totalFinalizados) ? `${totalFinalizados} PACIENTE${totalFinalizados === 1 ? '' : 'S'}` : '— PACIENTES';

    const pctAusentismo = Number(resumen.pct_ausentismo);
    const totalAusentes = Number(resumen.total_ausentes);
    document.getElementById('detAusentismo').textContent =
        resumen.pct_ausentismo != null && !isNaN(pctAusentismo) ? `${pctAusentismo.toFixed(1)}%` : '—';
    document.getElementById('detAusentismoTotal').textContent =
        Number.isFinite(totalAusentes) ? `${totalAusentes} PACIENTE${totalAusentes === 1 ? '' : 'S'}` : '— PACIENTES';

    ultimaDemandaHora = lista(tendenciaHora);
    ultimasPrioridades = lista(prioridades);
    ultimaEdad = normalizarEdadDashboard(edad);
    renderChartDemandaHora(ultimaDemandaHora);
    renderChartPrioridades(ultimasPrioridades);
    renderChartEdad(ultimaEdad);
}

// ------------------------------------------------------------
// Gráficos del detalle
// ------------------------------------------------------------
function paletaGraficos() {
    const claro = document.documentElement.getAttribute('data-theme') === 'light';
    if (claro) {
        return {
            tooltipFondo: '#ffffff',
            tooltipBorde: '#e2e8f0',
            tooltipTitulo: '#0f172a',
            tooltipTexto: '#334155',
            tick: '#334155',
            tickFuerte: '#0f172a',
            grid: 'rgba(51, 65, 85, 0.12)',
            ejeBorde: '#cbd5e1',
            puntoFondo: '#2563eb',
            puntoBorde: '#ffffff'
        };
    }
    return {
        tooltipFondo: '#0b1320',
        tooltipBorde: '#243854',
        tooltipTitulo: '#e5e7eb',
        tooltipTexto: '#cbd5e1',
        tick: '#94a3b8',
        tickFuerte: '#e5e7eb',
        grid: 'rgba(148, 163, 184, 0.10)',
        ejeBorde: '#243854',
        puntoFondo: '#60a5fa',
        puntoBorde: '#0b1320'
    };
}

// Al cambiar de tema se repintan los gráficos abiertos con la paleta correcta.
document.addEventListener('tema:cambiado', () => {
    const modal = document.getElementById('modalDetalle');
    if (!modal || modal.hidden) return;
    if (ultimaDemandaHora) renderChartDemandaHora(ultimaDemandaHora);
    if (ultimasPrioridades) renderChartPrioridades(ultimasPrioridades);
    if (ultimaEdad) renderChartEdad(ultimaEdad);
});

function renderChartDemandaHora(datos) {
    const canvas = document.getElementById('chartDemandaHora');
    if (!canvas || typeof Chart === 'undefined') return;
    const paleta = paletaGraficos();

    const horas = Array(24).fill(0);
    datos.forEach(d => {
        const h = Number(d.hora);
        if (h >= 0 && h < 24) horas[h] = Number(d.cantidad) || 0;
    });

    const labels = horas.map((_, i) => `${String(i).padStart(2, '0')}:00`);
    const ctx = canvas.getContext('2d');
    const gradiente = ctx.createLinearGradient(0, 0, 0, 340);
    gradiente.addColorStop(0, 'rgba(59, 130, 246, 0.35)');
    gradiente.addColorStop(1, 'rgba(59, 130, 246, 0)');

    if (chartDemandaHora) chartDemandaHora.destroy();
    chartDemandaHora = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: 'Pacientes admitidos',
                data: horas,
                borderColor: '#3b82f6',
                backgroundColor: gradiente,
                borderWidth: 2.5,
                fill: true,
                tension: 0.38,
                pointRadius: 2,
                pointHoverRadius: 4,
                pointBackgroundColor: paleta.puntoFondo,
                pointBorderColor: paleta.puntoBorde
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: paleta.tooltipFondo,
                    borderColor: paleta.tooltipBorde,
                    borderWidth: 1,
                    titleColor: paleta.tooltipTitulo,
                    bodyColor: paleta.tooltipTexto
                }
            },
            scales: {
                x: {
                    grid: { display: false },
                    border: { color: paleta.ejeBorde },
                    ticks: {
                        color: paleta.tick,
                        maxTicksLimit: 12,
                        font: { family: 'Outfit', size: 10 }
                    }
                },
                y: {
                    beginAtZero: true,
                    grid: { color: paleta.grid },
                    border: { display: false },
                    ticks: {
                        color: paleta.tick,
                        precision: 0,
                        font: { family: 'Outfit', size: 10 }
                    }
                }
            }
        }
    });
}

function renderChartPrioridades(datos) {
    const canvas = document.getElementById('chartPrioridades');
    if (!canvas || typeof Chart === 'undefined') return;
    const paleta = paletaGraficos();

    const mapa = {};
    datos.forEach(p => {
        const clave = String(p.prioridad || '').toUpperCase();
        mapa[clave] = (mapa[clave] || 0) + (Number(p.cantidad) || 0);
    });
    const suma = (...claves) => claves.reduce((acc, k) => acc + (mapa[k] || 0), 0);

    const p1 = suma('ROJO', 'P1', 'P1-RESUCITACION', 'P1-RESUCITACIÓN', '1');
    const p2 = suma('NARANJA', 'P2', 'P2-EMERGENCIA', '2');
    const p3 = suma('AMARILLO', 'AMARRILLO', 'P3', 'P3-URGENCIA', '3');
    const p4 = suma('VERDE', 'P4', 'P4-MENOS_URGENTE', '4');
    const p5 = suma('AZUL', 'P5', 'P5-NO_URGENTE', '5');
    const conocidas = new Set(['ROJO', 'P1', 'P1-RESUCITACION', 'P1-RESUCITACIÓN', '1', 'NARANJA', 'P2', 'P2-EMERGENCIA', '2', 'AMARILLO', 'AMARRILLO', 'P3', 'P3-URGENCIA', '3', 'VERDE', 'P4', 'P4-MENOS_URGENTE', '4', 'AZUL', 'P5', 'P5-NO_URGENTE', '5', 'SIN CLASIFICAR']);
    const sinClasificar = suma('SIN CLASIFICAR') + Object.entries(mapa).reduce((acc, [k, v]) => conocidas.has(k) ? acc : acc + v, 0);

    if (chartPrioridades) chartPrioridades.destroy();
    chartPrioridades = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: {
            labels: ['P1', 'P2', 'P3', 'P4', 'P5', 'Sin clasificar'],
            datasets: [{
                label: 'Cantidad de Pacientes',
                data: [p1, p2, p3, p4, p5, sinClasificar],
                backgroundColor: ['#ef4444', '#f97316', '#f59e0b', '#10b981', '#3b82f6', '#94a3b8'],
                borderWidth: 0,
                borderRadius: 0,
                categoryPercentage: 0.55,
                barPercentage: 0.92
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: paleta.tooltipFondo,
                    borderColor: paleta.tooltipBorde,
                    borderWidth: 1,
                    titleColor: paleta.tooltipTitulo,
                    bodyColor: paleta.tooltipTexto
                }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    grid: { color: paleta.grid },
                    border: { color: paleta.ejeBorde },
                    ticks: {
                        color: paleta.tick,
                        precision: 0,
                        font: { family: 'Outfit', size: 10 }
                    }
                },
                y: {
                    grid: { display: false },
                    border: { display: false },
                    ticks: {
                        color: paleta.tickFuerte,
                        font: { family: 'Outfit', size: 12, weight: '700' }
                    }
                }
            }
        }
    });
}

// Agrupación de edad compartida con los reportes (misma que /api/kpis/edad).
const GRUPOS_EDAD_DASHBOARD = [
    { clave: 'neonato', etiqueta: 'Neonato', rango: '0 a 11 meses' },
    { clave: 'ninos', etiqueta: 'Niños', rango: '1 a 11 años' },
    { clave: 'adolescentes', etiqueta: 'Adolescentes', rango: '12 a 17 años' },
    { clave: 'adultos', etiqueta: 'Adultos', rango: '18 a 59 años' },
    { clave: 'mayores_60', etiqueta: 'Mayores de 60 años', rango: '60 años o más' },
    { clave: 'sin_datos', etiqueta: 'Sin edad registrada', rango: 'Sin dato' }
];

function normalizarEdadDashboard(edad) {
    const r = edad || {};
    const porClave = {};
    (Array.isArray(r.grupos) ? r.grupos : []).forEach(g => {
        if (g && g.clave) porClave[g.clave] = g;
    });
    const suma = GRUPOS_EDAD_DASHBOARD.reduce((acc, base) =>
        acc + (Number((porClave[base.clave] || {}).cantidad) || 0), 0);
    const total = r.total !== undefined && r.total !== null && Number.isFinite(Number(r.total))
        ? Number(r.total) : suma;
    const grupos = GRUPOS_EDAD_DASHBOARD.map(base => {
        const g = porClave[base.clave] || {};
        const cantidad = Number(g.cantidad) || 0;
        return {
            clave: base.clave,
            etiqueta: base.etiqueta,
            rango: base.rango,
            cantidad,
            porcentaje: total > 0 ? Math.round((cantidad / total) * 1000) / 10 : 0
        };
    });
    const conEdad = r.con_edad !== undefined && r.con_edad !== null && Number.isFinite(Number(r.con_edad))
        ? Number(r.con_edad)
        : grupos.filter(g => g.clave !== 'sin_datos').reduce((acc, g) => acc + g.cantidad, 0);
    return { total, conEdad, grupos };
}

function renderChartEdad(datos) {
    const canvas = document.getElementById('chartEdad');
    const resumen = document.getElementById('edadResumen');
    const d = datos || normalizarEdadDashboard(null);

    if (chartEdad) { chartEdad.destroy(); chartEdad = null; }
    if (resumen) {
        const pctConEdad = d.total > 0 ? `${((d.conEdad / d.total) * 100).toFixed(1)}%` : '—';
        resumen.textContent = `Total de pacientes: ${d.total} · Con edad registrada: ${d.conEdad} (${pctConEdad})`;
    }
    if (!canvas || typeof Chart === 'undefined') return;
    const paleta = paletaGraficos();
    const colores = ['#38bdf8', '#34d399', '#fbbf24', '#fb923c', '#a78bfa', '#94a3b8'];

    chartEdad = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: {
            labels: d.grupos.map(g => g.etiqueta),
            datasets: [{
                label: 'Cantidad de Pacientes',
                data: d.grupos.map(g => g.cantidad),
                backgroundColor: colores,
                borderWidth: 0,
                borderRadius: 0,
                categoryPercentage: 0.6,
                barPercentage: 0.9
            }]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: paleta.tooltipFondo,
                    borderColor: paleta.tooltipBorde,
                    borderWidth: 1,
                    titleColor: paleta.tooltipTitulo,
                    bodyColor: paleta.tooltipTexto,
                    callbacks: {
                        title: (items) => {
                            const g = d.grupos[items[0].dataIndex];
                            return g ? `${g.etiqueta} (${g.rango})` : '';
                        },
                        label: (item) => {
                            const g = d.grupos[item.dataIndex];
                            return `${item.parsed.x} paciente(s) · ${g ? g.porcentaje.toFixed(1) : '0.0'}%`;
                        }
                    }
                }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    grid: { color: paleta.grid },
                    border: { color: paleta.ejeBorde },
                    ticks: {
                        color: paleta.tick,
                        precision: 0,
                        font: { family: 'Outfit', size: 10 }
                    }
                },
                y: {
                    grid: { display: false },
                    border: { display: false },
                    ticks: {
                        color: paleta.tickFuerte,
                        font: { family: 'Outfit', size: 11, weight: '600' }
                    }
                }
            }
        }
    });
}

function cerrarDetalle() {
    const modal = document.getElementById('modalDetalle');
    if (!modal || modal.hidden) return;

    modal.hidden = true;
    document.body.classList.remove('sin-scroll');
    hospitalActual = null;
    window.hospitalDashboardActual = null;
    window.nombreHospitalDashboard = null;

    if (chartDemandaHora) { chartDemandaHora.destroy(); chartDemandaHora = null; }
    if (chartPrioridades) { chartPrioridades.destroy(); chartPrioridades = null; }
    if (chartEdad) { chartEdad.destroy(); chartEdad = null; }
    ultimaEdad = null;

    if (ultimoBotonDetalle && typeof ultimoBotonDetalle.focus === 'function') {
        ultimoBotonDetalle.focus();
    }
    ultimoBotonDetalle = null;
}

// ------------------------------------------------------------
// Actualización: manual, automática y socket
// ------------------------------------------------------------
function refrescar() {
    // La red se actualiza siempre; si el modal está abierto, también su detalle.
    cargarRed();
    if (!document.getElementById('modalDetalle').hidden && hospitalActual) {
        cargarDetalle(hospitalActual);
    }
}

function toggleAutoRefresh() {
    autoRefreshEnabled = !autoRefreshEnabled;
    const icono = document.getElementById('autoRefreshIcon');
    const boton = document.getElementById('btnAutoRefresh');
    if (icono) icono.classList.toggle('apagado', !autoRefreshEnabled);
    if (boton) {
        boton.classList.toggle('pausado', !autoRefreshEnabled);
        boton.title = autoRefreshEnabled
            ? 'Actualización automática activa'
            : 'Actualización automática pausada';
    }
    if (autoRefreshEnabled) startAutoRefresh();
    else stopAutoRefresh();
}

function startAutoRefresh() {
    stopAutoRefresh();
    autoRefreshInterval = setInterval(refrescar, AUTO_REFRESH_MS);
}

function stopAutoRefresh() {
    if (autoRefreshInterval) {
        clearInterval(autoRefreshInterval);
        autoRefreshInterval = null;
    }
}

function iniciarSocket() {
    try {
        socketTiempoReal = io({ transports: ['websocket', 'polling'] });
        socketTiempoReal.on('connect', () => console.log('[KPI] Socket.IO conectado - tiempo real activo'));
        socketTiempoReal.on('disconnect', () => console.log('[KPI] Socket.IO desconectado'));

        socketTiempoReal.onAny(() => {
            if (!autoRefreshEnabled) return;
            clearTimeout(socketRefreshTimer);
            socketRefreshTimer = setTimeout(refrescar, 1200);
        });

        socketTiempoReal.on('matriz:actualizada', (datos) => {
            console.log('[Matriz] Actualización recibida:', datos);
            clearTimeout(socketRefreshTimer);
            socketRefreshTimer = setTimeout(() => {
                cargarRed();
                if (!document.getElementById('modalDetalle').hidden && hospitalActual) {
                    cargarDetalle(hospitalActual);
                }
            }, 1000);
        });
    } catch (e) {
        console.log('[KPI] No se pudo activar el tiempo real por Socket.IO:', e.message);
    }
}
