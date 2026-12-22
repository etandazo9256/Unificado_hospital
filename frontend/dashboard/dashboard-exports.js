// dashboard-exports.js
// Exportación Excel y PDF - HEP Portoviejo

const API_BASE = '/api';

// Variable global para rastrear el período activo
let periodoActivo = 'todos';

async function fetchReportData(fechaInicio, fechaFin, hospitalId) {
    const params = new URLSearchParams();
    if (fechaInicio) params.set('fechaInicio', fechaInicio);
    if (fechaFin) params.set('fechaFin', fechaFin);
    // La exportación acumula todas las matrices distintas del hospital del reporte.
    params.set('matriz', 'acumulada');
    const idHospital = hospitalId != null ? hospitalId : window.hospitalDashboardActual;
    if (idHospital) {
        params.set('hospital', idHospital);
    }
    const query = `?${params.toString()}`;

    // Si un endpoint responde con error, se aborta el reporte en vez de generarlo parcial.
    const pedir = (ruta) => fetch(`${API_BASE}${ruta}${query}`).then(r => {
        if (!r.ok) throw new Error(`No se pudo obtener ${ruta} (HTTP ${r.status})`);
        return r.json();
    });

    const [resumen, prioridades, productividad, tendenciaHora, tendenciaFecha, edad, red, datosHospital] = await Promise.all([
        pedir('/kpis/resumen'),
        pedir('/kpis/prioridad'),
        pedir('/kpis/productividad'),
        pedir('/kpis/tendencia-hora'),
        pedir('/kpis/tendencia-fecha'),
        pedir('/kpis/edad'),
        // La ficha de la tarjeta (vista general) no depende del período; /datos aporta la ficha del hospital.
        fetch(`${API_BASE}/red/resumen`).then(r => {
            if (!r.ok) throw new Error(`No se pudo obtener /red/resumen (HTTP ${r.status})`);
            return r.json();
        }),
        idHospital
            ? fetch(`${API_BASE}/hospitales/${encodeURIComponent(idHospital)}/datos`).then(r => {
                if (!r.ok) throw new Error(`No se pudo obtener /hospitales/${idHospital}/datos (HTTP ${r.status})`);
                return r.json();
            })
            : Promise.resolve(null)
    ]);

    // Datos de la tarjeta del hospital en la vista general de la red.
    const hospitalesRed = (red && Array.isArray(red.hospitales)) ? red.hospitales : [];
    const tarjeta = hospitalesRed.find(h => Number(h.id) === Number(idHospital)) || null;
    const hospital = (datosHospital && datosHospital.hospital) ? datosHospital.hospital : {};

    return { resumen, prioridades, productividad, tendenciaHora, tendenciaFecha, edad, tarjeta, hospital };
}

// Las fechas "YYYY-MM-DD" se interpretan como UTC por new Date(); en Ecuador eso
// mostraba el día anterior. Aquí se construyen como fecha local.
function parseFechaLocal(dateStr) {
    if (typeof dateStr === 'string') {
        const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }
    return new Date(dateStr);
}

function formatFecha(dateStr) {
    if (!dateStr) return 'N/A';
    const d = parseFechaLocal(dateStr);
    return d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// Réplica de la agrupación del gráfico "Distribución por Prioridad de Triage"
// del dashboard (renderChartPrioridades): siempre las 6 categorías P1..P5 y Sin clasificar.
function seriePrioridadesDashboard(prioridades) {
    const mapa = {};
    listaSegura(prioridades).forEach(p => {
        const clave = String(p.prioridad || '').toUpperCase();
        mapa[clave] = (mapa[clave] || 0) + (Number(p.cantidad) || 0);
    });
    const suma = (...claves) => claves.reduce((acc, k) => acc + (mapa[k] || 0), 0);
    const conocidas = new Set([
        'ROJO', 'P1', 'P1-RESUCITACION', 'P1-RESUCITACIÓN', '1',
        'NARANJA', 'P2', 'P2-EMERGENCIA', '2',
        'AMARILLO', 'AMARRILLO', 'P3', 'P3-URGENCIA', '3',
        'VERDE', 'P4', 'P4-MENOS_URGENTE', '4',
        'AZUL', 'P5', 'P5-NO_URGENTE', '5',
        'SIN CLASIFICAR'
    ]);
    const sinClasificar = suma('SIN CLASIFICAR') +
        Object.entries(mapa).reduce((acc, [k, v]) => conocidas.has(k) ? acc : acc + v, 0);
    return [
        { etiqueta: 'P1 Resucitación', cantidad: suma('ROJO', 'P1', 'P1-RESUCITACION', 'P1-RESUCITACIÓN', '1') },
        { etiqueta: 'P2 Emergencia', cantidad: suma('NARANJA', 'P2', 'P2-EMERGENCIA', '2') },
        { etiqueta: 'P3 Urgencia', cantidad: suma('AMARILLO', 'AMARRILLO', 'P3', 'P3-URGENCIA', '3') },
        { etiqueta: 'P4 Menos Urgente', cantidad: suma('VERDE', 'P4', 'P4-MENOS_URGENTE', '4') },
        { etiqueta: 'P5 No Urgente', cantidad: suma('AZUL', 'P5', 'P5-NO_URGENTE', '5') },
        { etiqueta: 'Sin clasificar', cantidad: sinClasificar }
    ];
}

// Réplica del gráfico "Distribución de Admisiones por Hora del Día": siempre las 24 horas.
function serieHorasDashboard(tendenciaHora) {
    const horas = Array(24).fill(0);
    listaSegura(tendenciaHora).forEach(d => {
        const h = Number(d.hora);
        if (h >= 0 && h < 24) horas[h] = Number(d.cantidad) || 0;
    });
    return horas.map((cantidad, hora) => ({ hora, cantidad }));
}

// Réplica del gráfico "Distribución por Grupo de Edad" del dashboard: mismos grupos y
// mismos cálculos que /api/kpis/edad (Neonato, Niños, Adolescentes, Adultos,
// Mayores de 60 años y Sin edad registrada).
const GRUPOS_EDAD_REPORTE = [
    { clave: 'neonato', etiqueta: 'Neonato', rango: '0 a 11 meses' },
    { clave: 'ninos', etiqueta: 'Niños', rango: '1 a 11 años' },
    { clave: 'adolescentes', etiqueta: 'Adolescentes', rango: '12 a 17 años' },
    { clave: 'adultos', etiqueta: 'Adultos', rango: '18 a 59 años' },
    { clave: 'mayores_60', etiqueta: 'Mayores de 60 años', rango: '60 años o más' },
    { clave: 'sin_datos', etiqueta: 'Sin edad registrada', rango: 'Sin dato' }
];

function serieEdadDashboard(edad) {
    const r = edad || {};
    const porClave = {};
    (Array.isArray(r.grupos) ? r.grupos : []).forEach(g => {
        if (g && g.clave) porClave[g.clave] = g;
    });
    const suma = GRUPOS_EDAD_REPORTE.reduce((acc, base) =>
        acc + (Number((porClave[base.clave] || {}).cantidad) || 0), 0);
    const total = r.total !== undefined && r.total !== null && Number.isFinite(Number(r.total))
        ? Number(r.total) : suma;
    const grupos = GRUPOS_EDAD_REPORTE.map(base => {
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

// Filas de la tabla de grupos de edad, idénticas en Excel y PDF (y alineadas con el dashboard).
function filasEdadReporte(edad) {
    const d = serieEdadDashboard(edad);
    const filas = d.grupos.map(g => [g.etiqueta, g.rango, g.cantidad, formatearPct(g.porcentaje)]);
    filas.push(['Total de pacientes', '—', d.total, d.total > 0 ? '100.0%' : '—']);
    filas.push(['Con edad registrada', '—', d.conEdad,
        d.total > 0 ? `${((d.conEdad / d.total) * 100).toFixed(1)}%` : '—']);
    return filas;
}

function listaSegura(x) {
    if (Array.isArray(x)) return x;
    if (x && Array.isArray(x.value)) return x.value;
    return [];
}

// Mismo cálculo que la tarjeta "PROMEDIO ESTANCIA" de la vista detallada.
function calcularEstanciaMin(resumen) {
    const r = resumen || {};
    const sumaEtapas = ['avg_espera_signos', 'avg_duracion_signos', 'avg_espera_triage', 'avg_duracion_triage']
        .reduce((acc, k) => acc + (Number(r[k]) || 0), 0);
    return sumaEtapas > 0 ? Math.round(sumaEtapas) : Math.round(Number(r.avg_total_triage) || 0);
}

function formatearPct(v) {
    const n = Number(v);
    return v !== null && v !== undefined && v !== '' && !isNaN(n) ? `${n.toFixed(1)}%` : '—';
}

function formatearSegundosSS(ss) {
    if (ss === null || ss === undefined || isNaN(ss)) return 'Sin datos';
    const total = Math.round(ss);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function valorTarjeta(tarjeta, campo) {
    if (!tarjeta || tarjeta[campo] === null || tarjeta[campo] === undefined || tarjeta[campo] === '') return 'Sin datos';
    return tarjeta[campo];
}

function textoMetaHospital(data) {
    const h = (data && data.hospital) || {};
    const t = (data && data.tarjeta) || {};
    const ciudad = h.ciudad || t.ciudad || '';
    const provincia = h.provincia || t.provincia || '';
    const tipo = h.tipo || t.tipo || 'MSP';
    const nivel = h.nivel || t.nivel || '';
    const ubicacion = ciudad && provincia ? `${ciudad}, ${provincia}` : (ciudad || provincia || 'Sin ubicación');
    return `${ubicacion} · ${tipo}${nivel ? ' · Nivel ' + nivel : ''}`;
}

// Ficha de la tarjeta del hospital en la vista general de la red.
function filasFichaHospital(data) {
    const tarjeta = (data && data.tarjeta) || {};
    return [
        ['Especialidades', valorTarjeta(tarjeta, 'especialidades')],
        ['Médicos', valorTarjeta(tarjeta, 'medicos')],
        ['Atenciones', valorTarjeta(tarjeta, 'pacientes')],
        ['Atenciones grupo prioritario', valorTarjeta(tarjeta, 'atenciones_grupo_prioritario')],
        ['Espera a signos vitales (mediana)', formatearSegundosSS(tarjeta.espera_signos_mediana_seconds)]
    ];
}

function formatFechaLarga(dateStr) {
    if (!dateStr) return 'N/A';
    const d = parseFechaLocal(dateStr);
    return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
}

// Genera el título del reporte según el período
function getTituloReporte(periodo) {
    const meses = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
                   'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const hoy = new Date();

    switch (periodo) {
        case 'semana_actual': {
            const diaSemana = hoy.getDay();
            const diffLunes = diaSemana === 0 ? 6 : diaSemana - 1;
            const inicio = new Date(hoy);
            inicio.setDate(hoy.getDate() - diffLunes);
            const fin = new Date(hoy);
            return `REPORTE SEMANAL\nSemana del ${formatFechaLarga(inicio.toISOString())} al ${formatFechaLarga(fin.toISOString())}`;
        }
        case 'semana_anterior': {
            const diaSemana = hoy.getDay();
            const diffLunes = diaSemana === 0 ? 6 : diaSemana - 1;
            const inicio = new Date(hoy);
            inicio.setDate(hoy.getDate() - diffLunes - 7);
            const fin = new Date(inicio);
            fin.setDate(inicio.getDate() + 6);
            return `REPORTE SEMANAL\nSemana del ${formatFechaLarga(inicio.toISOString())} al ${formatFechaLarga(fin.toISOString())}`;
        }
        case 'mes_actual':
            return `REPORTE MENSUAL\n${meses[hoy.getMonth()]} ${hoy.getFullYear()}`;
        case 'mes_anterior': {
            const mesAnt = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
            return `REPORTE MENSUAL\n${meses[mesAnt.getMonth()]} ${mesAnt.getFullYear()}`;
        }
        case 'trimestre':
            return `REPORTE TRIMESTRAL\nÚltimos 3 meses`;
        case 'anio_actual':
            return `REPORTE ANUAL\nAño ${hoy.getFullYear()}`;
        case 'anio_anterior':
            return `REPORTE ANUAL\nAño ${hoy.getFullYear() - 1}`;
        default:
            return `REPORTE GENERAL\nTodos los registros`;
    }
}

// Nombre del archivo según el período y el hospital
function getNombreArchivo(periodo, extension, hospitalNombre) {
    const meses = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
                   'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const hoy = new Date();
    const fecha = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
    const hospital = String(hospitalNombre || 'Hospital')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'Hospital';

    switch (periodo) {
        case 'semana_actual':
        case 'semana_anterior':
            return `Reporte_Semanal_${hospital}_${fecha}.${extension}`;
        case 'mes_actual':
            return `Reporte_Mensual_${hospital}_${meses[hoy.getMonth()]}_${hoy.getFullYear()}.${extension}`;
        case 'mes_anterior': {
            const mesAnt = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
            return `Reporte_Mensual_${hospital}_${meses[mesAnt.getMonth()]}_${mesAnt.getFullYear()}.${extension}`;
        }
        case 'trimestre':
            return `Reporte_Trimestral_${hospital}_${fecha}.${extension}`;
        case 'anio_actual':
            return `Reporte_Anual_${hospital}_${hoy.getFullYear()}.${extension}`;
        case 'anio_anterior':
            return `Reporte_Anual_${hospital}_${hoy.getFullYear() - 1}.${extension}`;
        default:
            return `Reporte_KPI_${hospital}_${fecha}.${extension}`;
    }
}

function getPeriodoSubtitulo(fechaInicio, fechaFin) {
    if (fechaInicio && fechaFin) {
        return `Período: ${formatFecha(fechaInicio)} al ${formatFecha(fechaFin)}`;
    } else if (fechaInicio) {
        return `Desde: ${formatFecha(fechaInicio)}`;
    } else if (fechaFin) {
        return `Hasta: ${formatFecha(fechaFin)}`;
    }
    return 'Todos los registros';
}

// Carga el logo del hospital como Data URL (base64) para incrustarlo en reportes
async function obtenerLogoBase64() {
    try {
        const resp = await fetch('/frontend/assets/img/logo-dashboard.png');
        const blob = await resp.blob();
        return await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    } catch (e) {
        console.warn('No se pudo cargar el logo:', e);
        return null;
    }
}

// ==================== EXPORTAR EXCEL ====================
async function exportarExcel(fechaInicio, fechaFin, hospitalId, hospitalNombre) {
    try {
        mostrarLoadingExport(true);
        const data = await fetchReportData(fechaInicio, fechaFin, hospitalId);
        const nombreHospital = hospitalNombre || window.nombreHospitalDashboard || 'Hospital de Especialidades Portoviejo';
        const logoDataUrl = await obtenerLogoBase64();
        const metaHospital = textoMetaHospital(data);
        const [linea1, linea2] = getTituloReporte(periodoActivo).split('\n');
        const subtitulo = getPeriodoSubtitulo(fechaInicio, fechaFin);

        if (typeof ExcelJS === 'undefined') {
            alert('La librería de Excel no está disponible. Verifique su conexión a internet.');
            return false;
        }

        const wb = new ExcelJS.Workbook();
        wb.creator = nombreHospital;
        wb.created = new Date();

        const AZUL = 'FF0B2F5C';
        const GRIS = 'FFE8EDF5';

        // Renderiza un encabezado de sección con fondo azul
        function agregarSeccion(ws, fila, titulo) {
            ws.getCell(`A${fila}`).value = titulo;
            ws.getCell(`A${fila}`).font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
            ws.getCell(`A${fila}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: AZUL } };
            ws.mergeCells(`A${fila}:B${fila}`);
            ws.getRow(fila).height = 18;
            return fila + 1;
        }

        // Renderiza una tabla simple (headers + filas)
        function renderTabla(ws, fila, headers, rows) {
            headers.forEach((h, i) => {
                const cell = ws.getCell(fila, i + 1);
                cell.value = h;
                cell.font = { bold: true, size: 9, color: { argb: 'FF333333' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRIS } };
                cell.alignment = { vertical: 'middle' };
            });
            ws.getRow(fila).height = 16;
            fila++;
            rows.forEach(r => {
                r.forEach((v, i) => {
                    const cell = ws.getCell(fila, i + 1);
                    cell.value = v === undefined || v === null ? '' : v;
                    cell.font = { size: 9 };
                    cell.border = { bottom: { style: 'thin', color: { argb: 'FFDDE3EC' } } };
                });
                fila++;
            });
            return fila + 1;
        }

        // ===== Hoja 1: Resumen KPIs =====
        const wsResumen = wb.addWorksheet('Resumen KPIs', { views: [{ showGridLines: false }] });
        wsResumen.columns = [{ width: 42 }, { width: 22 }, { width: 16 }];

        let fila = 1;
        if (logoDataUrl) {
            try {
                const imgId = wb.addImage({ base64: logoDataUrl.split(',')[1], extension: 'png' });
                wsResumen.addImage(imgId, { tl: { col: 0, row: 0 }, ext: { width: 275, height: 117 } });
            } catch (e) {
                console.warn('No se pudo insertar el logo en Excel:', e);
            }
        }

        fila = 7;
        wsResumen.getCell(`A${fila}`).value = nombreHospital.toUpperCase();
        wsResumen.getCell(`A${fila}`).font = { bold: true, size: 14, color: { argb: AZUL }, name: 'Arial' };
        wsResumen.getRow(fila).height = 22;
        fila++;
        wsResumen.getCell(`A${fila}`).value = metaHospital;
        wsResumen.getCell(`A${fila}`).font = { size: 9, color: { argb: 'FF555555' } };
        fila++;
        wsResumen.getCell(`A${fila}`).value = linea1;
        wsResumen.getCell(`A${fila}`).font = { bold: true, size: 11 };
        fila++;
        wsResumen.getCell(`A${fila}`).value = linea2;
        wsResumen.getCell(`A${fila}`).font = { size: 10, italic: true, color: { argb: 'FF555555' } };
        fila += 2;
        wsResumen.getCell(`A${fila}`).value = subtitulo;
        wsResumen.getCell(`A${fila}`).font = { size: 10 };
        fila++;
        wsResumen.getCell(`A${fila}`).value = `Fecha de exportación: ${new Date().toLocaleString('es-ES')}`;
        wsResumen.getCell(`A${fila}`).font = { size: 9, italic: true, color: { argb: 'FF777777' } };
        fila += 2;

        const r = data.resumen || {};
        const estancia = calcularEstanciaMin(r);

        fila = agregarSeccion(wsResumen, fila, 'FICHA DEL HOSPITAL (VISTA GENERAL DE LA RED)');
        fila = renderTabla(wsResumen, fila,
            ['Indicador', 'Valor'],
            filasFichaHospital(data));

        fila = agregarSeccion(wsResumen, fila, 'INDICADORES DEL PERÍODO (VISTA DETALLADA)');
        fila = renderTabla(wsResumen, fila,
            ['Indicador', 'Valor'],
            [
                ['Promedio de estancia (min)', estancia > 0 ? estancia : '—'],
                ['Atención finalizada (%)', formatearPct(r.pct_finalizados)],
                ['Pacientes con atención finalizada', r.total_atendidos !== null && r.total_atendidos !== undefined ? r.total_atendidos : '—'],
                ['Tasa de ausentismo (%)', formatearPct(r.pct_ausentismo)],
                ['Pacientes ausentes', r.total_ausentes !== null && r.total_ausentes !== undefined ? r.total_ausentes : '—']
            ]);

        fila = agregarSeccion(wsResumen, fila, 'RESUMEN GENERAL');
        fila = renderTabla(wsResumen, fila,
            ['Indicador', 'Valor'],
            [
                ['Atendidos en Triage', r.total_atendidos],
                ['Pendientes de Triage', r.total_pendientes],
                ['Pacientes en Triage', r.en_triage],
                ['Pendientes de Médico', r.pendiente_medico],
                ['En Atención Médica', r.en_atencion_medica]
            ]);

        fila = agregarSeccion(wsResumen, fila, 'TIEMPOS PROMEDIO (Minutos)');
        fila = renderTabla(wsResumen, fila,
            ['Etapa', 'Minutos'],
            [
                ['Espera de Signos Vitales', r.avg_espera_signos],
                ['Toma de Signos Vitales', r.avg_duracion_signos],
                ['Espera de Triage', r.avg_espera_triage],
                ['Duración de Triage', r.avg_duracion_triage],
                ['Tiempo Total de Proceso', r.avg_total_triage]
            ]);

        // ===== Hoja 2: Grupos de Edad =====
        const wsEdad = wb.addWorksheet('Grupos de Edad', { views: [{ showGridLines: false }] });
        wsEdad.columns = [{ width: 26 }, { width: 20 }, { width: 14 }, { width: 14 }];
        fila = 1;
        fila = agregarSeccion(wsEdad, fila, 'DISTRIBUCIÓN POR GRUPO DE EDAD');
        fila = renderTabla(wsEdad, fila,
            ['Grupo de Edad', 'Rango', 'Pacientes', '%'],
            filasEdadReporte(data.edad));

        // ===== Hoja 3: Distribución por Prioridad =====
        const wsPrioridad = wb.addWorksheet('Prioridad Triage', { views: [{ showGridLines: false }] });
        wsPrioridad.columns = [{ width: 30 }, { width: 16 }];
        fila = 1;
        fila = agregarSeccion(wsPrioridad, fila, 'DISTRIBUCIÓN POR PRIORIDAD DE TRIAGE');
        fila = renderTabla(wsPrioridad, fila,
            ['Prioridad', 'Total de Pacientes'],
            seriePrioridadesDashboard(data.prioridades).map(p => [p.etiqueta, p.cantidad]));

        // ===== Hoja 4: Productividad del Personal =====
        const wsProd = wb.addWorksheet('Productividad', { views: [{ showGridLines: false }] });
        wsProd.columns = [{ width: 38 }, { width: 20 }];
        fila = 1;
        fila = agregarSeccion(wsProd, fila, 'PRODUCTIVIDAD DEL PERSONAL');
        fila = agregarSeccion(wsProd, fila, 'TOMA DE SIGNOS VITALES');
        const prodExcel = data.productividad || {};
        fila = renderTabla(wsProd, fila,
            ['Personal', 'Pacientes Atendidos'],
            listaSegura(prodExcel.signos_vitales).map(p => [p.personal, p.cantidad]));
        fila++;
        fila = agregarSeccion(wsProd, fila, 'EVALUACIÓN DE TRIAGE');
        fila = renderTabla(wsProd, fila,
            ['Personal', 'Pacientes Atendidos'],
            listaSegura(prodExcel.triage).map(p => [p.personal, p.cantidad]));

        // ===== Hoja 5: Tendencia por Hora =====
        const wsHora = wb.addWorksheet('Tendencia por Hora', { views: [{ showGridLines: false }] });
        wsHora.columns = [{ width: 14 }, { width: 26 }];
        fila = 1;
        fila = agregarSeccion(wsHora, fila, 'DISTRIBUCIÓN DE ADMISIONES POR HORA');
        fila = renderTabla(wsHora, fila,
            ['Hora', 'Cantidad de Pacientes'],
            serieHorasDashboard(data.tendenciaHora).map(h => [`${h.hora.toString().padStart(2, '0')}:00`, h.cantidad]));

        // ===== Hoja 6: Evolución Diaria =====
        const wsFecha = wb.addWorksheet('Evolución Diaria', { views: [{ showGridLines: false }] });
        wsFecha.columns = [{ width: 14 }, { width: 14 }, { width: 30 }];
        fila = 1;
        fila = agregarSeccion(wsFecha, fila, 'EVOLUCIÓN DIARIA DE ADMISIONES');
        const headers = ['Fecha', 'Pacientes', 'Tiempo Prom. Triage (min)'];
        headers.forEach((h, i) => {
            const cell = wsFecha.getCell(fila, i + 1);
            cell.value = h;
            cell.font = { bold: true, size: 9, color: { argb: 'FF333333' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRIS } };
        });
        wsFecha.getRow(fila).height = 16;
        fila++;
        listaSegura(data.tendenciaFecha).forEach(f => {
            wsFecha.getCell(fila, 1).value = formatFecha(f.fecha);
            wsFecha.getCell(fila, 2).value = f.cantidad === undefined || f.cantidad === null ? '' : f.cantidad;
            wsFecha.getCell(fila, 3).value = f.avg_total_triage === undefined || f.avg_total_triage === null ? '' : f.avg_total_triage;
            [1, 2, 3].forEach(c => {
                wsFecha.getCell(fila, c).font = { size: 9 };
                wsFecha.getCell(fila, c).border = { bottom: { style: 'thin', color: { argb: 'FFDDE3EC' } } };
            });
            fila++;
        });

        // Descargar archivo
        const buffer = await wb.xlsx.writeBuffer();
        const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = getNombreArchivo(periodoActivo, 'xlsx', nombreHospital);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        return true;
    } catch (error) {
        console.error('Error al exportar Excel:', error);
        alert('Error al generar el archivo Excel. Verifique la conexión al servidor.');
        return false;
    } finally {
        mostrarLoadingExport(false);
    }
}

// ==================== EXPORTAR PDF ====================
async function exportarPDF(fechaInicio, fechaFin, hospitalId, hospitalNombre) {
    try {
        mostrarLoadingExport(true);

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF('p', 'mm', 'letter');
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const margin = 15;
        let yPos = margin;

        const nombreHospital = hospitalNombre || window.nombreHospitalDashboard || 'Hospital de Especialidades Portoviejo';
        const logoDataUrl = await obtenerLogoBase64();
        const [linea1, linea2] = getTituloReporte(periodoActivo).split('\n');
        const subtitulo = getPeriodoSubtitulo(fechaInicio, fechaFin);

        // Mismos datos que usa el dashboard (vista general, vista detallada y exportación).
        const data = await fetchReportData(fechaInicio, fechaFin, hospitalId);
        const metaHospital = textoMetaHospital(data);

        // Función auxiliar para encabezado (se repite en cada página)
        function drawHeader() {
            doc.setFillColor(11, 47, 92);
            doc.rect(0, 0, pageWidth, 42, 'F');

            const textX = 60;
            if (logoDataUrl) {
                try {
                    doc.addImage(logoDataUrl, 'PNG', margin - 3, 8, 40, 17);
                } catch (e) {
                    console.warn('No se pudo insertar el logo en el PDF:', e);
                }
            }

            const anchoTexto = pageWidth - textX - margin;
            doc.setTextColor(255, 255, 255);
            doc.setFont('helvetica', 'bold');
            let tamNombre = 14.5;
            doc.setFontSize(tamNombre);
            while (tamNombre > 10 && doc.getTextWidth(nombreHospital.toUpperCase()) > anchoTexto) {
                tamNombre -= 0.5;
                doc.setFontSize(tamNombre);
            }
            doc.text(nombreHospital.toUpperCase(), textX, 12);

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8);
            doc.setTextColor(210, 222, 238);
            doc.text(doc.splitTextToSize(metaHospital, anchoTexto)[0] || '', textX, 17.5);

            doc.setTextColor(255, 255, 255);
            doc.setFontSize(12.5);
            doc.setFont('helvetica', 'bold');
            doc.text(linea1, textX, 25);

            doc.setFontSize(9.5);
            doc.setFont('helvetica', 'normal');
            doc.text(linea2, textX, 31);

            doc.setFontSize(8);
            doc.text(subtitulo, textX, 37.5);

            yPos = 48;
        }

        // Función para dibujar sección
        function drawSection(title, y) {
            doc.setFillColor(11, 47, 92);
            doc.rect(margin, y, pageWidth - margin * 2, 8, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(10);
            doc.setFont('helvetica', 'bold');
            doc.text(title, margin + 4, y + 5.5);
            return y + 12;
        }

        // Salta de página (repitiendo el encabezado) si no cabe el siguiente bloque.
        function asegurarEspacio(alto) {
            if (yPos + alto > pageHeight - 16) {
                doc.addPage();
                drawHeader();
            }
        }

        // Función para dibujar una tabla; parte filas largas en varias páginas,
        // repite el encabezado de la tabla y el encabezado institucional.
        function drawTable(headers, rows, startY, opciones = {}) {
            const availWidth = pageWidth - margin * 2;
            const colWidths = (opciones.colWidths && opciones.colWidths.length === headers.length)
                ? opciones.colWidths
                : headers.map(() => availWidth / headers.length);
            const anchoTotal = colWidths.reduce((a, b) => a + b, 0);
            const fontSize = opciones.fontSize || 8;
            const rowHeight = opciones.rowHeight || 6;
            const altoLinea = fontSize * 0.36 + 1.1;
            let y = startY;

            function dibujarCabecera() {
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(fontSize);
                const celdas = headers.map((h, i) => doc.splitTextToSize(String(h), colWidths[i] - 3));
                const lineas = Math.max(1, ...celdas.map(c => c.length));
                const alto = Math.max(7, lineas * altoLinea + 2.8);
                doc.setFillColor(240, 240, 240);
                doc.rect(margin, y, anchoTotal, alto, 'F');
                doc.setTextColor(50, 50, 50);
                let x = margin + 2;
                celdas.forEach((arr, i) => {
                    doc.text(arr, x, y + 4.5);
                    x += colWidths[i];
                });
                y += alto;
                doc.setFont('helvetica', 'normal');
                doc.setFontSize(fontSize);
            }

            function nuevaPagina() {
                doc.addPage();
                drawHeader();
                y = yPos;
            }

            if (y > pageHeight - 35) nuevaPagina();
            dibujarCabecera();

            rows.forEach(row => {
                const celdas = headers.map((_, i) => {
                    const valor = row[i] === null || row[i] === undefined ? '' : row[i];
                    return doc.splitTextToSize(String(valor), colWidths[i] - 3);
                });
                const lineas = Math.max(1, ...celdas.map(c => c.length));
                const alto = Math.max(rowHeight, lineas * altoLinea + 2.2);
                if (y + alto > pageHeight - 16) {
                    nuevaPagina();
                    dibujarCabecera();
                }
                doc.setTextColor(60, 60, 60);
                let x = margin + 2;
                celdas.forEach((arr, i) => {
                    doc.text(arr, x, y + 4);
                    x += colWidths[i];
                });
                y += alto;
            });

            return y + 4;
        }

        // ---- CONTENIDO DEL REPORTE ----
        drawHeader();
        const r = data.resumen || {};
        const estancia = calcularEstanciaMin(r);

        function texto(v) {
            return v === null || v === undefined || v === '' ? '—' : String(v);
        }

        function minutos(v) {
            return v === null || v === undefined || v === '' ? '—' : `${v} min`;
        }

        function seccion(titulo) {
            asegurarEspacio(34);
            yPos = drawSection(titulo, yPos);
        }

        // Ficha del hospital (tarjeta de la vista general de la red)
        seccion('FICHA DEL HOSPITAL (VISTA GENERAL DE LA RED)');
        yPos = drawTable(['Indicador', 'Valor'],
            filasFichaHospital(data).map(f => [f[0], texto(f[1])]),
            yPos, { colWidths: [115, 65] });

        // Indicadores del período (tarjetas de la vista detallada)
        seccion('INDICADORES DEL PERÍODO (VISTA DETALLADA)');
        yPos = drawTable(['Indicador', 'Valor'], [
            ['Promedio de estancia (min)', estancia > 0 ? String(estancia) : '—'],
            ['Atención finalizada (%)', formatearPct(r.pct_finalizados)],
            ['Pacientes con atención finalizada', texto(r.total_atendidos)],
            ['Tasa de ausentismo (%)', formatearPct(r.pct_ausentismo)],
            ['Pacientes ausentes', texto(r.total_ausentes)]
        ], yPos, { colWidths: [115, 65] });

        // Resumen general de indicadores
        seccion('RESUMEN GENERAL DE INDICADORES');
        yPos = drawTable(['Indicador', 'Valor'], [
            ['Atendidos en Triage', texto(r.total_atendidos)],
            ['Pendientes de Triage', texto(r.total_pendientes)],
            ['Pacientes en Triage', texto(r.en_triage)],
            ['Pendientes de Médico', texto(r.pendiente_medico)],
            ['En Atención Médica', texto(r.en_atencion_medica)]
        ], yPos, { colWidths: [115, 65] });

        // Tiempos promedio por etapa
        seccion('TIEMPOS PROMEDIO POR ETAPA (Minutos)');
        yPos = drawTable(['Etapa', 'Tiempo Promedio'], [
            ['Espera de Signos Vitales', minutos(r.avg_espera_signos)],
            ['Toma de Signos Vitales', minutos(r.avg_duracion_signos)],
            ['Espera de Triage', minutos(r.avg_espera_triage)],
            ['Duración de Triage', minutos(r.avg_duracion_triage)],
            ['Tiempo Total de Proceso', minutos(r.avg_total_triage)]
        ], yPos, { colWidths: [115, 65] });

        // Prioridad de triage (mismo agrupamiento del gráfico del dashboard)
        seccion('DISTRIBUCIÓN POR PRIORIDAD DE TRIAGE');
        yPos = drawTable(['Prioridad', 'Total de Pacientes'],
            seriePrioridadesDashboard(data.prioridades).map(p => [p.etiqueta, texto(p.cantidad)]),
            yPos, { colWidths: [115, 65] });

        // Grupos de edad (mismo agrupamiento del gráfico del dashboard)
        seccion('DISTRIBUCIÓN POR GRUPO DE EDAD');
        yPos = drawTable(['Grupo de Edad', 'Rango', 'Pacientes', '%'],
            filasEdadReporte(data.edad).map(f => f.map(texto)),
            yPos, { colWidths: [58, 55, 36, 36] });

        // Productividad del personal
        const prod = data.productividad || {};
        const filasSignos = listaSegura(prod.signos_vitales)
            .map(p => [texto(p.personal), texto(p.cantidad)]);
        seccion('PRODUCTIVIDAD - TOMA DE SIGNOS VITALES');
        yPos = drawTable(['Nombre del Profesional', 'Pacientes Atendidos'],
            filasSignos.length ? filasSignos : [['Sin registros', '—']],
            yPos, { colWidths: [115, 65] });

        const filasTriage = listaSegura(prod.triage)
            .map(p => [texto(p.personal), texto(p.cantidad)]);
        seccion('PRODUCTIVIDAD - EVALUACIÓN DE TRIAGE');
        yPos = drawTable(['Nombre del Profesional', 'Pacientes Atendidos'],
            filasTriage.length ? filasTriage : [['Sin registros', '—']],
            yPos, { colWidths: [115, 65] });

        // Admisiones por hora del día: igual que el gráfico, las 24 horas
        seccion('DISTRIBUCIÓN DE ADMISIONES POR HORA DEL DÍA');
        yPos = drawTable(['Hora', 'Pacientes Admitidos'],
            serieHorasDashboard(data.tendenciaHora)
                .map(h => [`${String(h.hora).padStart(2, '0')}:00`, texto(h.cantidad)]),
            yPos, { colWidths: [70, 110] });

        // Evolución diaria de admisiones
        seccion('EVOLUCIÓN DIARIA DE ADMISIONES');
        const filasFecha = listaSegura(data.tendenciaFecha)
            .map(f => [formatFecha(f.fecha), texto(f.cantidad), texto(f.avg_total_triage)]);
        yPos = drawTable(['Fecha', 'Pacientes', 'Tiempo Prom. Triage (min)'],
            filasFecha.length ? filasFecha : [['Sin registros', '—', '—']],
            yPos, { colWidths: [55, 45, 80] });

        // ---- PIE DE PÁGINA ----
        const totalPages = doc.internal.getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            doc.setFontSize(7);
            doc.setTextColor(150, 150, 150);
            doc.text(
                `© ${new Date().getFullYear()} ${nombreHospital} - Generado: ${new Date().toLocaleString('es-ES')}`,
                pageWidth / 2,
                pageHeight - 8,
                { align: 'center' }
            );
        }

        const fileName = getNombreArchivo(periodoActivo, 'pdf', nombreHospital);
        doc.save(fileName);

        return true;
    } catch (error) {
        console.error('Error al exportar PDF:', error);
        alert('Error al generar el archivo PDF. Verifique la conexión al servidor.');
        return false;
    } finally {
        mostrarLoadingExport(false);
    }
}

function mostrarLoadingExport(cargando) {
    // No se toca el contenido: los botones son solo icono.
    // Solo se deshabilitan y se les aplica la animación de carga.
    ['btnExportExcel', 'btnExportPDF'].forEach(id => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.disabled = cargando;
        btn.classList.toggle('cargando', cargando);
        btn.setAttribute('aria-busy', cargando ? 'true' : 'false');
    });
}