const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const cors = require('cors');
const pool = require('./db');
const multer = require('multer');
const XLSX = require('xlsx');
const fs = require('fs');
const crypto = require('crypto');
const { PROVINCIAS, HOSPITALES } = require('./hospitales_catalogo');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
});

app.use(cors());
app.use(express.json());

// ---- Tabla de control de matrices subidas ----
// Se crea al iniciar el servidor si no existe. Registra: id, nombre archivo,
// fecha, validada, cantidad de filas y la firma del contenido (para no subir dos veces lo mismo).
async function crearTablaMatrices() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS esq_emergencia.matrices (
            id SERIAL PRIMARY KEY,
            nombre_archivo VARCHAR(255) NOT NULL,
            fecha_subida TIMESTAMP DEFAULT NOW(),
            validada BOOLEAN DEFAULT FALSE,
            total_filas INTEGER DEFAULT 0,
            firma VARCHAR(64)
        );
    `);
}

// ---------------------------------------------------------------------------
// Catálogo de provincias/hospitales y datos administrativos por hospital.
// Se crea y se siembra al iniciar. Es idempotente: se puede ejecutar siempre.
// ---------------------------------------------------------------------------
async function crearTablasHospitales() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS esq_emergencia.provincias (
            id SERIAL PRIMARY KEY,
            nombre VARCHAR(100) NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS esq_emergencia.hospitales (
            id SERIAL PRIMARY KEY,
            provincia_id INTEGER NOT NULL REFERENCES esq_emergencia.provincias(id),
            nombre VARCHAR(200) NOT NULL,
            ciudad VARCHAR(120),
            tipo VARCHAR(20) DEFAULT 'MSP',
            nivel VARCHAR(10),
            activo BOOLEAN DEFAULT TRUE,
            UNIQUE (provincia_id, nombre)
        );
        ALTER TABLE esq_emergencia.matrices
            ADD COLUMN IF NOT EXISTS hospital_id INTEGER REFERENCES esq_emergencia.hospitales(id);
        CREATE INDEX IF NOT EXISTS idx_matrices_hospital ON esq_emergencia.matrices (hospital_id, id DESC);
        CREATE INDEX IF NOT EXISTS idx_matrices_hospital_firma ON esq_emergencia.matrices (hospital_id, firma);

        CREATE TABLE IF NOT EXISTS esq_emergencia.hospital_indicadores (
            id SERIAL PRIMARY KEY,
            hospital_id INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
            fecha DATE NOT NULL DEFAULT CURRENT_DATE,
            camas_totales INTEGER DEFAULT 0,
            camas_ocupadas INTEGER DEFAULT 0,
            medicos INTEGER DEFAULT 0,
            especialidades INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT NOW(),
            UNIQUE (hospital_id, fecha)
        );
        ALTER TABLE esq_emergencia.hospital_indicadores
            ADD COLUMN IF NOT EXISTS satisfaccion NUMERIC(5,1),
            ADD COLUMN IF NOT EXISTS reingreso_pct NUMERIC(5,1),
            ADD COLUMN IF NOT EXISTS reingreso_min INTEGER;

        CREATE TABLE IF NOT EXISTS esq_emergencia.equipos (
            id SERIAL PRIMARY KEY,
            hospital_id INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
            nombre VARCHAR(150) NOT NULL,
            estado VARCHAR(40) DEFAULT 'Operativo',
            cantidad INTEGER DEFAULT 1,
            fecha_actualizacion DATE DEFAULT CURRENT_DATE
        );

        CREATE TABLE IF NOT EXISTS esq_emergencia.cirugias (
            id SERIAL PRIMARY KEY,
            hospital_id INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
            fecha DATE NOT NULL DEFAULT CURRENT_DATE,
            programadas INTEGER DEFAULT 0,
            emergencia INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS esq_emergencia.insumos (
            id SERIAL PRIMARY KEY,
            nombre VARCHAR(150) NOT NULL UNIQUE,
            unidad VARCHAR(40),
            categoria VARCHAR(80)
        );

        CREATE TABLE IF NOT EXISTS esq_emergencia.movimientos_insumos (
            id SERIAL PRIMARY KEY,
            hospital_id INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
            insumo_id INTEGER NOT NULL REFERENCES esq_emergencia.insumos(id),
            fecha DATE NOT NULL DEFAULT CURRENT_DATE,
            tipo VARCHAR(10) NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste')),
            cantidad NUMERIC(12,2) NOT NULL DEFAULT 0,
            signo INTEGER NOT NULL DEFAULT 1,
            referencia VARCHAR(200),
            created_at TIMESTAMP DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_mov_insumos_hospital ON esq_emergencia.movimientos_insumos (hospital_id, insumo_id);
    `);

    // Provincias
    for (const nombre of PROVINCIAS) {
        await pool.query(
            `INSERT INTO esq_emergencia.provincias (nombre) VALUES ($1)
             ON CONFLICT (nombre) DO NOTHING`, [nombre]);
    }

    // Hospitales del catálogo
    const { rows: provincias } = await pool.query(`SELECT id, nombre FROM esq_emergencia.provincias`);
    const idProvincia = new Map(provincias.map(p => [p.nombre, p.id]));
    for (const h of HOSPITALES) {
        const provinciaId = idProvincia.get(h.provincia);
        if (!provinciaId) continue;
        await pool.query(
            `INSERT INTO esq_emergencia.hospitales (provincia_id, nombre, ciudad, tipo, nivel)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (provincia_id, nombre) DO NOTHING`,
            [provinciaId, h.nombre, h.ciudad, h.tipo, h.nivel]);
    }

    // Las matrices que ya existían pertenecen al hospital de Portoviejo.
    await pool.query(`
        UPDATE esq_emergencia.matrices
        SET hospital_id = (
            SELECT id FROM esq_emergencia.hospitales
            WHERE nombre = 'Hospital de Especialidades Portoviejo'
            LIMIT 1
        )
        WHERE hospital_id IS NULL
          AND EXISTS (SELECT 1 FROM esq_emergencia.hospitales WHERE nombre = 'Hospital de Especialidades Portoviejo')
    `);

    // Datos administrativos de ejemplo (solo si el hospital aún no tiene registros).
    // Sirven para que la vista de red y el detalle tengan contenido mientras se
    // conectan las fuentes reales de camas, médicos, equipos, cirugías e insumos.
    await pool.query(`
        INSERT INTO esq_emergencia.hospital_indicadores
            (hospital_id, fecha, camas_totales, camas_ocupadas, medicos, especialidades)
        SELECT h.id, CURRENT_DATE,
               60 + (h.id % 8) * 30,
               LEAST(60 + (h.id % 8) * 30, 40 + (h.id % 7) * 20),
               20 + (h.id % 9) * 10,
               8 + (h.id % 10) * 2
        FROM esq_emergencia.hospitales h
        WHERE NOT EXISTS (SELECT 1 FROM esq_emergencia.hospital_indicadores hi WHERE hi.hospital_id = h.id)
    `);

    await pool.query(`
        INSERT INTO esq_emergencia.equipos (hospital_id, nombre, estado, cantidad, fecha_actualizacion)
        SELECT h.id, e.nombre, e.estado, e.cantidad, CURRENT_DATE
        FROM esq_emergencia.hospitales h
        CROSS JOIN (VALUES
            ('Tomógrafo', 'Operativo', 1),
            ('Rayos X', 'Operativo', 2),
            ('Ventilador mecánico', 'Mantenimiento', 3)
        ) AS e(nombre, estado, cantidad)
        WHERE NOT EXISTS (SELECT 1 FROM esq_emergencia.equipos eq WHERE eq.hospital_id = h.id)
    `);

    // Equipamiento clave adicional para el detalle del hospital principal.
    await pool.query(`
        INSERT INTO esq_emergencia.equipos (hospital_id, nombre, estado, cantidad, fecha_actualizacion)
        SELECT h.id, e.nombre, 'Operativo', 1, CURRENT_DATE
        FROM esq_emergencia.hospitales h
        CROSS JOIN (VALUES
            ('Resonancia Magnética'),
            ('Angiógrafo'),
            ('Laboratorio 24/7')
        ) AS e(nombre)
        WHERE h.nombre = 'Hospital de Especialidades Portoviejo'
          AND NOT EXISTS (
              SELECT 1 FROM esq_emergencia.equipos eq
              WHERE eq.hospital_id = h.id AND eq.nombre = e.nombre
          )
    `);

    await pool.query(`
        INSERT INTO esq_emergencia.cirugias (hospital_id, fecha, programadas, emergencia)
        SELECT h.id, CURRENT_DATE - v.d, 8 + (h.id % 5), 3 + (h.id % 4)
        FROM esq_emergencia.hospitales h
        CROSS JOIN (VALUES (0), (1), (2)) AS v(d)
        WHERE NOT EXISTS (SELECT 1 FROM esq_emergencia.cirugias c WHERE c.hospital_id = h.id)
    `);

    await pool.query(`
        INSERT INTO esq_emergencia.insumos (nombre, unidad, categoria) VALUES
            ('Paracetamol 500 mg', 'tableta', 'Medicamento'),
            ('Solución fisiológica 0.9%', 'frasco', 'Insumo'),
            ('Guantes de nitrilo', 'caja', 'Insumo')
        ON CONFLICT (nombre) DO NOTHING
    `);

    await pool.query(`
        INSERT INTO esq_emergencia.movimientos_insumos
            (hospital_id, insumo_id, fecha, tipo, cantidad, signo, referencia)
        SELECT h.id, i.id, CURRENT_DATE - v.d, v.tipo, v.cantidad, v.signo, 'Carga inicial de ejemplo'
        FROM esq_emergencia.hospitales h
        CROSS JOIN esq_emergencia.insumos i
        CROSS JOIN (VALUES
            (0, 'entrada', 100, 1),
            (1, 'salida', 30, -1),
            (2, 'entrada', 50, 1)
        ) AS v(d, tipo, cantidad, signo)
        WHERE NOT EXISTS (
            SELECT 1 FROM esq_emergencia.movimientos_insumos m
            WHERE m.hospital_id = h.id AND m.insumo_id = i.id
        )
    `);
}

// Migración para bases ya creadas: agrega matriz_id a las filas, firma a las matrices
// y permite re-subir nombres repetidos.
async function asegurarEsquemaAcumulativo() {
    await pool.query(`ALTER TABLE esq_emergencia.reporte_emergencia ADD COLUMN IF NOT EXISTS matriz_id INTEGER`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_matriz ON esq_emergencia.reporte_emergencia (matriz_id)`);
    await pool.query(`ALTER TABLE esq_emergencia.matrices DROP CONSTRAINT IF EXISTS matrices_nombre_archivo_key`);
    await pool.query(`ALTER TABLE esq_emergencia.matrices ADD COLUMN IF NOT EXISTS firma VARCHAR(64)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_matrices_firma ON esq_emergencia.matrices (firma)`);
    // Filas previas a la acumulación: se asignan a la última matriz registrada (si existe),
    // para que la Sala y el Menú sigan mostrándolas hasta que se suba una nueva.
    await pool.query(`
        UPDATE esq_emergencia.reporte_emergencia
        SET matriz_id = (
            SELECT MAX(m.id)
            FROM esq_emergencia.matrices m
            JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
            WHERE h.tipo = 'MSP'
        )
        WHERE matriz_id IS NULL
          AND EXISTS (
              SELECT 1
              FROM esq_emergencia.matrices m
              JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
              WHERE h.tipo = 'MSP'
          )
    `);
    // Firma de las matrices ya cargadas, para detectar de inmediato si se re-sube esa misma data.
    // Se recalcula desde la tabla (idempotente) para que todas usen la misma fórmula.
    const conFilas = await pool.query(`
        SELECT m.id
        FROM esq_emergencia.matrices m
        WHERE EXISTS (SELECT 1 FROM esq_emergencia.reporte_emergencia r WHERE r.matriz_id = m.id)
    `);
    for (const { id } of conFilas.rows) {
        const filas = await pool.query(
            `SELECT numero, turno, to_char(fecha_turno, 'YYYY-MM-DD HH24:MI') AS ft, paciente
             FROM esq_emergencia.reporte_emergencia WHERE matriz_id = $1`, [id]);
        const firma = firmaDeClaves(filas.rows.map(r => claveContenido({ numero: r.numero, turno: r.turno, fecha_turno: r.ft, paciente: r.paciente })));
        await pool.query(`UPDATE esq_emergencia.matrices SET firma = $1 WHERE id = $2`, [firma, id]);
    }
}

// ---- Subida de matriz (CSV / Excel) ----
const uploadDir = path.join(__dirname, '..', 'temp_uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});
const upload = multer({
    storage,
    limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (['.csv', '.xlsx', '.xls'].includes(ext)) return cb(null, true);
        cb(new Error('Solo se permiten archivos .csv, .xlsx o .xls'));
    }
});

// Servir archivos estáticos del frontend
app.use('/frontend', express.static(path.join(__dirname, '..', 'frontend')));

// ---- Vigencia de la cola en vivo ----
// Solo la Sala y estado-sala ignoran pendientes mas viejos que esta ventana (horas).
// NO borra ni modifica nada: /api/kpis/* sigue leyendo todo el historico.
const VIGENCIA_HORAS = Math.max(1, Math.floor(Number(process.env.VIGENCIA_HORAS)) || 24);
// Hora actual de Ecuador SIN zona: las fechas de la matriz se guardan asi, y comparar
// contra NOW() a secas se corre ~5 h cuando la base de datos trabaja en UTC (Supabase).
const SQL_AHORA_EC = `(NOW() AT TIME ZONE 'America/Guayaquil')`;
const SQL_VIGENTE = `(fecha_turno IS NULL OR fecha_turno >= ${SQL_AHORA_EC} - INTERVAL '${VIGENCIA_HORAS} hours')`;

// ORDEN UNICO DE LA COLA (fuente de verdad): color Manchester y, dentro de cada color,
// el que llego antes. Lo usan la Sala, llamar-siguiente, siguiente y pendientes-triage.
const SQL_ORDEN_COLA = `
    CASE COALESCE(prioridad, '')
        WHEN 'P1-RESUCITACION' THEN 1 WHEN 'ROJO' THEN 1
        WHEN 'P2-EMERGENCIA' THEN 2 WHEN 'NARANJA' THEN 2
        WHEN 'P3-URGENCIA' THEN 3 WHEN 'AMARILLO' THEN 3
        WHEN 'P4-MENOS_URGENTE' THEN 4 WHEN 'VERDE' THEN 4
        WHEN 'P5-NO_URGENTE' THEN 5 WHEN 'AZUL' THEN 5
        ELSE 6
    END ASC,
    fecha_turno ASC NULLS LAST,
    id ASC`;

// La Sala de Espera, el Menú y la cola de atención trabajan SOLO con la última matriz subida.
// El Dashboard sigue leyendo todo el histórico (con sus filtros de fecha).
// Solo se trabaja con hospitales del MSP. Los hospitales del IESS y sus matrices
// quedan ocultos en todas las vistas y APIs, pero NO se borran de la base.
const SQL_MATRIZ_MSP = `matriz_id IN (
    SELECT m.id
    FROM esq_emergencia.matrices m
    JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
    WHERE h.tipo = 'MSP'
)`;

// Matrices acumuladas: todas las matrices subidas al hospital.
// El importador ya rechaza los archivos con datos idénticos, así que aquí solo
// quedan matrices con información distinta que debe sumarse.
const SQL_MATRIZ_ACUMULADA_MSP = `matriz_id IN (
    SELECT m.id
    FROM esq_emergencia.matrices m
    JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
    WHERE h.tipo = 'MSP'
)`;

const SQL_ULTIMA_MATRIZ = `matriz_id = (
    SELECT MAX(r.matriz_id)
    FROM esq_emergencia.reporte_emergencia r
    JOIN esq_emergencia.matrices m ON m.id = r.matriz_id
    JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
    WHERE h.tipo = 'MSP'
)`;

// Hospital activo de una petición. Se acepta ?hospital=<id> (pantallas y Dashboard).
// Sin hospital se conserva el comportamiento anterior: última matriz global.
function hospitalDeReq(req) {
    const crudo = req && req.query ? req.query.hospital : null;
    const n = Number(crudo);
    return Number.isInteger(n) && n > 0 ? n : null;
}

// Devuelve el filtro SQL de "última matriz", opcionalmente acotado a un hospital.
// El id se valida como entero antes de interpolarlo, así que no hay inyección.
function sqlUltimaMatriz(hospitalId) {
    if (!hospitalId) return SQL_ULTIMA_MATRIZ;
    return `matriz_id = (
        SELECT m.id
        FROM esq_emergencia.matrices m
        JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
        WHERE m.hospital_id = ${Number(hospitalId)} AND h.tipo = 'MSP'
        ORDER BY m.id DESC
        LIMIT 1
    )`;
}

// Matrices acumuladas de un hospital (todas sus subidas) o de toda la red MSP.
function sqlMatrizAcumulada(hospitalId) {
    if (!hospitalId) return SQL_MATRIZ_ACUMULADA_MSP;
    return `matriz_id IN (
        SELECT m.id
        FROM esq_emergencia.matrices m
        JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
        WHERE m.hospital_id = ${Number(hospitalId)} AND h.tipo = 'MSP'
    )`;
}

function emitirEvento(tipo, datos) {
    io.emit(tipo, datos);
}

// --- Endpoints públicos (Sala de Espera) ---

// Sala de espera: turno actual llamado + próximos pendientes
app.get('/api/turnos/sala', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const [turnoActual, proximos, stats, llegadas, consultorios, esperaPrioridad] = await Promise.all([
            pool.query(`
                SELECT id, turno, paciente, fecha_llamado, consultorio, prioridad, estado
                FROM esq_emergencia.reporte_emergencia
                WHERE estado IN ('llamado', 'en_triage') AND ${SQL_VIGENTE} AND ${filtroMatriz}
                ORDER BY fecha_llamado DESC NULLS LAST, id DESC
                LIMIT 1
            `),
            pool.query(`
                SELECT id, turno, paciente, prioridad, fecha_turno, consultorio
                FROM esq_emergencia.reporte_emergencia
                WHERE estado = 'pendiente' AND ${SQL_VIGENTE} AND ${filtroMatriz}
                ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 200
            `),
            pool.query(`
                SELECT
                    COUNT(*) FILTER (WHERE estado IN ('pendiente','llamado') AND ${SQL_VIGENTE}) as pendientes,
                    COUNT(*) FILTER (WHERE estado = 'en_triage' AND ${SQL_VIGENTE}) as en_triage,
                    COUNT(*) FILTER (WHERE estado IN ('pendiente_medico','en_atencion_medica') AND ${SQL_VIGENTE}) as en_consulta,
                    COUNT(*) FILTER (WHERE estado = 'finalizado') as atendidos,
                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN fecha_fin_atencion_medica IS NOT NULL AND fecha_inicio_atencion_medica IS NOT NULL THEN fecha_fin_atencion_medica - fecha_inicio_atencion_medica ELSE NULL END)) / 60), 0) as tiempo_promedio
                FROM esq_emergencia.reporte_emergencia
                WHERE ${filtroMatriz}
            `),
            // λ real: pacientes que llegaron en la última hora
            pool.query(`
                SELECT COUNT(*) as llegadas_ultima_hora
                FROM esq_emergencia.reporte_emergencia
                WHERE fecha_turno >= NOW() - INTERVAL '1 hour'
                  AND ${filtroMatriz}
            `),
            // c real: consultorios actualmente activos (con pacientes en atención o pendientes)
            pool.query(`
                SELECT COUNT(DISTINCT consultorio) as consultorios_activos
                FROM esq_emergencia.reporte_emergencia
                WHERE consultorio IS NOT NULL AND consultorio != ''
                AND estado IN ('pendiente_medico', 'en_atencion_medica')
                AND ${filtroMatriz}
            `),
            // Tiempo de espera real promedio por prioridad Manchester (pacientes en cola)
            pool.query(`
                SELECT
                    COALESCE(NULLIF(prioridad, ''), 'SIN CLASIFICAR') as prioridad,
                    COUNT(*) as cantidad,
                    COALESCE(AVG(EXTRACT(EPOCH FROM (NOW() - COALESCE(fecha_turno, fecha_llamado))) / 60), 0) as espera_promedio_min
                FROM esq_emergencia.reporte_emergencia
                WHERE estado = 'pendiente' AND ${SQL_VIGENTE}
                  AND paciente IS NOT NULL AND paciente != ''
                  AND ${filtroMatriz}
                GROUP BY COALESCE(NULLIF(prioridad, ''), 'SIN CLASIFICAR')
            `)
        ]);

        const s = stats.rows[0];
        const llegadasHora = parseInt(llegadas.rows[0].llegadas_ultima_hora) || 0;
        const consultoriosActivos = parseInt(consultorios.rows[0].consultorios_activos) || 1;

        res.json({
            success: true,
            turnoActual: turnoActual.rows[0] || null,
            proximos: proximos.rows.filter(r => !turnoActual.rows[0] || r.id !== turnoActual.rows[0].id),
            stats: {
                pendientes: parseInt(s.pendientes) || 0,
                enTriage: parseInt(s.en_triage) || 0,
                enConsulta: parseInt(s.en_consulta) || 0,
                atendidos: parseInt(s.atendidos) || 0,
                tiempoPromedio: Math.round(parseFloat(s.tiempo_promedio) * 10) / 10,
                lambda: llegadasHora,
                consultorios: consultoriosActivos
            },
            esperaPrioridad: esperaPrioridad.rows.map(r => ({
                prioridad: r.prioridad,
                cantidad: parseInt(r.cantidad) || 0,
                esperaPromedioMin: Math.round(parseFloat(r.espera_promedio_min) * 10) / 10
            }))
        });
    } catch (error) {
        console.error('Error al obtener datos de sala:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- Endpoints para Triage ---

// Turnos pendientes de ser llamados a triage
app.get('/api/turnos/pendientes-triage', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, fecha_turno, prioridad, estado, consultorio
            FROM esq_emergencia.reporte_emergencia
            WHERE estado IN ('pendiente', 'llamado', 'en_triage') AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY
                CASE WHEN estado = 'llamado' THEN 0 ELSE 1 END,
                ${SQL_ORDEN_COLA}
            LIMIT 20
        `);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('Error al obtener pendientes de triage:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Llamar al siguiente paciente (pendiente -> llamado)
app.post('/api/turnos/llamar-siguiente', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const turno = await pool.query(`
            SELECT id, turno, paciente
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente' AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 1
        `);

        if (turno.rows.length === 0) {
            return res.json({ success: false, message: 'No hay turnos pendientes', turno: null });
        }

        await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'llamado',
                fecha_llamado = CURRENT_TIMESTAMP
            WHERE id = $1
        `, [turno.rows[0].id]);

        console.log(`Turno ${turno.rows[0].turno} llamado`);
        emitirEvento('turno:llamado', { id: turno.rows[0].id, turno: turno.rows[0].turno, paciente: turno.rows[0].paciente });

        const siguiente = await pool.query(`
            SELECT id, turno, paciente
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente' AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 1
        `);

        res.json({
            success: true,
            turno: turno.rows[0],
            message: `Turno ${turno.rows[0].turno} llamado`,
            siguienteTurno: siguiente.rows[0] || null
        });
    } catch (error) {
        console.error('Error al llamar siguiente turno:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Llamar a un paciente específico por ID
app.post('/api/turnos/:id/llamar', async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'llamado',
                fecha_llamado = CURRENT_TIMESTAMP
            WHERE id = $1
            RETURNING id, turno, paciente, prioridad
        `, [id]);

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Turno no encontrado' });
        }

        console.log(`Turno ${result.rows[0].turno} llamado`);
        emitirEvento('turno:llamado', { id: result.rows[0].id, turno: result.rows[0].turno, paciente: result.rows[0].paciente });
        res.json({ success: true, turno: result.rows[0] });
    } catch (error) {
        console.error('Error al llamar turno:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Rellamar paciente
app.post('/api/turnos/:id/rellamar', async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET fecha_llamado = CURRENT_TIMESTAMP
            WHERE id = $1 AND estado IN ('llamado', 'en_triage')
            RETURNING id, turno, paciente
        `, [id]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o no está en llamado' });
        }

        emitirEvento('turno:llamado', { id: result.rows[0].id, turno: result.rows[0].turno, paciente: result.rows[0].paciente });
        res.json({ success: true, turno: result.rows[0], message: `Re-llamando turno ${result.rows[0].turno}` });
    } catch (error) {
        console.error('Error al rellamar:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Iniciar triage (llamado -> en_triage)
app.post('/api/turnos/:id/iniciar-triage', async (req, res) => {
    try {
        const { id } = req.params;
        const { resp_triage } = req.body || {};

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'en_triage',
                fecha_inicio_triage = CURRENT_TIMESTAMP,
                resp_triage = COALESCE($2, resp_triage)
            WHERE id = $1 AND estado = 'llamado'
            RETURNING id, turno, paciente, estado
        `, [id, resp_triage || null]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o no está en estado llamado' });
        }

        emitirEvento('turno:en_triage', { id: result.rows[0].id, turno: result.rows[0].turno });
        res.json({ success: true, turno: result.rows[0], message: `Iniciando triage de turno ${result.rows[0].turno}` });
    } catch (error) {
        console.error('Error al iniciar triage:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Finalizar triage (en_triage -> en_atencion_medica, pasa directo a consulta)
app.post('/api/turnos/:id/finalizar-triage', async (req, res) => {
    try {
        const { id } = req.params;
        const { prioridad, consultorio, medico_responsable } = req.body || {};

        if (!prioridad) {
            return res.json({ success: false, message: 'Debe asignar una prioridad (Manchester o P1-P5)' });
        }

        const PRIORIDADES_VALIDAS = [
            'ROJO', 'NARANJA', 'AMARILLO', 'VERDE', 'AZUL',
            'P1-RESUCITACION', 'P2-EMERGENCIA', 'P3-URGENCIA', 'P4-MENOS_URGENTE', 'P5-NO_URGENTE'
        ];

        if (!PRIORIDADES_VALIDAS.includes(prioridad)) {
            return res.json({ success: false, message: 'Prioridad inválida. Use ROJO, NARANJA, AMARILLO, VERDE, AZUL o P1-P5' });
        }

        if (!medico_responsable) {
            return res.json({ success: false, message: 'Debe asignar el médico responsable para enviar a consulta' });
        }

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'en_atencion_medica',
                fecha_fin_triage = CURRENT_TIMESTAMP,
                fecha_inicio_atencion_medica = CURRENT_TIMESTAMP,
                prioridad = $2,
                consultorio = COALESCE($3, consultorio),
                medico_responsable = $4
            WHERE id = $1 AND estado = 'en_triage'
            RETURNING id, turno, paciente, prioridad, consultorio, medico_responsable, estado
        `, [id, prioridad, consultorio || null, medico_responsable]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o no está en triage' });
        }

        emitirEvento('turno:en_atencion', { id: result.rows[0].id, turno: result.rows[0].turno, prioridad: result.rows[0].prioridad, medico: result.rows[0].medico_responsable });
        res.json({ success: true, turno: result.rows[0], message: `Turno ${result.rows[0].turno} enviado a consulta médica con ${result.rows[0].medico_responsable}` });
    } catch (error) {
        console.error('Error al finalizar triage:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- Endpoints para Médico ---

// Pacientes pendientes de atención médica
app.get('/api/turnos/pendientes-medico', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, fecha_turno,
                   fecha_fin_triage, prioridad, resp_triage,
                   consultorio, estado
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente_medico' AND ${filtroMatriz}
            ORDER BY
                CASE prioridad
                    WHEN 'P1-RESUCITACION' THEN 1
                    WHEN 'P2-EMERGENCIA' THEN 2
                    WHEN 'P3-URGENCIA' THEN 3
                    WHEN 'P4-MENOS_URGENTE' THEN 4
                    WHEN 'P5-NO_URGENTE' THEN 5
                    ELSE 6
                END ASC,
                fecha_fin_triage ASC
            LIMIT 20
        `);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('Error al obtener pendientes médico:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Pacientes actualmente en atención médica
app.get('/api/turnos/en-atencion-medica', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, fecha_inicio_atencion_medica,
                   prioridad, resp_triage, medico_responsable, consultorio
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'en_atencion_medica' AND ${filtroMatriz}
            ORDER BY fecha_inicio_atencion_medica ASC
        `);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('Error al obtener pacientes en atención médica:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Iniciar atención médica (pendiente_medico -> en_atencion_medica)
app.post('/api/turnos/:id/iniciar-atencion', async (req, res) => {
    try {
        const { id } = req.params;
        const { medico_responsable } = req.body || {};

        if (!medico_responsable) {
            return res.json({ success: false, message: 'Debe especificar el médico responsable' });
        }

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'en_atencion_medica',
                fecha_inicio_atencion_medica = CURRENT_TIMESTAMP,
                medico_responsable = $2
            WHERE id = $1 AND estado = 'pendiente_medico'
            RETURNING id, turno, paciente, medico_responsable, estado
        `, [id, medico_responsable]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o no está pendiente de médico' });
        }

        emitirEvento('turno:en_atencion', { id: result.rows[0].id, turno: result.rows[0].turno, medico: result.rows[0].medico_responsable });
        res.json({ success: true, turno: result.rows[0], message: `Iniciando atención médica de ${result.rows[0].turno}` });
    } catch (error) {
        console.error('Error al iniciar atención médica:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Finalizar atención médica (en_atencion_medica -> finalizado)
app.post('/api/turnos/:id/finalizar-atencion', async (req, res) => {
    try {
        const { id } = req.params;

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'finalizado',
                atendido = true,
                fecha_fin_atencion_medica = CURRENT_TIMESTAMP,
                fecha_triage = COALESCE(fecha_triage, CURRENT_TIMESTAMP)
            WHERE id = $1 AND estado = 'en_atencion_medica'
            RETURNING id, turno, paciente, estado
        `, [id]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o no está en atención médica' });
        }

        console.log(`Turno ${result.rows[0].turno} finalizado`);
        emitirEvento('turno:finalizado', { id: result.rows[0].id, turno: result.rows[0].turno });
        res.json({ success: true, turno: result.rows[0], message: `Atención finalizada para turno ${result.rows[0].turno}` });
    } catch (error) {
        console.error('Error al finalizar atención médica:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- Acciones administrativas ---

// Marcar como no asistió
app.post('/api/turnos/:id/no-asiste', async (req, res) => {
    try {
        const { id } = req.params;
        const { observacion } = req.body || {};

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'no_asiste',
                atendido = true,
                observacion_estado = COALESCE($2, observacion_estado, 'No asistió')
            WHERE id = $1 AND estado NOT IN ('finalizado', 'no_asiste', 'cancelado')
            RETURNING id, turno, paciente, estado
        `, [id, observacion || null]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o ya finalizado' });
        }

        emitirEvento('turno:no_asiste', { id: result.rows[0].id, turno: result.rows[0].turno });
        res.json({ success: true, turno: result.rows[0], message: `Turno ${result.rows[0].turno} marcado como no asistió` });
    } catch (error) {
        console.error('Error al marcar no asiste:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Cancelar turno
app.post('/api/turnos/:id/cancelar', async (req, res) => {
    try {
        const { id } = req.params;
        const { observacion } = req.body || {};

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'cancelado',
                atendido = true,
                observacion_estado = COALESCE($2, observacion_estado, 'Cancelado por el usuario')
            WHERE id = $1 AND estado NOT IN ('finalizado', 'no_asiste', 'cancelado')
            RETURNING id, turno, paciente, estado
        `, [id, observacion || null]);

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Turno no encontrado o ya finalizado' });
        }

        emitirEvento('turno:cancelado', { id: result.rows[0].id, turno: result.rows[0].turno });
        res.json({ success: true, turno: result.rows[0], message: `Turno ${result.rows[0].turno} cancelado` });
    } catch (error) {
        console.error('Error al cancelar turno:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Reiniciar sistema
app.post('/api/turnos/reiniciar', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'pendiente',
                atendido = false,
                fecha_llamado = NULL,
                fecha_inicio_triage = NULL,
                fecha_fin_triage = NULL,
                fecha_inicio_atencion_medica = NULL,
                fecha_fin_atencion_medica = NULL,
                fecha_triage = NULL,
                medico_responsable = NULL,
                observacion_estado = NULL
            WHERE estado IN ('pendiente', 'llamado', 'en_triage')
              AND ${filtroMatriz}
        `);

        emitirEvento('turno:reiniciado', {});
        res.json({ success: true, message: 'Sistema reiniciado correctamente' });
    } catch (error) {
        console.error('Error al reiniciar:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- Endpoints legacy (adaptados al nuevo flujo) ---

let _estadoExists = null;
async function estadoColumnExists() {
    if (_estadoExists !== null) return _estadoExists;
    try {
        await pool.query(`SELECT estado FROM esq_emergencia.reporte_emergencia LIMIT 0`);
        _estadoExists = true;
    } catch {
        _estadoExists = false;
    }
    return _estadoExists;
}

// Obtener todos los turnos
app.get('/api/turnos', async (req, res) => {
    try {
        const hasEstado = await estadoColumnExists();
        const cols = hasEstado
            ? 'id, turno, paciente, fecha_turno, fecha_llamado, fecha_triage, atendido, estado, prioridad, resp_triage, medico_responsable, consultorio'
            : 'id, turno, paciente, fecha_turno, fecha_llamado, fecha_triage, atendido, NULL as estado, prioridad, resp_sig_vitales as resp_triage, NULL as medico_responsable, NULL as consultorio';

        // El menú pide ?matriz=ultima&hospital=<id>; sin el parámetro devuelve todo (histórico MSP).
        const matrizSel = String(req.query.matriz || '').trim();
        const filtroMatriz = matrizSel === 'ultima'
            ? sqlUltimaMatriz(hospitalDeReq(req))
            : (/^\d+$/.test(matrizSel) ? `matriz_id = ${Number(matrizSel)}` : 'TRUE');
        const soloUltima = `WHERE ${filtroMatriz} AND ${SQL_MATRIZ_MSP}`;
        const result = await pool.query(`
            SELECT ${cols}
            FROM esq_emergencia.reporte_emergencia
            ${soloUltima}
            ORDER BY fecha_turno DESC
            LIMIT 50
        `);
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

// Obtener turnos pendientes (legacy, compatibilidad)
app.get('/api/turnos/pendientes', async (req, res) => {
    try {
        const hasEstado = await estadoColumnExists();
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, fecha_turno${hasEstado ? ', estado' : ", CASE WHEN atendido THEN 'finalizado' ELSE 'pendiente' END as estado"}
            FROM esq_emergencia.reporte_emergencia
            WHERE ${hasEstado ? "estado IN ('pendiente', 'llamado', 'en_triage')" : "(atendido = false OR atendido IS NULL)"}
              AND ${filtroMatriz}
            ORDER BY fecha_turno ASC
            LIMIT 10
        `);
        res.json(result.rows);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: error.message });
    }
});

// Obtener el turno actual
app.get('/api/turnos/actual', async (req, res) => {
    try {
        const hasEstado = await estadoColumnExists();
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, fecha_turno${hasEstado ? ', estado' : ", CASE WHEN atendido THEN 'finalizado' ELSE 'pendiente' END as estado"}
            FROM esq_emergencia.reporte_emergencia
            WHERE ${hasEstado ? "estado IN ('llamado', 'en_triage')" : "(atendido = false OR atendido IS NULL)"}
              AND ${filtroMatriz}
            ORDER BY ${hasEstado ? 'fecha_llamado' : 'fecha_turno'} ASC
            LIMIT 1
        `);
        res.json({ success: true, turno: result.rows[0] || null });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Siguiente turno legacy (ahora redirige a llamar-siguiente)
app.post('/api/turnos/siguiente', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const turno = await pool.query(`
            SELECT id, turno, paciente
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente' AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 1
        `);

        if (turno.rows.length === 0) {
            return res.json({
                success: false,
                message: 'No hay turnos pendientes',
                turnoAtendido: null,
                siguienteTurno: null
            });
        }

        await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'llamado', fecha_llamado = CURRENT_TIMESTAMP
            WHERE id = $1
        `, [turno.rows[0].id]);

        const siguiente = await pool.query(`
            SELECT id, turno, paciente
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente' AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 1
        `);

        emitirEvento('turno:llamado', { id: turno.rows[0].id, turno: turno.rows[0].turno, paciente: turno.rows[0].paciente });
        res.json({
            success: true,
            turnoAtendido: turno.rows[0],
            siguienteTurno: siguiente.rows[0] || null,
            message: 'Turno llamado correctamente'
        });
    } catch (error) {
        console.error('Error en siguiente turno:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- Endpoint para listar personal responsable ---
app.get('/api/personal', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT DISTINCT nombre, tipo FROM (
                SELECT resp_sig_vitales AS nombre, 'signos_vitales' AS tipo
                FROM esq_emergencia.reporte_emergencia
                WHERE resp_sig_vitales IS NOT NULL AND resp_sig_vitales != ''
                  AND ${SQL_MATRIZ_MSP}
                UNION
                SELECT resp_triage AS nombre, 'triage' AS tipo
                FROM esq_emergencia.reporte_emergencia
                WHERE resp_triage IS NOT NULL AND resp_triage != ''
                  AND ${SQL_MATRIZ_MSP}
                UNION
                SELECT medico_responsable AS nombre, 'medico' AS tipo
                FROM esq_emergencia.reporte_emergencia
                WHERE medico_responsable IS NOT NULL AND medico_responsable != ''
                  AND ${SQL_MATRIZ_MSP}
            ) AS personal
            ORDER BY nombre
        `);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        console.error('Error al obtener personal:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// --- Endpoints para Dashboard de KPIs de Emergencia ---

function porcentaje(parte, total) {
    return total > 0 ? Math.round((parte / total) * 1000) / 10 : 0;
}

function buildWhereClause(query, baseConditions = []) {
    const conditions = [...baseConditions];
    // Excluir siempre las matrices de hospitales que no son MSP (IESS, etc.).
    conditions.push(SQL_MATRIZ_MSP);
    const params = [];
    let paramIndex = 1;

    if (query.fechaInicio) {
        conditions.push(`fecha_turno >= $${paramIndex}`);
        params.push(`${query.fechaInicio} 00:00:00`);
        paramIndex++;
    }
    if (query.fechaFin) {
        conditions.push(`fecha_turno <= $${paramIndex}`);
        params.push(`${query.fechaFin} 23:59:59`);
        paramIndex++;
    }
    // Las pantallas operativas piden ?matriz=ultima; los reportes pueden pedir ?matriz=<id>.
    // Sin el parámetro se lee el histórico completo.
    const matriz = String(query.matriz || '').trim();
    if (matriz === 'ultima') {
        conditions.push(sqlUltimaMatriz(hospitalDeReq({ query })));
    } else if (matriz === 'acumulada') {
        conditions.push(sqlMatrizAcumulada(hospitalDeReq({ query })));
    } else if (/^\d+$/.test(matriz)) {
        conditions.push(`matriz_id = $${paramIndex}`);
        params.push(Number(matriz));
        paramIndex++;
    }

    const whereStr = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return { whereStr, params };
}

// 1. Resumen de KPIs Generales (compatible con y sin columna estado)
app.get('/api/kpis/resumen', async (req, res) => {
    try {
        const baseCond = ["paciente IS NOT NULL AND paciente != ''"];
        const { whereStr, params } = buildWhereClause(req.query, baseCond);
        let row;

        try {
            const result = await pool.query(`
                SELECT
                    COUNT(*) as total_pacientes,
                    COUNT(*) FILTER (WHERE estado = 'finalizado') as total_atendidos,
                    COUNT(*) FILTER (WHERE estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica')) as total_pendientes,
                    COUNT(*) FILTER (WHERE estado IN ('no_asiste','cancelado')) as total_ausentes,
                    COUNT(*) FILTER (WHERE estado = 'en_triage') as en_triage,
                    COUNT(*) FILTER (WHERE estado = 'pendiente_medico') as pendiente_medico,
                    COUNT(*) FILTER (WHERE estado = 'en_atencion_medica') as en_atencion_medica,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_espera_turno_signos IS NOT NULL AND tiempo_espera_turno_signos != '' AND tiempo_espera_turno_signos LIKE '%:%:%' THEN tiempo_espera_turno_signos::interval ELSE NULL END))), 0) / 60 as avg_espera_signos,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_duracion_signos_vitales IS NOT NULL AND tiempo_duracion_signos_vitales != '' AND tiempo_duracion_signos_vitales LIKE '%:%:%' THEN tiempo_duracion_signos_vitales::interval ELSE NULL END))), 0) / 60 as avg_duracion_signos,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_espera_signos_triage IS NOT NULL AND tiempo_espera_signos_triage != '' AND tiempo_espera_signos_triage LIKE '%:%:%' THEN tiempo_espera_signos_triage::interval ELSE NULL END))), 0) / 60 as avg_espera_triage,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_duracion_triage IS NOT NULL AND tiempo_duracion_triage != '' AND tiempo_duracion_triage LIKE '%:%:%' THEN tiempo_duracion_triage::interval ELSE NULL END))), 0) / 60 as avg_duracion_triage,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_total_turno_triage IS NOT NULL AND tiempo_total_turno_triage != '' AND tiempo_total_turno_triage LIKE '%:%:%' THEN tiempo_total_turno_triage::interval ELSE NULL END))), 0) / 60 as avg_total_triage
                FROM esq_emergencia.reporte_emergencia
                ${whereStr}
            `, params);
            row = result.rows[0];

            const totalPacientes = parseInt(row.total_pacientes) || 0;
            const totalAtendidos = parseInt(row.total_atendidos) || 0;
            const totalAusentes = parseInt(row.total_ausentes) || 0;

            res.json({
                total_pacientes: totalPacientes,
                total_atendidos: totalAtendidos,
                total_pendientes: parseInt(row.total_pendientes) || 0,
                total_ausentes: totalAusentes,
                pct_finalizados: porcentaje(totalAtendidos, totalPacientes),
                pct_ausentismo: porcentaje(totalAusentes, totalPacientes),
                en_triage: parseInt(row.en_triage) || 0,
                pendiente_medico: parseInt(row.pendiente_medico) || 0,
                en_atencion_medica: parseInt(row.en_atencion_medica) || 0,
                avg_espera_signos: Math.round(parseFloat(row.avg_espera_signos) * 10) / 10,
                avg_duracion_signos: Math.round(parseFloat(row.avg_duracion_signos) * 10) / 10,
                avg_espera_triage: Math.round(parseFloat(row.avg_espera_triage) * 10) / 10,
                avg_duracion_triage: Math.round(parseFloat(row.avg_duracion_triage) * 10) / 10,
                avg_total_triage: Math.round(parseFloat(row.avg_total_triage) * 10) / 10
            });
        } catch (innerErr) {
            const result = await pool.query(`
                SELECT
                    COUNT(*) as total_pacientes,
                    COUNT(*) FILTER (WHERE atendido = true) as total_atendidos,
                    COUNT(*) FILTER (WHERE atendido = false OR atendido IS NULL) as total_pendientes,
                    0 as total_ausentes,
                    0 as en_triage,
                    0 as pendiente_medico,
                    0 as en_atencion_medica,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_espera_turno_signos IS NOT NULL AND tiempo_espera_turno_signos != '' AND tiempo_espera_turno_signos LIKE '%:%:%' THEN tiempo_espera_turno_signos::interval ELSE NULL END))), 0) / 60 as avg_espera_signos,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_duracion_signos_vitales IS NOT NULL AND tiempo_duracion_signos_vitales != '' AND tiempo_duracion_signos_vitales LIKE '%:%:%' THEN tiempo_duracion_signos_vitales::interval ELSE NULL END))), 0) / 60 as avg_duracion_signos,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_espera_signos_triage IS NOT NULL AND tiempo_espera_signos_triage != '' AND tiempo_espera_signos_triage LIKE '%:%:%' THEN tiempo_espera_signos_triage::interval ELSE NULL END))), 0) / 60 as avg_espera_triage,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_duracion_triage IS NOT NULL AND tiempo_duracion_triage != '' AND tiempo_duracion_triage LIKE '%:%:%' THEN tiempo_duracion_triage::interval ELSE NULL END))), 0) / 60 as avg_duracion_triage,

                    COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_total_turno_triage IS NOT NULL AND tiempo_total_turno_triage != '' AND tiempo_total_turno_triage LIKE '%:%:%' THEN tiempo_total_turno_triage::interval ELSE NULL END))), 0) / 60 as avg_total_triage
                FROM esq_emergencia.reporte_emergencia
                ${whereStr}
            `, params);
            row = result.rows[0];

            const totalPacientes = parseInt(row.total_pacientes) || 0;
            const totalAtendidos = parseInt(row.total_atendidos) || 0;

            res.json({
                total_pacientes: totalPacientes,
                total_atendidos: totalAtendidos,
                total_pendientes: parseInt(row.total_pendientes) || 0,
                total_ausentes: 0,
                pct_finalizados: porcentaje(totalAtendidos, totalPacientes),
                pct_ausentismo: 0,
                en_triage: 0,
                pendiente_medico: 0,
                en_atencion_medica: 0,
                avg_espera_signos: Math.round(parseFloat(row.avg_espera_signos) * 10) / 10,
                avg_duracion_signos: Math.round(parseFloat(row.avg_duracion_signos) * 10) / 10,
                avg_espera_triage: Math.round(parseFloat(row.avg_espera_triage) * 10) / 10,
                avg_duracion_triage: Math.round(parseFloat(row.avg_duracion_triage) * 10) / 10,
                avg_total_triage: Math.round(parseFloat(row.avg_total_triage) * 10) / 10
            });
        }
    } catch (error) {
        console.error('Error al obtener resumen de KPIs:', error);
        res.status(500).json({ error: error.message });
    }
});

// 2. Distribución de pacientes por prioridad de Triage
app.get('/api/kpis/prioridad', async (req, res) => {
    try {
        const { whereStr, params } = buildWhereClause(req.query);
        const result = await pool.query(`
            SELECT
                COALESCE(prioridad, 'SIN CLASIFICAR') as prioridad,
                COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            ${whereStr}
            GROUP BY COALESCE(prioridad, 'SIN CLASIFICAR')
            ORDER BY cantidad DESC
        `, params);
        res.json(result.rows.map(r => ({
            prioridad: r.prioridad,
            cantidad: parseInt(r.cantidad) || 0
        })));
    } catch (error) {
        console.error('Error al obtener distribución de prioridades:', error);
        res.status(500).json({ error: error.message });
    }
});

// 3. Productividad del personal (Top 5)
app.get('/api/kpis/productividad', async (req, res) => {
    try {
        const { whereStr: whereSig, params: paramsSig } = buildWhereClause(req.query, ["resp_sig_vitales IS NOT NULL AND resp_sig_vitales != ''", "paciente IS NOT NULL AND paciente != ''"]);
        const signosResult = await pool.query(`
            SELECT
                resp_sig_vitales as personal,
                COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            ${whereSig}
            GROUP BY resp_sig_vitales
            ORDER BY cantidad DESC
            LIMIT 5
        `, paramsSig);

        const { whereStr: whereTri, params: paramsTri } = buildWhereClause(req.query, ["resp_triage IS NOT NULL AND resp_triage != ''", "paciente IS NOT NULL AND paciente != ''"]);
        const triageResult = await pool.query(`
            SELECT
                resp_triage as personal,
                COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            ${whereTri}
            GROUP BY resp_triage
            ORDER BY cantidad DESC
            LIMIT 5
        `, paramsTri);

        res.json({
            signos_vitales: signosResult.rows.map(r => ({ personal: r.personal, cantidad: parseInt(r.cantidad) || 0 })),
            triage: triageResult.rows.map(r => ({ personal: r.personal, cantidad: parseInt(r.cantidad) || 0 }))
        });
    } catch (error) {
        console.error('Error al obtener productividad del personal:', error);
        res.status(500).json({ error: error.message });
    }
});

// 4. Tendencia por hora del día
app.get('/api/kpis/tendencia-hora', async (req, res) => {
    try {
        const { whereStr, params } = buildWhereClause(req.query, ["fecha_turno IS NOT NULL", "paciente IS NOT NULL AND paciente != ''"]);
        const result = await pool.query(`
            SELECT
                EXTRACT(HOUR FROM fecha_turno) as hora,
                COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            ${whereStr}
            GROUP BY EXTRACT(HOUR FROM fecha_turno)
            ORDER BY hora ASC
        `, params);
        res.json(result.rows.map(r => ({
            hora: parseInt(r.hora),
            cantidad: parseInt(r.cantidad) || 0
        })));
    } catch (error) {
        console.error('Error al obtener tendencia por hora:', error);
        res.status(500).json({ error: error.message });
    }
});

// 5. Tendencia por fecha
app.get('/api/kpis/tendencia-fecha', async (req, res) => {
    try {
        const { whereStr, params } = buildWhereClause(req.query, ["fecha_turno IS NOT NULL", "paciente IS NOT NULL AND paciente != ''"]);
        const result = await pool.query(`
            SELECT
                DATE(fecha_turno) as fecha,
                COUNT(*) as cantidad,
                COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_total_turno_triage IS NOT NULL AND tiempo_total_turno_triage != '' AND tiempo_total_turno_triage LIKE '%:%:%' THEN tiempo_total_turno_triage::interval ELSE NULL END))), 0) / 60 as avg_total_triage
            FROM esq_emergencia.reporte_emergencia
            ${whereStr}
            GROUP BY DATE(fecha_turno)
            ORDER BY fecha ASC
        `, params);
        res.json(result.rows.map(r => ({
            fecha: r.fecha,
            cantidad: parseInt(r.cantidad) || 0,
            avg_total_triage: Math.round(parseFloat(r.avg_total_triage) * 10) / 10
        })));
    } catch (error) {
        console.error('Error al obtener tendencia por fecha:', error);
        res.status(500).json({ error: error.message });
    }
});

// 5.1 Estado actual de la sala (conteo en tiempo real por etapa del flujo)
app.get('/api/kpis/estado-sala', async (req, res) => {
    try {
        // Por defecto la última matriz del hospital; ?matriz=<id> permite reportar una matriz concreta.
        const matriz = String(req.query.matriz || '').trim();
        const soloId = /^\d+$/.test(matriz);
        const filtro = soloId ? 'AND matriz_id = $1' : `AND ${sqlUltimaMatriz(hospitalDeReq(req))}`;
        const params = soloId ? [Number(matriz)] : [];
        const result = await pool.query(`
            SELECT estado, COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            WHERE paciente IS NOT NULL AND paciente != ''
              AND estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica')
              AND ${SQL_VIGENTE}
              AND ${SQL_MATRIZ_MSP}
              ${filtro}
            GROUP BY estado
        `, params);

        const counts = {
            en_espera: 0,
            llamado: 0,
            en_triage: 0,
            pendiente_medico: 0,
            en_atencion_medica: 0
        };

        result.rows.forEach(r => {
            if (r.estado === 'pendiente') counts.en_espera = parseInt(r.cantidad) || 0;
            else if (counts[r.estado] !== undefined) counts[r.estado] = parseInt(r.cantidad) || 0;
        });

        res.json(counts);
    } catch (error) {
        console.error('Error al obtener estado de sala:', error);
        res.status(500).json({ error: error.message });
    }
});

// 6. Alertas de pacientes en espera prolongada (estándar Manchester)
app.get('/api/kpis/alertas', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, prioridad, estado, consultorio,
                   COALESCE(fecha_turno, fecha_llamado, fecha_inicio_triage, fecha_triage) as fecha_referencia
            FROM esq_emergencia.reporte_emergencia
            WHERE estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica')
              AND paciente IS NOT NULL AND paciente != ''
              AND ${SQL_VIGENTE}
              AND ${filtroMatriz}
            ORDER BY fecha_referencia ASC
        `);

        const tiemposObjetivo = {
            'P1-RESUCITACION': 0,
            'ROJO': 10,
            'P2-EMERGENCIA': 10,
            'P3-URGENCIA': 60,
            'AMARILLO': 60,
            'P4-MENOS_URGENTE': 120,
            'VERDE': 120,
            'P5-NO_URGENTE': 240,
            'SIN CLASIFICAR': 60
        };

        const ahora = new Date();
        const alertas = result.rows.filter(p => {
            if (!p.fecha_referencia) return false;
            const esperaMin = (ahora - new Date(p.fecha_referencia)) / 60000;
            const objetivo = tiemposObjetivo[p.prioridad] !== undefined ? tiemposObjetivo[p.prioridad] : 60;
            return esperaMin > objetivo;
        }).map(p => ({
            id: p.id,
            turno: p.turno || '',
            paciente: p.paciente,
            prioridad: p.prioridad,
            estado: p.estado,
            consultorio: p.consultorio,
            minutos_espera: Math.round((ahora - new Date(p.fecha_referencia)) / 60000)
        }));

        res.json({ total: alertas.length, alertas });
    } catch (error) {
        console.error('Error al obtener alertas de espera:', error);
        res.status(500).json({ error: error.message });
    }
});

async function calcularResumenPeriodo(inicio, fin, filtroMatriz = '') {
    const result = await pool.query(`
        SELECT
            COUNT(*) as total_pacientes,
            COUNT(*) FILTER (WHERE estado = 'finalizado') as total_atendidos,
            COUNT(*) FILTER (WHERE estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica')) as total_pendientes,
            COALESCE(AVG(EXTRACT(EPOCH FROM (CASE WHEN tiempo_total_turno_triage IS NOT NULL AND tiempo_total_turno_triage != '' AND tiempo_total_turno_triage LIKE '%:%:%' THEN tiempo_total_turno_triage::interval ELSE NULL END))), 0) / 60 as avg_total_triage
        FROM esq_emergencia.reporte_emergencia
        WHERE paciente IS NOT NULL AND paciente != ''
          AND fecha_turno IS NOT NULL
          AND fecha_turno >= $1 AND fecha_turno <= $2
          ${filtroMatriz}
    `, [inicio, fin]);
    const row = result.rows[0];
    return {
        total_pacientes: parseInt(row.total_pacientes) || 0,
        total_atendidos: parseInt(row.total_atendidos) || 0,
        total_pendientes: parseInt(row.total_pendientes) || 0,
        avg_total_triage: Math.round(parseFloat(row.avg_total_triage) * 10) / 10
    };
}

// 7. Comparación de KPIs con período anterior (mini-tendencias)
app.get('/api/kpis/comparar', async (req, res) => {
    try {
        const { query } = req;
        // Mismo criterio que buildWhereClause: última matriz o una matriz concreta.
        const matrizSel = String(query.matriz || '').trim();
        // Siempre se restringe a matrices de hospitales MSP.
        const filtroMatriz = `${matrizSel === 'ultima'
            ? `AND ${sqlUltimaMatriz(hospitalDeReq(req))}`
            : (matrizSel === 'acumulada'
                ? `AND ${sqlMatrizAcumulada(hospitalDeReq(req))}`
                : (/^\d+$/.test(matrizSel) ? `AND matriz_id = ${Number(matrizSel)}` : ''))
        } AND ${SQL_MATRIZ_MSP}`;
        let inicio, fin;

        if (query.fechaInicio && query.fechaFin) {
            inicio = new Date(`${query.fechaInicio}T00:00:00`);
            fin = new Date(`${query.fechaFin}T23:59:59`);
        } else {
            const { rows: [rango] } = await pool.query(`
                SELECT COALESCE(MAX(fecha_turno), CURRENT_TIMESTAMP) as max_fecha
                FROM esq_emergencia.reporte_emergencia
                WHERE paciente IS NOT NULL AND paciente != ''
                  ${filtroMatriz}
            `);
            fin = new Date(rango.max_fecha);
            inicio = new Date(fin);
            inicio.setDate(inicio.getDate() - 30);
        }

        const duracion = fin.getTime() - inicio.getTime();
        const prevFin = new Date(inicio.getTime() - 1000);
        const prevIni = new Date(prevFin.getTime() - duracion);

        const [actual, anterior] = await Promise.all([
            calcularResumenPeriodo(inicio.toISOString(), fin.toISOString(), filtroMatriz),
            calcularResumenPeriodo(prevIni.toISOString(), prevFin.toISOString(), filtroMatriz)
        ]);

        res.json({ actual, anterior });
    } catch (error) {
        console.error('Error al obtener comparación de KPIs:', error);
        res.status(500).json({ error: error.message });
    }
});

// ============================================================================
// IMPORTACIÓN DE MATRIZ (CSV / Excel) → esq_emergencia.reporte_emergencia
// ============================================================================

// Valores que significan "vacío". Un CSV exportado de la base de datos trae "NULL" como texto.
const VALORES_NULOS = new Set(['', 'null', 'nan', 'nat', 'none', 'undefined']);

function esNulo(v) {
    return v === null || v === undefined || VALORES_NULOS.has(String(v).trim().toLowerCase());
}

function normalizarTexto(v) {
    return esNulo(v) ? '' : String(v).trim();
}

function normalizarClave(c) {
    return String(c ?? '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, '_');
}

// Nombres de columna aceptados en el archivo para cada columna de la tabla.
// Sirve tanto el Excel del hospital (1.er nombre) como un CSV exportado de la BD (2.º nombre).
const COLUMNAS_ARCHIVO = {
    numero: ['numero'],
    unicodigo: ['unicodigo'],
    prioridad: ['color_letras', 'prioridad'],
    estado: ['estado_registro', 'estado'],
    atendido: ['atendido'],
    turno: ['turno'],
    paciente: ['paciente'],
    fecha_turno: ['fecha_turno'],
    fecha_llamado: ['fecha_llamado'],
    fecha_sig_vitales: ['fecha_signos_vitales', 'fecha_sig_vitales'],
    fecha_triage: ['fecha_triage'],
    fecha_ing_observacion: ['fecha_ingreso_observacion', 'fecha_ing_observacion'],
    fecha_soli_hosp: ['fecha_solicitud_hospitalizacion', 'fecha_soli_hosp'],
    fecha_ing_hospitalizacion: ['fecha_ing_hospitalizacion'],
    fecha_inicio_triage: ['fecha_inicio_triage'],
    fecha_fin_triage: ['fecha_fin_triage'],
    fecha_inicio_atencion_medica: ['fecha_inicio_atencion_medica'],
    fecha_fin_atencion_medica: ['fecha_fin_atencion_medica'],
    resp_sig_vitales: ['responsable_sig_vitales', 'resp_sig_vitales'],
    resp_triage: ['responsable_atencion_triage', 'resp_triage'],
    tiempo_espera_turno_signos: ['tiempo_espera_turnos_a_signos', 'tiempo_espera_turno_signos'],
    tiempo_duracion_signos_vitales: ['tiempo_duracion_signos_vitales'],
    tiempo_espera_signos_triage: ['tiempo_espera_signos_a_llamado_triage', 'tiempo_espera_signos_triage'],
    tiempo_duracion_triage: ['tiempo_duracion_triage'],
    tiempo_total_turno_triage: ['tiempo_total_turno_a_triage', 'tiempo_total_turno_triage'],
    medico_responsable: ['medico_responsable'],
    consultorio: ['consultorio'],
    observacion_estado: ['resultado_observacion', 'observacion_estado']
};
const COLUMNAS_NUCLEO = Object.keys(COLUMNAS_ARCHIVO);   // las que siempre debe traer el archivo

// Columnas EXTRA de la matriz del hospital. Son OPCIONALES: se guardan en la base y salen en la plantilla,
// pero un archivo que no las traiga (por ejemplo, un CSV exportado de la base) igual se acepta.
// Para agregar otra: añade una línea aquí. La plantilla, la validación, la importación y la
// creación de la columna en la tabla se actualizan solas.
const COLUMNAS_EXTRA = {
    unidad_salud: ['unidad_salud'],
    // unicodigo: ['unicodigo'],
    id_turno_diario: ['id_turno_diario'],
    id_triage: ['id_triage'],
    id_secuencial: ['id_secuencial'],
    documento_turno: ['documento_turno'],
    categoria_turno: ['categoria_turno'],
    fecha_ultimo_llamado_signos: ['fecha_ultimo_llamado_signos'],
    consultorio_ultimo_llamado_signos: ['consultorio_ultimo_llamado_signos'],
    area_ultimo_llamado_signos: ['area_ultimo_llamado_signos'],
    fecha_llamado_signos_1: ['fecha_llamado_signos_1'],
    consultorio_llamado_signos_1: ['consultorio_llamado_signos_1'],
    area_llamado_signos_1: ['area_llamado_signos_1'],
    responsable_llamado_signos_1: ['responsable_llamado_signos_1'],
    fecha_llamado_signos_2: ['fecha_llamado_signos_2'],
    consultorio_llamado_signos_2: ['consultorio_llamado_signos_2'],
    area_llamado_signos_2: ['area_llamado_signos_2'],
    responsable_llamado_signos_2: ['responsable_llamado_signos_2']
};
Object.assign(COLUMNAS_ARCHIVO, COLUMNAS_EXTRA);
const COLUMNAS_BD = Object.keys(COLUMNAS_ARCHIVO);
const COLS_FECHA = COLUMNAS_BD.filter(c => c.startsWith('fecha_'));
const COLS_TEXTO = COLUMNAS_BD.filter(c => !COLS_FECHA.includes(c) && !['numero', 'prioridad', 'estado', 'atendido'].includes(c));

const ESTADOS_VALIDOS = new Set(['pendiente', 'llamado', 'en_triage', 'pendiente_medico', 'en_atencion_medica', 'finalizado', 'no_asiste', 'cancelado']);

function mapearPrioridad(v) {
    const s = normalizarTexto(v).toUpperCase();
    if (!s) return null;
    const tabla = { 'AMARRILLO': 'AMARILLO' };
    return tabla[s] || s;
}

function mapearEstado(v, huboSignos, huboMedico) {
    const s = normalizarTexto(v).toUpperCase();
    if (!s) return 'pendiente';
    if (ESTADOS_VALIDOS.has(s.toLowerCase())) return s.toLowerCase(); // CSV exportado de la BD
    // Si ya es un estado válido del sistema, úsalo tal como está
    if (['PENDIENTE', 'LLAMADO', 'EN_TRIAGE', 'PENDIENTE MÉDICO', 'EN_ATENCIÓN MÉDICA', 'FINALIZADO', 'NO_ASISTE', 'CANCELADO'].includes(s)) return s.toLowerCase();
    // Por defecto, valores desconocidos se tratan como 'pendiente' para que aparezcan en la sala de espera
    // Esto permite importar matrices externas sin perder los turnos de la cola
    return 'pendiente';
}

function mapearAtendido(huboSignos, huboMedico) {
    return huboMedico === 'SI' || huboMedico === 'TRUE';
}

const dos = (n) => String(n).padStart(2, '0');

function limpiarFecha(v) {
    if (esNulo(v)) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().replace('T', ' ').replace('Z', '');
    const s = String(v).trim();
    // d/m/aaaa [h:mm[:ss]] -> así guarda las fechas Excel en Ecuador (día primero)
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (m) {
        const [, d, mo, y, h = '0', mi = '0', se = '0'] = m;
        if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
        return `${y}-${dos(mo)}-${dos(d)} ${dos(h)}:${dos(mi)}:${dos(se)}`;
    }
    // m-d-aa o m/d/aa [h:mm[:ss]] (año de 2 cifras: así formatea Excel las fechas, mes primero)
    const c = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (c) {
        const [, mo, d, y, h = '0', mi = '0', se = '0'] = c;
        if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
        return `20${y}-${dos(mo)}-${dos(d)} ${dos(h)}:${dos(mi)}:${dos(se)}`;
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.replace('T', ' ');
    return s; // ISO u otro formato que PostgreSQL entienda
}

// CSV con soporte de comillas, BOM y delimitador ; , o tabulador
function parsearCSV(texto) {
    texto = texto.replace(/^\uFEFF/, '');
    const primera = texto.split(/\r?\n/, 1)[0];
    const delimitador = [';', ',', '\t'].map(d => [d, primera.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const filas = [];
    let fila = [], campo = '', comillas = false;
    const cerrarFila = () => {
        fila.push(campo); campo = '';
        if (fila.some(x => x.trim() !== '')) filas.push(fila);
        fila = [];
    };
    for (let i = 0; i < texto.length; i++) {
        const c = texto[i];
        if (comillas) {
            if (c === '"') { if (texto[i + 1] === '"') { campo += '"'; i++; } else comillas = false; }
            else campo += c;
        } else if (c === '"') comillas = true;
        else if (c === delimitador) { fila.push(campo); campo = ''; }
        else if (c === '\n' || c === '\r') { if (c === '\r' && texto[i + 1] === '\n') i++; cerrarFila(); }
        else campo += c;
    }
    cerrarFila();
    return filas;
}

function leerArchivo(ruta) {
    const ext = path.extname(ruta).toLowerCase();
    let objetos;
    if (ext === '.csv') {
        const matriz = parsearCSV(fs.readFileSync(ruta, 'utf8'));
        if (matriz.length === 0) return { filas: [] };
        const cabecera = matriz[0].map(normalizarClave);
        objetos = matriz.slice(1).map(vals => {
            const obj = {};
            cabecera.forEach((c, i) => { obj[c] = vals[i] !== undefined ? vals[i] : ''; });
            return obj;
        });
    } else { // .xlsx / .xls
        const libro = XLSX.readFile(ruta);
        const hoja = libro.Sheets[libro.SheetNames[0]];
        objetos = XLSX.utils.sheet_to_json(hoja, { defval: '', raw: false, dateNF: 'yyyy-mm-dd hh:mm:ss' }).map(o => {
            const obj = {};
            Object.keys(o).forEach(k => { obj[normalizarClave(k)] = o[k]; });
            return obj;
        });
    }
    return { filas: objetos.filter(o => Object.values(o).some(v => !esNulo(v))) };
}

function construirFilasBD(filas, mapeo) {
    const salida = [];
    filas.forEach(filaRaw => {
        const obtener = (...nombres) => {
            for (const n of nombres) if (Object.prototype.hasOwnProperty.call(filaRaw, n) && !esNulo(filaRaw[n])) return filaRaw[n];
            return '';
        };
        // Con emparejamiento manual solo se usa la columna elegida; sin él, los nombres conocidos
        const nombresDe = (col) => {
            if (mapeo) {
                const elegida = mapeo[col];
                // Campo sin columna asignada en el modal ("No importar") se omite
                return elegida ? [elegida] : [];
            }
            return COLUMNAS_ARCHIVO[col] || [];
        };
        const ver = (col) => obtener(...nombresDe(col));

        const numeroTxt = normalizarTexto(ver('numero'));
        const turno = normalizarTexto(ver('turno'));
        const fechaTurno = limpiarFecha(ver('fecha_turno'));
        const paciente = normalizarTexto(ver('paciente'));
        // Descarta solo filas sin ningún dato identificable de un turno
        if (!numeroTxt && !turno && !fechaTurno && !paciente) return;

        const huboSignos = normalizarTexto(obtener('hubo_toma_signos_vitales')).toUpperCase();
        const huboMedico = normalizarTexto(obtener('hubo_atencion_medica')).toUpperCase();
        const atendidoTxt = normalizarTexto(ver('atendido')).toLowerCase();
        const n = parseInt(numeroTxt, 10);

        const fila = {
            numero: Number.isNaN(n) ? null : n,
            prioridad: mapearPrioridad(ver('prioridad')),
            estado: mapearEstado(ver('estado'), huboSignos, huboMedico),
            atendido: atendidoTxt !== '' ? ['true', 't', '1', 'si'].includes(atendidoTxt) : mapearAtendido(huboSignos, huboMedico)
        };
        COLS_FECHA.forEach(c => { fila[c] = limpiarFecha(ver(c)); });
        COLS_TEXTO.forEach(c => { fila[c] = normalizarTexto(ver(c)) || null; });
        salida.push(fila);
    });
    return salida;
}

// Plantilla obligatoria: el archivo debe traer TODAS las columnas de la plantilla del sistema.
 // Se tolera la columna "id" y nombres que empiecen con "__empty" (vacios).
 // Si falta alguna columna nucleo, laplantilla es inválida.
const MENSAJE_PLANTILLA = 'Matriz incompleta. Faltan columnas obligatorias (turno, paciente, fecha, prioridad, estado, atendido). Descarga la plantilla, llénala y vuelve a subirla.';
function validarPlantilla(columnas) {
    const propias = columnas.filter(c => c !== 'id' && !c.startsWith('__empty'));
    // Columnas núcleo que TODO archivo debe tener (esenciales para el sistema)
    const columnasNucleo = ['turno', 'paciente', 'fecha_turno', 'prioridad', 'estado', 'atendido'];
    const faltantes = columnasNucleo.filter(c => !propias.includes(c));
    // Columnas sobrantes son aquellas que el archivo trae pero que no están en el sistema
    const sobrantes = propias.filter(c => !COLUMNAS_BD.includes(c));
    // Permitir importar si tiene las columnas núcleo, aunque falten columnas extra
    const ok = faltantes.length === 0;
    return { ok, faltantes, sobrantes };
}

// Clave natural para detectar duplicados: numero + turno + fecha_turno (al minuto,
// porque un CSV pasado por Excel pierde los segundos). Se usa para no repetir filas
// idénticas dentro de un mismo archivo; entre matrices distintas sí se acumulan.
function claveFila(numero, turno, fecha) {
    return `${numero ?? ''}|${turno ?? ''}|${fecha ? String(fecha).slice(0, 16) : ''}`;
}

// Firma estable del conjunto de filas: el mismo contenido produce la misma firma,
// aunque el archivo cambie de nombre o se vuelva a exportar.
function firmaDeClaves(claves) {
    return crypto.createHash('sha256').update(claves.slice().sort().join('\n')).digest('hex');
}
// Identidad de contenido de una fila: turno + fecha + número + paciente.
// Si cambian otros campos (p. ej. estado) se considera otra matriz; si se re-sube lo mismo, se bloquea.
function claveContenido(f) {
    return `${claveFila(f.numero, f.turno, f.fecha_turno)}|${(f.paciente ?? '').toString().trim()}`;
}
function firmaMatriz(filasBD) {
    return firmaDeClaves(filasBD.map(claveContenido));
}

app.post('/api/matriz/importar', upload.single('archivo'), async (req, res) => {
    let rutaArchivo = null;
    let client = null;
    try {
        if (!req.file) return res.status(400).json({ success: false, error: 'No se envió ningún archivo' });
        rutaArchivo = req.file.path;

        // 0) Hospital obligatorio: cada matriz pertenece a un hospital del catálogo.
        const hospitalId = Number(req.body && req.body.hospital_id);
        if (!Number.isInteger(hospitalId) || hospitalId <= 0) {
            return res.status(400).json({ success: false, error: 'Selecciona el hospital al que pertenece la matriz.' });
        }
        const { rows: hospitales } = await pool.query(
            `SELECT id, nombre, tipo FROM esq_emergencia.hospitales WHERE id = $1 AND activo = TRUE`, [hospitalId]);
        if (hospitales.length === 0) {
            return res.status(400).json({ success: false, error: 'El hospital seleccionado no existe o está inactivo.' });
        }
        const hospital = hospitales[0];
        if (hospital.tipo !== 'MSP') {
            return res.status(400).json({
                success: false,
                error: 'Solo se pueden importar matrices de hospitales del MSP. Los hospitales del IESS no están incluidos en este sistema.'
            });
        }

        // 1) Leer y parsear el archivo
        const { filas } = leerArchivo(rutaArchivo);
        if (filas.length === 0) {
            return res.status(400).json({ success: false, error: 'El archivo no contiene filas de datos' });
        }

        // 2) Validación OBLIGATORIA de plantilla: el archivo debe traer TODAS las columnas del sistema
        const plantilla = validarPlantilla(Object.keys(filas[0]));
        if (!plantilla.ok) {
            return res.status(400).json({ success: false, error: plantilla.faltantes.map(c => ETIQUETAS_CAMPOS[c] || c).join(', ') + ' (faltan tablas/campos obligatorios)' });
        }

        // 3) Construir filas para la base de datos
        // Leer el emparejamiento que envía el modal; sin él se usan los nombres conocidos
        let mapeo = null;
        try {
            if (req.body && typeof req.body.mapeo === 'string' && req.body.mapeo.trim()) {
                const parsed = JSON.parse(req.body.mapeo);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) mapeo = parsed;
            }
        } catch {
            mapeo = null; // mapeo inválido: usar los nombres conocidos del archivo
        }
        const filasBD = construirFilasBD(filas, mapeo);
        if (filasBD.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'No se reconoció ninguna fila válida. Revisa los nombres de las columnas.',
                columnas: Object.keys(filas[0]),
                filasLeidas: filas.length
            });
        }

        // 4) Duplicados solo dentro del mismo archivo (no contra matrices anteriores:
        //    una matriz histórica puede repetir turno/fecha de otra y aun así debe guardarse).
        const vistos = new Set();
        const nuevos = [];
        let duplicados = 0;
        for (const f of filasBD) {
            const k = claveFila(f.numero, f.turno, f.fecha_turno);
            if (vistos.has(k)) { duplicados++; continue; }
            vistos.add(k);
            nuevos.push(f);
        }

        // 5) Rechazar si estos mismos datos ya fueron importados antes (aunque el archivo
        //    tenga otro nombre o se haya vuelto a exportar). La firma usa las filas finales.
        const firma = firmaMatriz(nuevos);

        client = await pool.connect();
        await client.query('BEGIN');
        // Una importacion a la vez: evita ids repetidos (MAX+1) y carreras entre subidas iguales.
        // El lock se libera solo al terminar la transaccion (COMMIT o ROLLBACK).
        await client.query('SELECT pg_advisory_xact_lock(7001)');

        const { rows: repetidas } = await client.query(
            `SELECT id, nombre_archivo, fecha_subida
             FROM esq_emergencia.matrices
             WHERE firma = $1 AND hospital_id = $2
             ORDER BY id DESC
             LIMIT 1`, [firma, hospitalId]
        );
        if (repetidas.length > 0) {
            await client.query('ROLLBACK');
            const prev = repetidas[0];
            const fecha = new Date(prev.fecha_subida).toLocaleString('es-EC');
            return res.status(409).json({
                success: false,
                duplicada: true,
                matrizId: prev.id,
                error: `Estos mismos datos ya fueron importados para ${hospital.nombre} en la matriz #${prev.id} (${prev.nombre_archivo}, ${fecha}). No se volvieron a cargar.`
            });
        }

        // 6) Insertar de forma atómica: registro de la matriz + sus filas.
        //    NO se borra nada: cada matriz se acumula en la tabla con su matriz_id.
        const nombreArchivo = req.file.originalname;
        const { rows: [{ id: matrizId }] } = await client.query(
            `INSERT INTO esq_emergencia.matrices (nombre_archivo, validada, total_filas, firma, hospital_id)
             VALUES ($1, TRUE, $2, $3, $4) RETURNING id`,
            [nombreArchivo, filas.length, firma, hospitalId]
        );

        // Los ids continúan desde el mayor existente (no se reinician)
        const { rows: [{ max }] } = await client.query(`SELECT COALESCE(MAX(id), 0) AS max FROM esq_emergencia.reporte_emergencia`);
        let siguienteId = Number(max);
        nuevos.forEach(f => { f.id = ++siguienteId; f.matriz_id = matrizId; });

        // Insertar en lotes (para no exceder el límite de parámetros de PostgreSQL)
        const LOTE = 100;
        const COLS_CON_ID = ['id', 'matriz_id', ...COLUMNAS_BD];
        for (let i = 0; i < nuevos.length; i += LOTE) {
            const lote = nuevos.slice(i, i + LOTE);
            const placeholders = lote.map((_, k) =>
                '(' + COLS_CON_ID.map((_, j) => `$${k * COLS_CON_ID.length + j + 1}`).join(',') + ')'
            ).join(', ');
            const params = [];
            lote.forEach(f => COLS_CON_ID.forEach(c => params.push(f[c])));
            await client.query(`INSERT INTO esq_emergencia.reporte_emergencia (${COLS_CON_ID.join(', ')}) VALUES ${placeholders}`, params);
        }
        await client.query('COMMIT');

        // 5) Notificar a todas las pantallas que la matriz se actualizó, incluyendo el ID
        emitirEvento('matriz:actualizada', {
            insertados: nuevos.length,
            duplicados: duplicados,
            totalArchivo: filas.length,
            archivo: req.file.originalname,
            matrizId: matrizId,
            hospitalId,
            hospital: hospital.nombre,
            fecha: new Date().toISOString()
        });

        res.json({
            success: true,
            mensaje: `Se cargaron ${nuevos.length} dato(s) de la matriz #${matrizId} para ${hospital.nombre}. Las matrices anteriores se conservan en el histórico.`,
            insertados: nuevos.length,
            duplicados,
            totalArchivo: filas.length,
            matrizId,
            hospitalId,
            hospital: hospital.nombre
        });

    } catch (error) {
        if (client) { try { await client.query('ROLLBACK'); } catch { /* ignorar */ } }
        console.error('Error importando matriz:', error);
        res.status(500).json({ success: false, error: error.message });
    } finally {
        if (client) client.release();
        if (rutaArchivo && fs.existsSync(rutaArchivo)) {
            try { fs.unlinkSync(rutaArchivo); } catch { /* ignorar */ }
        }
    }
});

// ---- Paso previo a importar: lee las columnas del archivo y sugiere el emparejamiento ----
const ETIQUETAS_CAMPOS = {
    numero: 'Número', turno: 'Turno', paciente: 'Paciente', prioridad: 'Prioridad (color Manchester)',
    estado: 'Estado', atendido: 'Atendido', fecha_turno: 'Fecha del turno', fecha_llamado: 'Fecha de llamado',
    fecha_sig_vitales: 'Fecha de signos vitales', fecha_triage: 'Fecha de triage',
    resp_sig_vitales: 'Responsable de signos vitales', resp_triage: 'Responsable de triage',
    medico_responsable: 'Médico responsable', consultorio: 'Consultorio', observacion_estado: 'Observación del estado',
    unidad_salud: 'Unidad de salud', unicodigo: 'Unicódigo', documento_turno: 'Documento del paciente', categoria_turno: 'Categoría del turno'
};
const CAMPOS_REQUERIDOS = ['turno', 'fecha_turno', 'prioridad'];

app.post('/api/matriz/analizar', upload.single('archivo'), (req, res) => {
    const ruta = req.file ? req.file.path : null;
    try {
        if (!req.file) return res.status(400).json({ success: false, error: 'No se envió ningún archivo' });
        const { filas } = leerArchivo(ruta);
        if (filas.length === 0) {
            return res.status(400).json({ success: false, error: 'El archivo no contiene filas de datos' });
        }
        const columnas = Object.keys(filas[0]);
        const plantilla = validarPlantilla(columnas);
        if (!plantilla.ok) {
            return res.status(400).json({ success: false, plantillaInvalida: true, error: MENSAJE_PLANTILLA,
                faltantes: plantilla.faltantes, sobrantes: plantilla.sobrantes });
        }
        const muestra = {};
        columnas.forEach(c => {
            const fila = filas.find(r => !esNulo(r[c]));
            muestra[c] = fila ? String(fila[c]).slice(0, 40) : '';
        });
        const campos = COLUMNAS_BD.map(campo => ({
            campo,
            etiqueta: ETIQUETAS_CAMPOS[campo] || campo.replace(/_/g, ' '),
            requerido: CAMPOS_REQUERIDOS.includes(campo),
            sugerida: COLUMNAS_ARCHIVO[campo].find(n => columnas.includes(n)) || ''
        })).sort((a, b) => Number(b.requerido) - Number(a.requerido));
        res.json({ success: true, archivo: req.file.originalname, totalFilas: filas.length, columnas, muestra, campos });
    } catch (error) {
        console.error('Error analizando matriz:', error);
        res.status(500).json({ success: false, error: 'No se pudo leer el archivo: ' + error.message });
    } finally {
        if (ruta && fs.existsSync(ruta)) { try { fs.unlinkSync(ruta); } catch { /* ignorar */ } }
    }
});

// ---- Plantilla descargable con las columnas que acepta la importación ----
// Se genera desde COLUMNAS_BD, así nunca queda distinta de lo que el importador entiende.
const AYUDA_CAMPOS = {
    numero: 'Número del turno (entero)',
    turno: 'Código del turno',
    paciente: 'Nombre del paciente',
    prioridad: 'Color Manchester: ROJO, NARANJA, AMARILLO, VERDE o AZUL',
    estado: 'pendiente, llamado, en_triage, pendiente_medico, en_atencion_medica, finalizado, no_asiste o cancelado (vacío = pendiente)',
    atendido: 'true o false',
    resp_sig_vitales: 'Nombre de quien tomó los signos vitales',
    resp_triage: 'Nombre de quien hizo el triage',
    medico_responsable: 'Nombre del médico que atendió',
    consultorio: 'Consultorio de atención',
    observacion_estado: 'Observación o resultado del estado',
    unidad_salud: 'Nombre de la unidad de salud (opcional)',
    unicodigo: 'Código único de la unidad (opcional)',
    id_turno_diario: 'ID del turno diario (opcional)',
    id_triage: 'ID del triage (opcional)',
    id_secuencial: 'ID secuencial (opcional)',
    documento_turno: 'Documento del paciente (opcional)',
    categoria_turno: 'Categoría del turno (opcional)',
    consultorio_ultimo_llamado_signos: 'Consultorio del último llamado a signos vitales (opcional)',
    area_ultimo_llamado_signos: 'Área del último llamado a signos vitales (opcional)',
    consultorio_llamado_signos_1: 'Consultorio del 1.er llamado a signos vitales (opcional)',
    area_llamado_signos_1: 'Área del 1.er llamado a signos vitales (opcional)',
    responsable_llamado_signos_1: 'Quien hizo el 1.er llamado a signos vitales (opcional)',
    consultorio_llamado_signos_2: 'Consultorio del 2.º llamado a signos vitales (opcional)',
    area_llamado_signos_2: 'Área del 2.º llamado a signos vitales (opcional)',
    responsable_llamado_signos_2: 'Quien hizo el 2.º llamado a signos vitales (opcional)'
};
function textoAyuda(campo) {
    if (AYUDA_CAMPOS[campo]) return AYUDA_CAMPOS[campo];
    if (campo.startsWith('fecha_')) return 'Fecha y hora: AAAA-MM-DD HH:MM:SS (también se acepta día/mes/año h:mm)' + (campo in COLUMNAS_EXTRA ? ' (opcional)' : '');
    if (campo.startsWith('tiempo_')) return 'Duración en formato H:MM:SS (ejemplo: 0:03:55)';
    return 'Texto';
}

app.get('/api/matriz/plantilla', (req, res) => {
    try {
        const formato = String(req.query.formato || 'xlsx').toLowerCase();
        if (formato === 'csv') {
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', 'attachment; filename="plantilla_matriz_turnos.csv"');
            return res.send('\uFEFF' + COLUMNAS_BD.join(';') + '\r\n');
        }
        const FILAS = 1000;
        const hoja = XLSX.utils.aoa_to_sheet([COLUMNAS_BD]);
        // Fechas y tiempos en formato texto, para que Excel no los reinterprete (p. ej. cambiar día/mes)
        COLUMNAS_BD.forEach((c, i) => {
            if (c.startsWith('fecha_') || c.startsWith('tiempo_')) {
                for (let r = 1; r <= FILAS; r++) hoja[XLSX.utils.encode_cell({ r, c: i })] = { t: 's', v: '', z: '@' };
            }
        });
        hoja['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: FILAS, c: COLUMNAS_BD.length - 1 } });
        hoja['!cols'] = COLUMNAS_BD.map(c => ({ wch: Math.max(c.length + 2, 16) }));

        const ayuda = [['Campo', 'Obligatorio', 'Qué debe contener']]
            .concat(COLUMNAS_BD.map(c => [c, CAMPOS_REQUERIDOS.includes(c) ? 'Sí' : 'No', textoAyuda(c)]));
        const hojaAyuda = XLSX.utils.aoa_to_sheet(ayuda);
        hojaAyuda['!cols'] = [{ wch: 32 }, { wch: 12 }, { wch: 95 }];

        const libro = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(libro, hoja, 'Matriz');
        XLSX.utils.book_append_sheet(libro, hojaAyuda, 'Instrucciones');
        const buffer = XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="plantilla_matriz_turnos.xlsx"');
        res.send(buffer);
    } catch (error) {
        console.error('Error generando plantilla:', error);
        res.status(500).json({ success: false, error: 'No se pudo generar la plantilla: ' + error.message });
    }
});

// Endpoint: última matriz subida (metadatos + validada)
// Lista de matrices para el selector de reportes del Dashboard
app.get('/api/matrices', async (req, res) => {
    try {
        const hospitalId = hospitalDeReq(req);
        const { rows } = await pool.query(`
            SELECT m.id, m.nombre_archivo, m.fecha_subida, m.validada, m.total_filas,
                   m.hospital_id, h.nombre AS hospital,
                   COUNT(r.id)::int AS filas_guardadas
            FROM esq_emergencia.matrices m
            JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
            LEFT JOIN esq_emergencia.reporte_emergencia r ON r.matriz_id = m.id
            WHERE h.tipo = 'MSP' ${hospitalId ? 'AND m.hospital_id = $1' : ''}
            GROUP BY m.id, m.nombre_archivo, m.fecha_subida, m.validada, m.total_filas, m.hospital_id, h.nombre
            ORDER BY m.id DESC
        `, hospitalId ? [hospitalId] : []);
        res.json({ success: true, matrices: rows });
    } catch (error) {
        console.error('Error listando matrices:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Catálogo de provincias y hospitales. Lo usan el Menú, la importación y el Dashboard.
app.get('/api/hospitales', async (req, res) => {
    try {
        const { rows } = await pool.query(`
            SELECT h.id, h.nombre, h.ciudad, h.tipo, h.nivel, h.activo,
                   p.id AS provincia_id, p.nombre AS provincia,
                   COUNT(m.id)::int AS matrices,
                   MAX(m.id) AS ultima_matriz_id,
                   MAX(m.fecha_subida) AS ultima_fecha
            FROM esq_emergencia.hospitales h
            JOIN esq_emergencia.provincias p ON p.id = h.provincia_id
            LEFT JOIN esq_emergencia.matrices m ON m.hospital_id = h.id
            WHERE h.activo = TRUE AND h.tipo = 'MSP'
            GROUP BY h.id, h.nombre, h.ciudad, h.tipo, h.nivel, h.activo, p.id, p.nombre
            ORDER BY p.nombre, h.nombre
        `);
        const provincias = [];
        const vistos = new Set();
        for (const h of rows) {
            if (!vistos.has(h.provincia_id)) {
                vistos.add(h.provincia_id);
                provincias.push({ id: h.provincia_id, nombre: h.provincia });
            }
        }
        res.json({ success: true, provincias, hospitales: rows });
    } catch (error) {
        console.error('Error listando hospitales:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/matriz/ultima', async (req, res) => {
    try {
        const hospitalId = hospitalDeReq(req);
        const { rows } = await pool.query(`
            SELECT m.id, m.nombre_archivo, m.fecha_subida, m.validada, m.total_filas,
                   m.hospital_id, h.nombre AS hospital, p.nombre AS provincia
            FROM esq_emergencia.matrices m
            JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
            JOIN esq_emergencia.provincias p ON p.id = h.provincia_id
            WHERE h.tipo = 'MSP' ${hospitalId ? 'AND m.hospital_id = $1' : ''}
            ORDER BY m.id DESC
            LIMIT 1
        `, hospitalId ? [hospitalId] : []);
        const total = await pool.query(`
            SELECT COUNT(*)::int AS total
            FROM esq_emergencia.matrices m
            JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
            WHERE h.tipo = 'MSP'
        `);
        if (rows.length === 0) {
            let hospital = null;
            let mensaje = 'Aún no hay matrices subidas';
            if (hospitalId) {
                const h = await pool.query(`
                    SELECT h.id, h.nombre, h.ciudad, h.tipo, h.nivel, p.nombre AS provincia
                    FROM esq_emergencia.hospitales h
                    JOIN esq_emergencia.provincias p ON p.id = h.provincia_id
                    WHERE h.id = $1
                `, [hospitalId]);
                hospital = h.rows[0] || null;
                mensaje = hospital && hospital.tipo !== 'MSP'
                    ? 'Solo se trabaja con hospitales del MSP'
                    : 'Este hospital aún no tiene matrices subidas';
            }
            return res.json({
                success: false,
                mensaje,
                hospital,
                total_matrices: total.rows[0].total
            });
        }
        res.json({ success: true, matriz: rows[0], total_matrices: total.rows[0].total });
    } catch (error) {
        console.error('Error obteniendo matriz última:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Vista de red: un registro por hospital que ya tiene al menos una matriz.
// Suma todas las matrices distintas subidas al hospital (el importador rechaza
// los datos idénticos) y nunca mezcla datos entre hospitales.
// ---------------------------------------------------------------------------
app.get('/api/red/resumen', async (req, res) => {
    try {
        const { rows } = await pool.query(`
            WITH ultima AS (
                SELECT DISTINCT ON (m.hospital_id) m.id AS matriz_id, m.hospital_id, m.nombre_archivo, m.fecha_subida
                FROM esq_emergencia.matrices m
                JOIN esq_emergencia.hospitales hm ON hm.id = m.hospital_id
                WHERE m.hospital_id IS NOT NULL AND hm.tipo = 'MSP'
                ORDER BY m.hospital_id, m.id DESC
            ),
            acumuladas AS (
                SELECT m.id, m.hospital_id
                FROM esq_emergencia.matrices m
                JOIN esq_emergencia.hospitales hm ON hm.id = m.hospital_id
                WHERE m.hospital_id IS NOT NULL AND hm.tipo = 'MSP'
            )
            SELECT h.id, h.nombre, h.ciudad, h.tipo, h.nivel,
                   p.nombre AS provincia,
                   u.matriz_id, u.nombre_archivo, u.fecha_subida,
                   COUNT(DISTINCT a.id)::int AS matrices_acumuladas,
                   COUNT(r.id)::int AS pacientes,
                   COUNT(r.id) FILTER (WHERE r.estado = 'finalizado')::int AS atendidos,
                   COUNT(r.id) FILTER (WHERE r.estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica'))::int AS pendientes,
                   COUNT(r.id) FILTER (WHERE r.estado IN ('pendiente','llamado'))::int AS en_espera,
                   COUNT(r.id) FILTER (WHERE r.estado = 'en_atencion_medica')::int AS en_atencion,
                   COUNT(r.id) FILTER (WHERE UPPER(COALESCE(r.prioridad, '')) IN ('ROJO','P1','1'))::int AS criticos_p1,
                   COALESCE(AVG(EXTRACT(EPOCH FROM (
                       CASE WHEN r.tiempo_total_turno_triage IS NOT NULL
                                  AND r.tiempo_total_turno_triage != ''
                                  AND r.tiempo_total_turno_triage LIKE '%:%:%'
                            THEN r.tiempo_total_turno_triage::interval ELSE NULL END
                   )) / 60), 0) AS avg_total_triage,
                   COALESCE(ind.camas_totales, 0)::int AS camas_totales,
                   COALESCE(ind.camas_ocupadas, 0)::int AS camas_ocupadas,
                   COALESCE(ind.medicos, 0)::int AS medicos,
                   COALESCE(ind.especialidades, 0)::int AS especialidades,
                   (SELECT COUNT(*)::int FROM esq_emergencia.matrices m2 WHERE m2.hospital_id = h.id) AS matrices_subidas
            FROM esq_emergencia.hospitales h
            JOIN esq_emergencia.provincias p ON p.id = h.provincia_id
            JOIN acumuladas a ON a.hospital_id = h.id
            LEFT JOIN esq_emergencia.reporte_emergencia r ON r.matriz_id = a.id
            LEFT JOIN ultima u ON u.hospital_id = h.id
            LEFT JOIN LATERAL (
                SELECT camas_totales, camas_ocupadas, medicos, especialidades
                FROM esq_emergencia.hospital_indicadores hi
                WHERE hi.hospital_id = h.id
                ORDER BY hi.fecha DESC, hi.id DESC
                LIMIT 1
            ) ind ON TRUE
            WHERE h.activo = TRUE AND h.tipo = 'MSP'
            GROUP BY h.id, h.nombre, h.ciudad, h.tipo, h.nivel, p.nombre,
                     u.matriz_id, u.nombre_archivo, u.fecha_subida,
                     ind.camas_totales, ind.camas_ocupadas, ind.medicos, ind.especialidades
            ORDER BY p.nombre, h.nombre
        `);

        // Sparkline de demanda horaria acumulada (última matriz de cada día por hospital).
        const { rows: tendencias } = await pool.query(`
            WITH acumuladas AS (
                SELECT m.id, m.hospital_id
                FROM esq_emergencia.matrices m
                JOIN esq_emergencia.hospitales hm ON hm.id = m.hospital_id
                WHERE m.hospital_id IS NOT NULL AND hm.tipo = 'MSP'
            )
            SELECT a.hospital_id,
                   EXTRACT(HOUR FROM r.fecha_turno)::int AS hora,
                   COUNT(*)::int AS cantidad
            FROM esq_emergencia.reporte_emergencia r
            JOIN acumuladas a ON a.id = r.matriz_id
            WHERE r.fecha_turno IS NOT NULL
              AND r.paciente IS NOT NULL AND r.paciente <> ''
            GROUP BY a.hospital_id, EXTRACT(HOUR FROM r.fecha_turno)
            ORDER BY a.hospital_id, hora
        `);
        const porHospital = new Map();
        for (const t of tendencias) {
            if (!porHospital.has(t.hospital_id)) porHospital.set(t.hospital_id, Array(24).fill(0));
            const serie = porHospital.get(t.hospital_id);
            if (t.hora >= 0 && t.hora < 24) serie[t.hora] = Number(t.cantidad) || 0;
        }

        const hospitales = rows.map(r => {
            const ocupacion = r.camas_totales > 0 ? Math.round((r.camas_ocupadas / r.camas_totales) * 100) : 0;
            return {
                ...r,
                ocupacion,
                estado: ocupacion >= 90 ? 'saturado' : ocupacion >= 80 ? 'alerta' : 'normal',
                sparkline: porHospital.get(r.id) || Array(24).fill(0),
                avg_total_triage: Math.round(Number(r.avg_total_triage) * 10) / 10
            };
        });
        const suma = (campo) => hospitales.reduce((a, h) => a + (Number(h[campo]) || 0), 0);
        const camas = suma('camas_totales');
        const ocupadas = suma('camas_ocupadas');
        res.json({
            success: true,
            resumen: {
                hospitales: hospitales.length,
                pacientes: suma('pacientes'),
                pacientes_activos: Math.max(0, suma('pacientes') - suma('atendidos')),
                atendidos: suma('atendidos'),
                pendientes: suma('pendientes'),
                en_espera: suma('en_espera'),
                en_atencion: suma('en_atencion'),
                criticos_p1: suma('criticos_p1'),
                saturados: hospitales.filter(h => h.estado === 'saturado').length,
                camas,
                camas_ocupadas: ocupadas,
                ocupacion: camas > 0 ? Math.round((ocupadas / camas) * 100) : 0,
                medicos: suma('medicos'),
                matrices: suma('matrices_subidas')
            },
            hospitales
        });
    } catch (error) {
        console.error('Error en resumen de red:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Detalle administrativo de un hospital: camas/médicos, equipos, cirugías
// e insumos (stock neto = entradas - salidas).
// ---------------------------------------------------------------------------
app.get('/api/hospitales/:id/datos', async (req, res) => {
    try {
        const hospitalId = Number(req.params.id);
        if (!Number.isInteger(hospitalId) || hospitalId <= 0) {
            return res.status(400).json({ success: false, error: 'Hospital inválido' });
        }
        const { rows: permitido } = await pool.query(
            `SELECT id FROM esq_emergencia.hospitales WHERE id = $1 AND tipo = 'MSP'`, [hospitalId]);
        if (permitido.length === 0) {
            return res.status(404).json({ success: false, error: 'Solo se puede consultar información de hospitales del MSP.' });
        }
        const [hospital, indicadores, equipos, cirugias, insumos, matrices] = await Promise.all([
            pool.query(`
                SELECT h.id, h.nombre, h.ciudad, h.tipo, h.nivel,
                       p.nombre AS provincia
                FROM esq_emergencia.hospitales h
                JOIN esq_emergencia.provincias p ON p.id = h.provincia_id
                WHERE h.id = $1
            `, [hospitalId]),
            pool.query(`
                SELECT camas_totales, camas_ocupadas, medicos, especialidades, fecha
                FROM esq_emergencia.hospital_indicadores
                WHERE hospital_id = $1
                ORDER BY fecha DESC, id DESC
                LIMIT 1
            `, [hospitalId]),
            pool.query(`
                SELECT nombre, estado, cantidad, fecha_actualizacion
                FROM esq_emergencia.equipos
                WHERE hospital_id = $1
                ORDER BY nombre
            `, [hospitalId]),
            pool.query(`
                SELECT COALESCE(SUM(programadas), 0)::int AS programadas,
                       COALESCE(SUM(emergencia), 0)::int AS emergencia,
                       COALESCE(SUM(programadas + emergencia), 0)::int AS total
                FROM esq_emergencia.cirugias
                WHERE hospital_id = $1
            `, [hospitalId]),
            pool.query(`
                SELECT i.nombre, i.unidad, i.categoria,
                       COALESCE(SUM(m.cantidad) FILTER (WHERE m.signo > 0), 0)::numeric AS entradas,
                       COALESCE(SUM(m.cantidad) FILTER (WHERE m.signo < 0), 0)::numeric AS salidas,
                       COALESCE(SUM(m.cantidad * m.signo), 0)::numeric AS stock
                FROM esq_emergencia.insumos i
                LEFT JOIN esq_emergencia.movimientos_insumos m
                       ON m.insumo_id = i.id AND m.hospital_id = $1
                GROUP BY i.id, i.nombre, i.unidad, i.categoria
                ORDER BY i.nombre
            `, [hospitalId]),
            pool.query(`
                SELECT COUNT(*)::int AS total,
                       MAX(id) AS ultima_matriz_id,
                       MAX(fecha_subida) AS ultima_fecha
                FROM esq_emergencia.matrices
                WHERE hospital_id = $1
            `, [hospitalId])
        ]);

        if (hospital.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Hospital no encontrado' });
        }
        const ind = indicadores.rows[0] || {
            camas_totales: 0, camas_ocupadas: 0, medicos: 0, especialidades: 0, fecha: null
        };
        res.json({
            success: true,
            hospital: hospital.rows[0],
            indicadores: {
                ...ind,
                ocupacion: ind.camas_totales > 0 ? Math.round((ind.camas_ocupadas / ind.camas_totales) * 100) : 0
            },
            equipos: equipos.rows,
            cirugias: cirugias.rows[0],
            insumos: insumos.rows.map(i => ({
                ...i,
                entradas: Number(i.entradas),
                salidas: Number(i.salidas),
                stock: Number(i.stock)
            })),
            matrices: matrices.rows[0]
        });
    } catch (error) {
        console.error('Error obteniendo datos del hospital:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Errores de subida (extensión no permitida, archivo demasiado grande...) siempre en JSON
app.use((err, req, res, next) => {
    if (res.headersSent || !req.path.startsWith('/api/')) return next(err);
    const mensaje = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera los 50 MB' : err.message;
    res.status(400).json({ success: false, error: mensaje });
});

// Ruta catch-all: sirve el menú unificado para rutas raíz
app.get('/{*path}', (req, res) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/frontend/')) return;
    res.sendFile(path.join(__dirname, '..', 'frontend', 'menu.html'));
});

// Crea en la tabla las columnas extra que falten. Es seguro repetirlo: solo agrega lo que no existe.
async function asegurarColumnasExtra() {
    try {
        const defs = Object.keys(COLUMNAS_EXTRA).map(c =>
            `ADD COLUMN IF NOT EXISTS ${c} ${c.startsWith('fecha_') ? 'timestamp without time zone' : 'character varying'}`);
        await pool.query(`ALTER TABLE esq_emergencia.reporte_emergencia ${defs.join(', ')}`);
        console.log(`Columnas extra de la matriz verificadas (${defs.length})`);
    } catch (error) {
        console.error('No se pudieron crear las columnas extra de la matriz:', error.message);
    }
}

// Espera a que el esquema esté listo (tabla de matrices, matriz_id y columnas extra)
// antes de aceptar peticiones.
(async () => {
    try {
        await crearTablaMatrices();
        await crearTablasHospitales();
        await asegurarEsquemaAcumulativo();
        await asegurarColumnasExtra();
        console.log('Esquema de matrices verificado');
    } catch (error) {
        console.error('No se pudo preparar el esquema de matrices:', error.message);
    }
    server.listen(3000, () => {
        console.log('Servidor iniciado en puerto 3000');
    });
})();