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

// CORS: el frontend se sirve desde este mismo servidor, así que por defecto no
// se abre a otros orígenes. Si otro origen debe consumir la API, se declara en
// CORS_ORIGINS (lista separada por comas), p. ej. "http://192.168.1.10:3000".
const CORS_ORIGINS = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean);
const corsOptions = CORS_ORIGINS.length
    ? { origin: CORS_ORIGINS, methods: ['GET', 'POST'] }
    : null;
const io = new Server(server, corsOptions ? { cors: corsOptions } : {});

if (corsOptions) app.use(cors(corsOptions));
app.use(express.json());

// Autenticación opcional por token: si defines API_TOKEN, toda petición que NO sea GET
// a /api debe traer el encabezado "x-api-token" (integraciones) o la cookie HttpOnly de
// mismo origen que el servidor entrega al cargar las páginas del frontend. Sin API_TOKEN
// no cambia nada.
const API_TOKEN = String(process.env.API_TOKEN || '');

function tokenCoincide(recibido) {
    const a = Buffer.from(String(recibido || ''));
    const b = Buffer.from(API_TOKEN);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function leerCookie(req, nombre) {
    const cabecera = String((req.headers && req.headers.cookie) || '');
    for (const parte of cabecera.split(';')) {
        const i = parte.indexOf('=');
        if (i === -1) continue;
        if (parte.slice(0, i).trim() !== nombre) continue;
        try {
            return decodeURIComponent(parte.slice(i + 1).trim());
        } catch {
            return '';
        }
    }
    return '';
}

// Entrega la cookie solo en páginas HTML del frontend (mismo origen).
app.use((req, res, next) => {
    if (!API_TOKEN || req.method !== 'GET') return next();
    const esPagina = req.path === '/' || req.path === '/frontend/' || req.path.endsWith('.html');
    if (!esPagina) return next();
    res.setHeader('Set-Cookie',
        `api_token=${encodeURIComponent(API_TOKEN)}; Path=/; HttpOnly; SameSite=Strict`);
    next();
});

app.use('/api', (req, res, next) => {
    if (!API_TOKEN || req.method === 'GET' || req.method === 'OPTIONS') return next();
    const recibido = req.get('x-api-token') || leerCookie(req, 'api_token');
    if (tokenCoincide(recibido)) return next();
    res.status(401).json({ success: false, error: 'No autorizado' });
});

// Valida el :id de la ruta. Devuelve el entero o responde 400 y devuelve null.
function idParam(req, res) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ success: false, message: 'Turno inválido' });
        return null;
    }
    return id;
}

// Healthcheck para monitoreo: comprueba que el servidor y la base respondan.
app.get('/healthcheck', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        res.json({
            status: 'ok',
            db: 'ok',
            uptime: Math.round(process.uptime()),
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error('Healthcheck falló:', error.message);
        res.status(503).json({ status: 'error', db: 'error' });
    }
});

// ---- Tabla de control de matrices subidas ----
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
// Los datos administrativos de ejemplo solo se siembran si SEMBRAR_DATOS_EJEMPLO=true.
const SEMBRAR_DATOS_EJEMPLO = /^(1|true|si|sí)$/i.test(String(process.env.SEMBRAR_DATOS_EJEMPLO || '').trim());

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

    // Datos administrativos de ejemplo (solo si SEMBRAR_DATOS_EJEMPLO=true y el hospital no tiene registros).
    if (!SEMBRAR_DATOS_EJEMPLO) return;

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
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_matriz_estado_fecha ON esq_emergencia.reporte_emergencia (matriz_id, estado, fecha_turno)`);
    await pool.query(`ALTER TABLE esq_emergencia.matrices DROP CONSTRAINT IF EXISTS matrices_nombre_archivo_key`);
    await pool.query(`ALTER TABLE esq_emergencia.matrices ADD COLUMN IF NOT EXISTS firma VARCHAR(64)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_matrices_firma ON esq_emergencia.matrices (firma)`);
    // Filas previas a la acumulación: se asignan a la última matriz registrada (si existe).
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
    // Firma de las matrices ya cargadas que aún no la tienen.
    const conFilas = await pool.query(`
        SELECT m.id
        FROM esq_emergencia.matrices m
        WHERE (m.firma IS NULL OR m.firma = '')
        AND EXISTS (SELECT 1 FROM esq_emergencia.reporte_emergencia r WHERE r.matriz_id = m.id)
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
// Compatibilidad: las URLs antiguas del frontend redirigen a la carpeta de cada pantalla.
const REDIRECCIONES_FRONTEND = {
    '/frontend': '/frontend/sala-espera/index.html',
    '/frontend/': '/frontend/sala-espera/index.html',
    '/frontend/index.html': '/frontend/sala-espera/index.html',
    '/frontend/espera.html': '/frontend/espera/espera.html',
    '/frontend/menu.html': '/frontend/menu/menu.html'
};
app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const destino = REDIRECCIONES_FRONTEND[req.path];
    if (!destino) return next();
    const i = req.originalUrl.indexOf('?');
    return res.redirect(302, destino + (i >= 0 ? req.originalUrl.slice(i) : ''));
});

app.use('/frontend', express.static(path.join(__dirname, '..', 'frontend')));

// ---- Vigencia de la cola en vivo ----
// Solo la Sala y estado-sala ignoran pendientes mas viejos que esta ventana (horas).
// NO borra ni modifica nada: /api/kpis/* sigue leyendo todo el historico.
const VIGENCIA_HORAS = Math.max(1, Math.floor(Number(process.env.VIGENCIA_HORAS)) || 24);
// Hora actual de Ecuador SIN zona: las fechas de la matriz se guardan asi, y comparar
// contra NOW() a secas se corre ~5 h cuando la base de datos trabaja en UTC (Supabase).
const SQL_AHORA_EC = `(NOW() AT TIME ZONE 'America/Guayaquil')`;
const SQL_VIGENTE = `(fecha_turno IS NULL OR fecha_turno >= ${SQL_AHORA_EC} - INTERVAL '${VIGENCIA_HORAS} hours')`;

// Convierte los tiempos "H:MM:SS" a interval de forma segura.
// Las duraciones negativas (p. ej. "-1:-04:-09") son datos inválidos: se devuelven NULL
// para que AVG las ignore.
function sqlIntervalo(campo) {
    return `(CASE
        WHEN ${campo} ~ '^[0-9]{1,3}:[0-9]{2}:[0-9]{2}$' THEN ${campo}::interval
        WHEN ${campo} ~ '^[0-9]{1,3}:-?[0-9]{1,2}:-?[0-9]{1,2}$' THEN
            CASE WHEN (
                split_part(${campo}, ':', 1)::int * 3600
                + split_part(${campo}, ':', 2)::int * 60
                + split_part(${campo}, ':', 3)::int
            ) < 0 THEN NULL ELSE make_interval(secs => (
                split_part(${campo}, ':', 1)::int * 3600
                + split_part(${campo}, ':', 2)::int * 60
                + split_part(${campo}, ':', 3)::int
            )) END
        ELSE NULL
    END)`;
}

// ORDEN UNICO DE LA COLA (fuente de verdad): color Manchester y, dentro de cada color,
// el que llegó antes.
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

// Solo se trabaja con hospitales del MSP. Los hospitales del IESS y sus matrices
// quedan ocultos en todas las vistas y APIs, pero NO se borran de la base.
// Todas las matrices subidas a hospitales MSP (se usa también como "acumulada").
const SQL_MATRIZ_MSP = `matriz_id IN (
    SELECT m.id
    FROM esq_emergencia.matrices m
    JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
    WHERE h.tipo = 'MSP'
)`;
const SQL_MATRIZ_ACUMULADA_MSP = SQL_MATRIZ_MSP;

const SQL_ULTIMA_MATRIZ = `matriz_id = (
    SELECT MAX(r.matriz_id)
    FROM esq_emergencia.reporte_emergencia r
    JOIN esq_emergencia.matrices m ON m.id = r.matriz_id
    JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
    WHERE h.tipo = 'MSP'
)`;

// Hospital activo de una petición. Se acepta ?hospital=<id>.
function hospitalDeReq(req) {
    const crudo = req && req.query ? req.query.hospital : null;
    const n = Number(crudo);
    return Number.isInteger(n) && n > 0 ? n : null;
}

// Filtro SQL de "última matriz", opcionalmente acotado a un hospital.
// El id se valida como entero antes de interpolarlo, así que no hay inyección.
function sqlUltimaMatriz(hospitalId) {
    if (!hospitalId) return SQL_ULTIMA_MATRIZ;
    // Las importaciones ya no duplican filas: todas las matrices del hospital
    // forman un solo conjunto consolidado de registros.
    return `matriz_id IN (
        SELECT m.id
        FROM esq_emergencia.matrices m
        JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
        WHERE m.hospital_id = ${Number(hospitalId)} AND h.tipo = 'MSP'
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

app.get('/api/turnos/sala', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const [turnoActual, proximos, stats, llegadas, consultorios, esperaPrioridad] = await Promise.all([
            pool.query(`
                SELECT id, turno, paciente, fecha_llamado, consultorio, prioridad, estado,
                       documento_turno, categoria_turno
                FROM esq_emergencia.reporte_emergencia
                WHERE estado IN ('llamado', 'en_triage')
                  AND paciente IS NOT NULL AND paciente != ''
                  AND ${SQL_VIGENTE} AND ${filtroMatriz}
                ORDER BY fecha_llamado DESC NULLS LAST, id DESC
                LIMIT 1
            `),
            pool.query(`
                SELECT id, turno, paciente, prioridad, fecha_turno, consultorio,
                       documento_turno, categoria_turno
                FROM esq_emergencia.reporte_emergencia
                WHERE estado = 'pendiente'
                  AND paciente IS NOT NULL AND paciente != ''
                  AND ${SQL_VIGENTE} AND ${filtroMatriz}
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
                  AND paciente IS NOT NULL AND paciente != ''
            `),
            // λ real: pacientes que llegaron en la última hora (hora Ecuador, no UTC)
            pool.query(`
                SELECT COUNT(*) as llegadas_ultima_hora
                FROM esq_emergencia.reporte_emergencia
                WHERE fecha_turno >= ${SQL_AHORA_EC} - INTERVAL '1 hour'
                  AND paciente IS NOT NULL AND paciente != ''
                  AND ${filtroMatriz}
            `),
            // c real: consultorios actualmente activos
            pool.query(`
                SELECT COUNT(DISTINCT consultorio) as consultorios_activos
                FROM esq_emergencia.reporte_emergencia
                WHERE consultorio IS NOT NULL AND consultorio != ''
                AND estado IN ('pendiente_medico', 'en_atencion_medica')
                AND paciente IS NOT NULL AND paciente != ''
                AND ${filtroMatriz}
            `),
            // Tiempo de espera real promedio por prioridad Manchester (pacientes en cola)
            pool.query(`
                SELECT
                    COALESCE(NULLIF(prioridad, ''), 'SIN CLASIFICAR') as prioridad,
                    COUNT(*) as cantidad,
                    COALESCE(AVG(EXTRACT(EPOCH FROM (${SQL_AHORA_EC} - COALESCE(fecha_turno, fecha_llamado))) / 60), 0) as espera_promedio_min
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

app.get('/api/turnos/pendientes-triage', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, fecha_turno, prioridad, estado, consultorio
            FROM esq_emergencia.reporte_emergencia
            WHERE estado IN ('pendiente', 'llamado', 'en_triage')
              AND paciente IS NOT NULL AND paciente != ''
              AND ${SQL_VIGENTE} AND ${filtroMatriz}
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

// Toma el siguiente turno pendiente y lo marca como llamado dentro de una transacción.
// FOR UPDATE SKIP LOCKED evita que dos pantallas (o un doble clic) llamen al mismo turno.
async function tomarSiguienteTurno(hospitalId) {
    const filtroMatriz = sqlUltimaMatriz(hospitalId);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const turno = await client.query(`
            SELECT id, turno, paciente
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente'
              AND paciente IS NOT NULL AND paciente != ''
              AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 1
            FOR UPDATE SKIP LOCKED
        `);
        if (turno.rows.length === 0) {
            await client.query('COMMIT');
            return null;
        }

        await client.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'llamado',
                fecha_llamado = ${SQL_AHORA_EC}
            WHERE id = $1
        `, [turno.rows[0].id]);

        const siguiente = await client.query(`
            SELECT id, turno, paciente
            FROM esq_emergencia.reporte_emergencia
            WHERE estado = 'pendiente'
              AND paciente IS NOT NULL AND paciente != ''
              AND ${SQL_VIGENTE} AND ${filtroMatriz}
            ORDER BY ${SQL_ORDEN_COLA}
            LIMIT 1
        `);
        await client.query('COMMIT');
        return { turno: turno.rows[0], siguiente: siguiente.rows[0] || null };
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* ignorar */ }
        throw error;
    } finally {
        client.release();
    }
}

app.post('/api/turnos/llamar-siguiente', async (req, res) => {
    try {
        const tomado = await tomarSiguienteTurno(hospitalDeReq(req));

        if (!tomado) {
            return res.json({ success: false, message: 'No hay turnos pendientes', turno: null });
        }

        console.log(`Turno ${tomado.turno.turno} llamado`);
        emitirEvento('turno:llamado', { id: tomado.turno.id, turno: tomado.turno.turno, paciente: tomado.turno.paciente });

        res.json({
            success: true,
            turno: tomado.turno,
            message: `Turno ${tomado.turno.turno} llamado`,
            siguienteTurno: tomado.siguiente
        });
    } catch (error) {
        console.error('Error al llamar siguiente turno:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Llamar a un paciente específico por ID
// Solo permite llamar turnos 'pendiente' vigentes de la última matriz del hospital.
app.post('/api/turnos/:id/llamar', async (req, res) => {
    try {
        const id = idParam(req, res);
        if (id === null) return;
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'llamado',
                fecha_llamado = ${SQL_AHORA_EC}
            WHERE id = $1
              AND estado = 'pendiente'
              AND paciente IS NOT NULL AND paciente != ''
              AND ${SQL_VIGENTE} AND ${filtroMatriz}
            RETURNING id, turno, paciente, prioridad, estado
        `, [id]);

        if (result.rows.length === 0) {
            const actual = await pool.query(`
                SELECT id, turno, estado
                FROM esq_emergencia.reporte_emergencia
                WHERE id = $1 AND ${filtroMatriz}
            `, [id]);
            if (actual.rows.length === 0) {
                return res.status(404).json({ success: false, message: 'Turno no encontrado en la matriz activa del hospital' });
            }
            return res.status(409).json({
                success: false,
                message: `El turno ${actual.rows[0].turno || id} no se puede llamar: estado actual '${actual.rows[0].estado}' (solo se llama un turno pendiente y vigente)`
            });
        }

        console.log(`Turno ${result.rows[0].turno} llamado`);
        emitirEvento('turno:llamado', { id: result.rows[0].id, turno: result.rows[0].turno, paciente: result.rows[0].paciente });
        res.json({ success: true, turno: result.rows[0] });
    } catch (error) {
        console.error('Error al llamar turno:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/turnos/:id/rellamar', async (req, res) => {
    try {
        const id = idParam(req, res);
        if (id === null) return;
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET fecha_llamado = ${SQL_AHORA_EC}
            WHERE id = $1
              AND estado IN ('llamado', 'en_triage')
              AND ${SQL_VIGENTE} AND ${filtroMatriz}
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
        const id = idParam(req, res);
        if (id === null) return;
        const { resp_triage } = req.body || {};

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'en_triage',
                fecha_inicio_triage = ${SQL_AHORA_EC},
                resp_triage = COALESCE($2, resp_triage)
            WHERE id = $1 AND estado = 'llamado'
              AND ${sqlUltimaMatriz(hospitalDeReq(req))}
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
        const id = idParam(req, res);
        if (id === null) return;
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
                fecha_fin_triage = ${SQL_AHORA_EC},
                fecha_inicio_atencion_medica = ${SQL_AHORA_EC},
                prioridad = $2,
                consultorio = COALESCE($3, consultorio),
                medico_responsable = $4
            WHERE id = $1 AND estado = 'en_triage'
              AND ${sqlUltimaMatriz(hospitalDeReq(req))}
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
                CASE
                    WHEN prioridad IN ('P1-RESUCITACION', 'ROJO') THEN 1
                    WHEN prioridad IN ('P2-EMERGENCIA', 'NARANJA') THEN 2
                    WHEN prioridad IN ('AMARILLO', 'P3-URGENCIA') THEN 3
                    WHEN prioridad IN ('VERDE', 'P4-MENOS_URGENTE') THEN 4
                    WHEN prioridad IN ('AZUL', 'P5-NO_URGENTE') THEN 5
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
        const id = idParam(req, res);
        if (id === null) return;
        const { medico_responsable } = req.body || {};

        if (!medico_responsable) {
            return res.json({ success: false, message: 'Debe especificar el médico responsable' });
        }

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'en_atencion_medica',
                fecha_inicio_atencion_medica = ${SQL_AHORA_EC},
                medico_responsable = $2
            WHERE id = $1 AND estado = 'pendiente_medico'
              AND ${sqlUltimaMatriz(hospitalDeReq(req))}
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
        const id = idParam(req, res);
        if (id === null) return;

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'finalizado',
                atendido = true,
                fecha_fin_atencion_medica = ${SQL_AHORA_EC},
                fecha_triage = COALESCE(fecha_triage, ${SQL_AHORA_EC})
            WHERE id = $1 AND estado = 'en_atencion_medica'
              AND ${sqlUltimaMatriz(hospitalDeReq(req))}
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

app.post('/api/turnos/:id/no-asiste', async (req, res) => {
    try {
        const id = idParam(req, res);
        if (id === null) return;
        const { observacion } = req.body || {};

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'no_asiste',
                atendido = true,
                observacion_estado = COALESCE($2, observacion_estado, 'No asistió')
            WHERE id = $1 AND estado NOT IN ('finalizado', 'no_asiste', 'cancelado')
              AND ${sqlUltimaMatriz(hospitalDeReq(req))}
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

app.post('/api/turnos/:id/cancelar', async (req, res) => {
    try {
        const id = idParam(req, res);
        if (id === null) return;
        const { observacion } = req.body || {};

        const result = await pool.query(`
            UPDATE esq_emergencia.reporte_emergencia
            SET estado = 'cancelado',
                atendido = true,
                observacion_estado = COALESCE($2, observacion_estado, 'Cancelado por el usuario')
            WHERE id = $1 AND estado NOT IN ('finalizado', 'no_asiste', 'cancelado')
              AND ${sqlUltimaMatriz(hospitalDeReq(req))}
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

// Reiniciar sistema. Ahora exige ?hospital=<id> para no tocar la matriz de otro hospital.
app.post('/api/turnos/reiniciar', async (req, res) => {
    try {
        const { confirmar } = req.body || {};
        if (confirmar !== true) {
            return res.status(400).json({ success: false, message: 'Se requiere confirmación: body { confirmar: true }' });
        }
        const hospitalId = hospitalDeReq(req);
        if (!hospitalId) {
            return res.status(400).json({ success: false, message: 'Indica el hospital: ?hospital=<id>' });
        }
        const filtroMatriz = sqlUltimaMatriz(hospitalId);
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

        emitirEvento('turno:reiniciado', { hospitalId });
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

app.get('/api/turnos', async (req, res) => {
    try {
        const hasEstado = await estadoColumnExists();
        const cols = hasEstado
            ? 'id, turno, paciente, fecha_turno, fecha_llamado, fecha_triage, atendido, estado, prioridad, resp_triage, medico_responsable, consultorio'
            : 'id, turno, paciente, fecha_turno, fecha_llamado, fecha_triage, atendido, NULL as estado, prioridad, resp_sig_vitales as resp_triage, NULL as medico_responsable, NULL as consultorio';

        const matrizSel = String(req.query.matriz || '').trim();
        const filtroMatriz = /^\d+$/.test(matrizSel)
            ? `matriz_id = ${Number(matrizSel)}`
            : sqlUltimaMatriz(hospitalDeReq(req));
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

// Siguiente turno legacy: ahora usa la misma transacción segura que llamar-siguiente.
app.post('/api/turnos/siguiente', async (req, res) => {
    try {
        const tomado = await tomarSiguienteTurno(hospitalDeReq(req));
        if (!tomado) {
            return res.json({
                success: false,
                message: 'No hay turnos pendientes',
                turnoAtendido: null,
                siguienteTurno: null
            });
        }
        emitirEvento('turno:llamado', { id: tomado.turno.id, turno: tomado.turno.turno, paciente: tomado.turno.paciente });
        res.json({
            success: true,
            turnoAtendido: tomado.turno,
            siguienteTurno: tomado.siguiente,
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
        const filtroMatriz = sqlMatrizAcumulada(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT DISTINCT nombre, tipo FROM (
                SELECT resp_sig_vitales AS nombre, 'signos_vitales' AS tipo
                FROM esq_emergencia.reporte_emergencia
                WHERE resp_sig_vitales IS NOT NULL AND resp_sig_vitales != ''
                  AND ${filtroMatriz}
                UNION
                SELECT resp_triage AS nombre, 'triage' AS tipo
                FROM esq_emergencia.reporte_emergencia
                WHERE resp_triage IS NOT NULL AND resp_triage != ''
                  AND ${filtroMatriz}
                UNION
                SELECT medico_responsable AS nombre, 'medico' AS tipo
                FROM esq_emergencia.reporte_emergencia
                WHERE medico_responsable IS NOT NULL AND medico_responsable != ''
                  AND ${filtroMatriz}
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

// Valida fechas de filtro (AAAA-MM-DD real). Devuelve mensaje de error o null.
function validarFechasQuery(query) {
    for (const campo of ['fechaInicio', 'fechaFin']) {
        const valor = query ? query[campo] : null;
        if (valor === undefined || valor === null || String(valor).trim() === '') continue;
        if (!fechaISOValida(valor)) return `${campo} debe tener formato AAAA-MM-DD válido`;
    }
    return null;
}

// Identificador de paciente para los conteos por persona: primero la cédula
// (documento_turno); si no viene, el nombre. Así una misma cédula cuenta una vez.
const SQL_CLAVE_PACIENTE = `COALESCE(NULLIF(BTRIM(documento_turno), ''), NULLIF(BTRIM(paciente), ''))`;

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

// Columnas de promedios de tiempos, compartidas por las dos variantes del resumen.
const SQL_PROMEDIOS_TIEMPOS = `
    COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_espera_turno_signos')})), 0) / 60 as avg_espera_signos,
    COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_duracion_signos_vitales')})), 0) / 60 as avg_duracion_signos,
    COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_espera_signos_triage')})), 0) / 60 as avg_espera_triage,
    COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_duracion_triage')})), 0) / 60 as avg_duracion_triage,
    COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_total_turno_triage')})), 0) / 60 as avg_total_triage`;

function redondear1(v) {
    return Math.round(parseFloat(v) * 10) / 10;
}

// 1. Resumen de KPIs Generales (compatible con y sin columna estado)
// conteo=registros (por defecto): total de filas de la matriz (todas las atenciones).
// conteo=personas: una atención por persona, identificada por cédula (o nombre si falta).
app.get('/api/kpis/resumen', async (req, res) => {
    try {
        const errorFecha = validarFechasQuery(req.query);
        if (errorFecha) return res.status(400).json({ error: errorFecha });
        const conteo = String(req.query.conteo || 'registros').trim().toLowerCase();
        const porPersona = conteo === 'personas' || conteo === 'pacientes';
        const { whereStr, params } = buildWhereClause(req.query);
        const conEstado = await estadoColumnExists();
        let row;

        if (porPersona && conEstado) {
            const result = await pool.query(`
                WITH base AS (
                    SELECT *, ${SQL_CLAVE_PACIENTE} AS clave_paciente
                    FROM esq_emergencia.reporte_emergencia
                    ${whereStr}
                ),
                personas AS (
                    SELECT clave_paciente,
                           COALESCE(BOOL_OR(estado = 'finalizado'), false) AS atendido,
                           COALESCE(BOOL_OR(estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica')), false) AS pendiente,
                           COALESCE(BOOL_OR(estado IN ('no_asiste','cancelado')), false) AS ausente,
                           COALESCE(BOOL_OR(estado = 'en_triage'), false) AS en_triage,
                           COALESCE(BOOL_OR(estado = 'pendiente_medico'), false) AS pendiente_medico,
                           COALESCE(BOOL_OR(estado = 'en_atencion_medica'), false) AS en_atencion_medica
                    FROM base
                    WHERE clave_paciente IS NOT NULL
                    GROUP BY clave_paciente
                ),
                tiempos AS (
                    SELECT ${SQL_PROMEDIOS_TIEMPOS}
                    FROM base
                )
                SELECT
                    (SELECT COUNT(*) FROM personas) AS total_pacientes,
                    (SELECT COUNT(*) FROM personas WHERE atendido) AS total_atendidos,
                    (SELECT COUNT(*) FROM personas WHERE NOT atendido AND pendiente) AS total_pendientes,
                    (SELECT COUNT(*) FROM personas WHERE NOT atendido AND NOT pendiente AND ausente) AS total_ausentes,
                    (SELECT COUNT(*) FROM personas WHERE en_triage) AS en_triage,
                    (SELECT COUNT(*) FROM personas WHERE pendiente_medico) AS pendiente_medico,
                    (SELECT COUNT(*) FROM personas WHERE en_atencion_medica) AS en_atencion_medica,
                    t.avg_espera_signos, t.avg_duracion_signos, t.avg_espera_triage,
                    t.avg_duracion_triage, t.avg_total_triage
                FROM tiempos t
            `, params);
            row = result.rows[0];
        } else if (conEstado) {
            const result = await pool.query(`
                SELECT
                    COUNT(*) as total_pacientes,
                    COUNT(*) FILTER (WHERE estado = 'finalizado') as total_atendidos,
                    COUNT(*) FILTER (WHERE estado IN ('pendiente','llamado','en_triage','pendiente_medico','en_atencion_medica')) as total_pendientes,
                    COUNT(*) FILTER (WHERE estado IN ('no_asiste','cancelado')) as total_ausentes,
                    COUNT(*) FILTER (WHERE estado = 'en_triage') as en_triage,
                    COUNT(*) FILTER (WHERE estado = 'pendiente_medico') as pendiente_medico,
                    COUNT(*) FILTER (WHERE estado = 'en_atencion_medica') as en_atencion_medica,
                    ${SQL_PROMEDIOS_TIEMPOS}
                FROM esq_emergencia.reporte_emergencia
                ${whereStr}
            `, params);
            row = result.rows[0];
        } else {
            const result = await pool.query(`
                SELECT
                    COUNT(*) as total_pacientes,
                    COUNT(*) FILTER (WHERE atendido = true) as total_atendidos,
                    COUNT(*) FILTER (WHERE atendido = false OR atendido IS NULL) as total_pendientes,
                    0 as total_ausentes,
                    0 as en_triage,
                    0 as pendiente_medico,
                    0 as en_atencion_medica,
                    ${SQL_PROMEDIOS_TIEMPOS}
                FROM esq_emergencia.reporte_emergencia
                ${whereStr}
            `, params);
            row = result.rows[0];
        }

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
            avg_espera_signos: redondear1(row.avg_espera_signos),
            avg_duracion_signos: redondear1(row.avg_duracion_signos),
            avg_espera_triage: redondear1(row.avg_espera_triage),
            avg_duracion_triage: redondear1(row.avg_duracion_triage),
            avg_total_triage: redondear1(row.avg_total_triage)
        });
    } catch (error) {
        console.error('Error al obtener resumen de KPIs:', error);
        res.status(500).json({ error: error.message });
    }
});

// 2. Distribución de pacientes por prioridad de Triage
app.get('/api/kpis/prioridad', async (req, res) => {
    try {
        const errorFecha = validarFechasQuery(req.query);
        if (errorFecha) return res.status(400).json({ error: errorFecha });
        const { whereStr, params } = buildWhereClause(req.query);
        const result = await pool.query(`
            SELECT
                CASE
                    WHEN UPPER(BTRIM(COALESCE(prioridad, ''))) IN ('ROJO','P1','P1-RESUCITACION','P1-RESUCITACIÓN','1') THEN 'ROJO'
                    WHEN UPPER(BTRIM(COALESCE(prioridad, ''))) IN ('NARANJA','P2','P2-EMERGENCIA','2') THEN 'NARANJA'
                    WHEN UPPER(BTRIM(COALESCE(prioridad, ''))) IN ('AMARILLO','AMARRILLO','P3','P3-URGENCIA','3') THEN 'AMARILLO'
                    WHEN UPPER(BTRIM(COALESCE(prioridad, ''))) IN ('VERDE','P4','P4-MENOS_URGENTE','4') THEN 'VERDE'
                    WHEN UPPER(BTRIM(COALESCE(prioridad, ''))) IN ('AZUL','P5','P5-NO_URGENTE','5') THEN 'AZUL'
                    ELSE 'SIN CLASIFICAR'
                END as prioridad,
                COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            ${whereStr}
            GROUP BY 1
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

// 2.1 Registro por grupos de edad (neonatos, niños, adolescentes, edad productiva y mayores)
// Cuenta los registros de la matriz. La edad sale de la columna `edad` (años) o, si falta,
// se calcula con `fecha_nacimiento` a la fecha del turno. Si la matriz no trae datos de edad,
// responde disponible=false y el dashboard/PDF muestran "Sin datos de edad en la matriz.".
const SQL_EDAD_DECLARADA = `
    CASE
        WHEN BTRIM(COALESCE(edad, '')) ~ '^[0-9]{1,3}([.,][0-9]+)?([^0-9]|$)'
             AND substring(BTRIM(edad) FROM '^[0-9]{1,3}')::int <= 120
        THEN substring(BTRIM(edad) FROM '^[0-9]{1,3}')::int
        ELSE NULL
    END`;

const GRUPOS_EDAD = [
    { clave: 'neonatos', etiqueta: 'Neonatos', rango: '0 años' },
    { clave: 'ninos', etiqueta: 'Niños', rango: '1 a 11 años' },
    { clave: 'adolescentes', etiqueta: 'Adolescentes', rango: '12 a 17 años' },
    { clave: 'productiva', etiqueta: 'Edad productiva', rango: '18 a 64 años' },
    { clave: 'mayores', etiqueta: 'Adultos mayores', rango: '65 años o más' }
];

app.get('/api/kpis/edad', async (req, res) => {
    try {
        const errorFecha = validarFechasQuery(req.query);
        if (errorFecha) return res.status(400).json({ error: errorFecha });
        const { whereStr, params } = buildWhereClause(req.query);
        const result = await pool.query(`
            WITH base AS (
                SELECT
                    ${SQL_EDAD_DECLARADA} AS edad_declarada,
                    CASE
                        WHEN fecha_nacimiento IS NOT NULL
                             AND COALESCE(fecha_turno, ${SQL_AHORA_EC}) >= fecha_nacimiento
                        THEN EXTRACT(YEAR FROM AGE(COALESCE(fecha_turno, ${SQL_AHORA_EC}), fecha_nacimiento))::int
                        ELSE NULL
                    END AS edad_nacimiento
                FROM esq_emergencia.reporte_emergencia
                ${whereStr}
            ),
            calc AS (
                SELECT CASE
                    WHEN COALESCE(edad_declarada, edad_nacimiento) BETWEEN 0 AND 120
                    THEN COALESCE(edad_declarada, edad_nacimiento)
                    ELSE NULL
                END AS edad
                FROM base
            )
            SELECT
                COUNT(*)::int AS total,
                COUNT(edad)::int AS con_dato,
                (COUNT(*) - COUNT(edad))::int AS sin_dato,
                COUNT(*) FILTER (WHERE edad BETWEEN 0 AND 0)::int AS neonatos,
                COUNT(*) FILTER (WHERE edad BETWEEN 1 AND 11)::int AS ninos,
                COUNT(*) FILTER (WHERE edad BETWEEN 12 AND 17)::int AS adolescentes,
                COUNT(*) FILTER (WHERE edad BETWEEN 18 AND 64)::int AS productiva,
                COUNT(*) FILTER (WHERE edad >= 65)::int AS mayores
            FROM calc
        `, params);
        const row = result.rows[0] || {};
        const conDato = parseInt(row.con_dato) || 0;
        res.json({
            disponible: conDato > 0,
            total: parseInt(row.total) || 0,
            con_dato: conDato,
            sin_dato: parseInt(row.sin_dato) || 0,
            grupos: GRUPOS_EDAD.map(g => ({
                clave: g.clave,
                etiqueta: g.etiqueta,
                rango: g.rango,
                cantidad: parseInt(row[g.clave]) || 0
            }))
        });
    } catch (error) {
        console.error('Error al obtener grupos de edad:', error);
        res.status(500).json({ error: error.message });
    }
});

// 3. Productividad del personal (Top 5)
app.get('/api/kpis/productividad', async (req, res) => {
    try {
        const errorFecha = validarFechasQuery(req.query);
        if (errorFecha) return res.status(400).json({ error: errorFecha });
        const { whereStr: whereSig, params: paramsSig } = buildWhereClause(req.query, ["resp_sig_vitales IS NOT NULL AND resp_sig_vitales != ''"]);
        const signosResult = await pool.query(`
            SELECT resp_sig_vitales as personal, COUNT(*) as cantidad
            FROM esq_emergencia.reporte_emergencia
            ${whereSig}
            GROUP BY resp_sig_vitales
            ORDER BY cantidad DESC
            LIMIT 5
        `, paramsSig);

        const { whereStr: whereTri, params: paramsTri } = buildWhereClause(req.query, ["resp_triage IS NOT NULL AND resp_triage != ''"]);
        const triageResult = await pool.query(`
            SELECT resp_triage as personal, COUNT(*) as cantidad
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
        const errorFecha = validarFechasQuery(req.query);
        if (errorFecha) return res.status(400).json({ error: errorFecha });
        const { whereStr, params } = buildWhereClause(req.query, ["fecha_turno IS NOT NULL"]);
        const result = await pool.query(`
            SELECT EXTRACT(HOUR FROM fecha_turno) as hora, COUNT(*) as cantidad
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
        const errorFecha = validarFechasQuery(req.query);
        if (errorFecha) return res.status(400).json({ error: errorFecha });
        const { whereStr, params } = buildWhereClause(req.query, ["fecha_turno IS NOT NULL"]);
        const result = await pool.query(`
            SELECT
                DATE(fecha_turno) as fecha,
                COUNT(*) as cantidad,
                COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_total_turno_triage')})), 0) / 60 as avg_total_triage
            FROM esq_emergencia.reporte_emergencia
            ${whereStr}
            GROUP BY DATE(fecha_turno)
            ORDER BY fecha ASC
        `, params);
        res.json(result.rows.map(r => ({
            fecha: r.fecha,
            cantidad: parseInt(r.cantidad) || 0,
            avg_total_triage: redondear1(r.avg_total_triage)
        })));
    } catch (error) {
        console.error('Error al obtener tendencia por fecha:', error);
        res.status(500).json({ error: error.message });
    }
});

// 5.1 Estado actual de la sala (conteo en tiempo real por etapa del flujo)
app.get('/api/kpis/estado-sala', async (req, res) => {
    try {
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
// Solo cuenta a quienes siguen ESPERANDO (no a los que ya están en consulta).
app.get('/api/kpis/alertas', async (req, res) => {
    try {
        const filtroMatriz = sqlUltimaMatriz(hospitalDeReq(req));
        const result = await pool.query(`
            SELECT id, turno, paciente, prioridad, estado, consultorio,
                   COALESCE(fecha_turno, fecha_llamado, fecha_inicio_triage, fecha_triage) as fecha_referencia,
                   ${SQL_AHORA_EC} as ahora_ec
            FROM esq_emergencia.reporte_emergencia
            WHERE estado IN ('pendiente','llamado','en_triage','pendiente_medico')
              AND paciente IS NOT NULL AND paciente != ''
              AND ${SQL_VIGENTE}
              AND ${filtroMatriz}
            ORDER BY fecha_referencia ASC
        `);

        const tiemposObjetivo = {
            'P1-RESUCITACION': 0, 'ROJO': 0,
            'P2-EMERGENCIA': 10, 'NARANJA': 10,
            'P3-URGENCIA': 60, 'AMARILLO': 60,
            'P4-MENOS_URGENTE': 120, 'VERDE': 120,
            'P5-NO_URGENTE': 240, 'AZUL': 240,
            'SIN CLASIFICAR': 60
        };

        const alertas = [];
        for (const p of result.rows) {
            if (!p.fecha_referencia) continue;
            const esperaMin = (new Date(p.ahora_ec) - new Date(p.fecha_referencia)) / 60000;
            const objetivo = tiemposObjetivo[p.prioridad] !== undefined ? tiemposObjetivo[p.prioridad] : 60;
            if (esperaMin > objetivo) {
                alertas.push({
                    id: p.id,
                    turno: p.turno || '',
                    paciente: p.paciente,
                    prioridad: p.prioridad,
                    estado: p.estado,
                    consultorio: p.consultorio,
                    minutos_espera: Math.round(esperaMin)
                });
            }
        }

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
            COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('tiempo_total_turno_triage')})), 0) / 60 as avg_total_triage
        FROM esq_emergencia.reporte_emergencia
        WHERE fecha_turno IS NOT NULL
          AND fecha_turno >= $1 AND fecha_turno <= $2
          ${filtroMatriz}
    `, [inicio, fin]);
    const row = result.rows[0];
    return {
        total_pacientes: parseInt(row.total_pacientes) || 0,
        total_atendidos: parseInt(row.total_atendidos) || 0,
        total_pendientes: parseInt(row.total_pendientes) || 0,
        avg_total_triage: redondear1(row.avg_total_triage)
    };
}

// Fecha AAAA-MM-DD válida (rechaza 2026-02-31).
function fechaISOValida(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return !!m && fechaHoraValida(m[1], m[2], m[3]);
}

// 7. Comparación de KPIs con período anterior (mini-tendencias)
app.get('/api/kpis/comparar', async (req, res) => {
    try {
        const { query } = req;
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
            if (!fechaISOValida(query.fechaInicio) || !fechaISOValida(query.fechaFin)) {
                return res.status(400).json({ error: 'fechaInicio y fechaFin deben tener formato AAAA-MM-DD válido' });
            }
            inicio = new Date(`${query.fechaInicio}T00:00:00`);
            fin = new Date(`${query.fechaFin}T23:59:59`);
            if (fin < inicio) {
                return res.status(400).json({ error: 'fechaFin no puede ser anterior a fechaInicio' });
            }
        } else {
            const { rows: [rango] } = await pool.query(`
                SELECT COALESCE(MAX(fecha_turno), ${SQL_AHORA_EC}) as max_fecha
                FROM esq_emergencia.reporte_emergencia
                WHERE TRUE
                  ${filtroMatriz}
            `);
            fin = new Date(rango.max_fecha);
            inicio = new Date(fin);
            inicio.setDate(inicio.getDate() - 30);
        }

        const duracion = fin.getTime() - inicio.getTime();
        const prevFin = new Date(inicio.getTime() - 1000);
        const prevIni = new Date(prevFin.getTime() - duracion);

        // Normalizar fechas a hora local en formato SQL, sin convertir a UTC
        const fmt = d => {
            const p = n => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
        };
        const [actual, anterior] = await Promise.all([
            calcularResumenPeriodo(fmt(inicio), fmt(fin), filtroMatriz),
            calcularResumenPeriodo(fmt(prevIni), fmt(prevFin), filtroMatriz)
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

// Columnas EXTRA de la matriz del hospital. Son OPCIONALES: se guardan en la base y salen en la plantilla,
// pero un archivo que no las traiga igual se acepta.
const COLUMNAS_EXTRA = {
    unidad_salud: ['unidad_salud'],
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
    responsable_llamado_signos_2: ['responsable_llamado_signos_2'],
    // Datos de edad del paciente (opcionales). Permiten el registro por grupos de edad:
    // edad en años; si no viene, se calcula con fecha_nacimiento a la fecha del turno.
    edad: ['edad', 'edad_paciente', 'edad_en_anios', 'edad_anios', 'edad_anos'],
    fecha_nacimiento: ['fecha_nacimiento', 'fecha_de_nacimiento', 'fecha_nac', 'fecha_nacimiento_paciente']
};

// Encabezados exactos del documento de la matriz del hospital (Jipijapa), en su orden original.
const COLUMNAS_DOCUMENTO = [
    'numero', 'unidad_salud', 'unicodigo', 'id_turno_diario', 'id_triage', 'id_secuencial', 'turno',
    'documento_turno', 'paciente', 'categoria_turno', 'color_letras', 'fecha_turno', 'fecha_llamado',
    'fecha_ultimo_llamado_signos', 'fecha_signos_vitales', 'responsable_sig_vitales',
    'consultorio_ultimo_llamado_signos', 'area_ultimo_llamado_signos', 'fecha_llamado_signos_1',
    'consultorio_llamado_signos_1', 'area_llamado_signos_1', 'responsable_llamado_signos_1',
    'fecha_llamado_signos_2', 'consultorio_llamado_signos_2', 'area_llamado_signos_2',
    'responsable_llamado_signos_2', 'fecha_llamado_signos_3', 'consultorio_llamado_signos_3',
    'area_llamado_signos_3', 'responsable_llamado_signos_3', 'fecha_llamado_medico_1',
    'consultorio_llamado_medico_1', 'area_llamado_medico_1', 'responsable_llamado_medico_1',
    'fecha_llamado_medico_2', 'consultorio_llamado_medico_2', 'area_llamado_medico_2',
    'responsable_llamado_medico_2', 'fecha_llamado_medico_3', 'consultorio_llamado_medico_3',
    'area_llamado_medico_3', 'responsable_llamado_medico_3', 'fecha_primer_llamado_medico',
    'fecha_ultimo_llamado_medico', 'consultorio_ultimo_llamado_medico', 'area_ultimo_llamado_medico',
    'fecha_triage', 'responsable_atencion_triage', 'hubo_toma_signos_vitales', 'hubo_atencion_medica',
    'estado_registro', 'hora_triage', 'anio_triage', 'mes_triage', 'fecha_atencion', 'hora_atencion',
    'tiempo_espera_turnos_a_signos', 'tiempo_duracion_signos_vitales',
    'tiempo_espera_signos_a_llamado_triage', 'tiempo_duracion_triage', 'tiempo_total_turno_a_triage',
    'cantidad_llamados_signos', 'cantidad_llamados_medico', 'transferido',
    'hospital_destino_transferencia', 'fecha_ingreso_observacion', 'fecha_alta_medica',
    'hubo_ingreso_observacion', 'hubo_alta_medica', 'fecha_solicitud_hospitalizacion',
    'fecha_ultima_solicitud_hospitalizacion', 'hubo_solicitud_internacion',
    'cantidad_solicitudes_hospitalizacion', 'estado_ultima_solicitud_cama',
    'id_servicio_origen_ultima_solicitud', 'id_servicio_destino_ultima_solicitud', 'resultado_observacion',
    'edad', 'fecha_nacimiento'
];
// Columnas que el documento debe traer para cumplir la validación.
const CAMPOS_REQUERIDOS_DOC = new Set(['turno', 'paciente', 'fecha_turno', 'color_letras', 'estado_registro', 'hubo_atencion_medica']);

Object.assign(COLUMNAS_ARCHIVO, COLUMNAS_EXTRA);
// Garantiza que los 77 encabezados del documento existan como columnas propias de la base.
COLUMNAS_DOCUMENTO.forEach(h => {
    if (!Object.prototype.hasOwnProperty.call(COLUMNAS_ARCHIVO, h)) {
        COLUMNAS_ARCHIVO[h] = [h];
        COLUMNAS_EXTRA[h] = [h];
    }
});
const COLUMNAS_BD = Object.keys(COLUMNAS_ARCHIVO);
const COLS_FECHA = COLUMNAS_BD.filter(c => c.startsWith('fecha_'));
const COLS_TEXTO = COLUMNAS_BD.filter(c => !COLS_FECHA.includes(c) && !['numero', 'prioridad', 'estado', 'atendido'].includes(c));

const ESTADOS_VALIDOS = new Set(['pendiente', 'llamado', 'en_triage', 'pendiente_medico', 'en_atencion_medica', 'finalizado', 'no_asiste', 'cancelado']);

// Prioridades cortas (P1..P5 o 1..5) se normalizan a la forma larga que usan
// la cola, las alertas y las pantallas.
function mapearPrioridad(v) {
    const s = normalizarTexto(v).toUpperCase();
    if (!s) return null;
    const tabla = {
        'AMARRILLO': 'AMARILLO',
        'P1': 'P1-RESUCITACION', '1': 'P1-RESUCITACION',
        'P2': 'P2-EMERGENCIA', '2': 'P2-EMERGENCIA',
        'P3': 'P3-URGENCIA', '3': 'P3-URGENCIA',
        'P4': 'P4-MENOS_URGENTE', '4': 'P4-MENOS_URGENTE',
        'P5': 'P5-NO_URGENTE', '5': 'P5-NO_URGENTE'
    };
    return tabla[s] || s;
}

// Quita tildes para comparar estados escritos con o sin acento.
function sinTildes(s) {
    return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function mapearEstado(v) {
    const s = normalizarTexto(v).toUpperCase();
    if (!s) return 'pendiente';
    if (ESTADOS_VALIDOS.has(s.toLowerCase())) return s.toLowerCase(); // CSV exportado de la BD
    const plano = sinTildes(s).replace(/\s+/g, ' ').trim();
    const estadosSistema = {
        'PENDIENTE': 'pendiente',
        'LLAMADO': 'llamado',
        'EN_TRIAGE': 'en_triage',
        'PENDIENTE MEDICO': 'pendiente_medico',
        'EN ATENCION MEDICA': 'en_atencion_medica',
        'FINALIZADO': 'finalizado',
        'NO_ASISTE': 'no_asiste',
        'NO ASISTE': 'no_asiste',
        'CANCELADO': 'cancelado'
    };
    if (estadosSistema[plano]) return estadosSistema[plano];
    // Matriz del hospital (p. ej. Jipijapa): "estado_registro" viene como texto descriptivo.
    //   CON SIGNOS Y ATENCION MEDICA REGISTRADOS   -> finalizado
    //   CON SIGNOS, SIN ATENCION MEDICA REGISTRADA -> no_asiste
    //   SIN SIGNOS NI ATENCION MEDICA REGISTRADOS   -> no_asiste
    if (plano.includes('SIN SIGNOS') || plano.includes('SIN ATENCION')) return 'no_asiste';
    if (plano.includes('CON SIGNOS') && plano.includes('ATENCION')) return 'finalizado';
    // Valores desconocidos se tratan como 'pendiente' para no perder turnos de la cola.
    return 'pendiente';
}

function mapearAtendido(huboMedico) {
    return huboMedico === 'SI' || huboMedico === 'TRUE';
}

const dos = (n) => String(n).padStart(2, '0');

// Devuelve true solo si y/mo/d forman una fecha real (rechaza 31/02, 31/04, etc.)
// y la hora está dentro de rangos válidos.
function fechaHoraValida(y, mo, d, h = 0, mi = 0, se = 0) {
    const Y = Number(y), M = Number(mo), D = Number(d);
    const H = Number(h), Mi = Number(mi), S = Number(se);
    if (![Y, M, D, H, Mi, S].every(Number.isInteger)) return false;
    if (M < 1 || M > 12 || D < 1 || D > 31) return false;
    if (H < 0 || H > 23 || Mi < 0 || Mi > 59 || S < 0 || S > 59) return false;
    const dt = new Date(Date.UTC(Y, M - 1, D));
    return dt.getUTCFullYear() === Y && dt.getUTCMonth() === M - 1 && dt.getUTCDate() === D;
}

function limpiarFecha(v) {
    if (esNulo(v)) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().replace('T', ' ').replace('Z', '');
    const s = String(v).trim();
    if (!s) return null;
    // a/b/aaaa o a-b-aaaa [h:mm[:ss]]: primero día/mes/año (Ecuador); si no es válido, mes/día/año.
    const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (dmy) {
        const [, a, b, y, h = '0', mi = '0', se = '0'] = dmy;
        const hora = `${dos(h)}:${dos(mi)}:${dos(se)}`;
        if (fechaHoraValida(y, b, a, h, mi, se)) return `${y}-${dos(b)}-${dos(a)} ${hora}`;
        if (fechaHoraValida(y, a, b, h, mi, se)) return `${y}-${dos(a)}-${dos(b)} ${hora}`;
        return null;
    }
    // m-d-aa o m/d/aa [h:mm[:ss]] (año de 2 cifras: así formatea Excel las fechas, mes primero)
    const c = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (c) {
        const [, mo, d, y, h = '0', mi = '0', se = '0'] = c;
        if (!fechaHoraValida(`20${y}`, mo, d, h, mi, se)) return null;
        return `20${y}-${dos(mo)}-${dos(d)} ${dos(h)}:${dos(mi)}:${dos(se)}`;
    }
    // ISO: AAAA-MM-DD o AAAA-MM-DD[ T]HH:MM[:SS[.fracción]][Z|±HH:MM]
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/);
    if (iso) {
        const [, y, mo, d, h = '0', mi = '0', se = '0'] = iso;
        if (!fechaHoraValida(y, mo, d, h, mi, se)) return null;
        return s.replace('T', ' ');
    }
    // Un formato no reconocido se descarta: nunca se envía texto crudo al cast timestamp
    // de PostgreSQL (un solo valor inválido abortaba la importación completa).
    return null;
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
        // Con emparejamiento manual se usa la columna elegida; sin él, los nombres conocidos.
        const nombresDe = (col) => {
            if (!mapeo) return COLUMNAS_ARCHIVO[col] || [];
            if (Object.prototype.hasOwnProperty.call(mapeo, col)) {
                // Campo sin columna asignada en el modal ("No importar") se omite
                return mapeo[col] ? [mapeo[col]] : [];
            }
            const alias = COLUMNAS_ARCHIVO[col] || [col];
            const aliasEnMapeo = alias.filter(a => Object.prototype.hasOwnProperty.call(mapeo, a));
            if (aliasEnMapeo.length) return aliasEnMapeo.map(a => mapeo[a]).filter(Boolean);
            return alias;
        };
        const ver = (col) => obtener(...nombresDe(col));

        const numeroTxt = normalizarTexto(ver('numero'));
        const turno = normalizarTexto(ver('turno'));
        const fechaTurno = limpiarFecha(ver('fecha_turno'));
        const paciente = normalizarTexto(ver('paciente'));
        // Descarta solo filas sin ningún dato identificable de un turno
        if (!numeroTxt && !turno && !fechaTurno && !paciente) return;

        const huboMedico = normalizarTexto(ver('hubo_atencion_medica')).toUpperCase();
        const atendidoTxt = normalizarTexto(ver('atendido')).toLowerCase();
        const n = parseInt(numeroTxt, 10);

        const fila = {
            numero: Number.isNaN(n) ? null : n,
            prioridad: mapearPrioridad(ver('prioridad')),
            estado: mapearEstado(ver('estado')),
            atendido: atendidoTxt !== '' ? ['true', 't', '1', 'si'].includes(atendidoTxt) : mapearAtendido(huboMedico)
        };
        COLS_FECHA.forEach(c => { fila[c] = limpiarFecha(ver(c)); });
        COLS_TEXTO.forEach(c => { fila[c] = normalizarTexto(ver(c)) || null; });
        salida.push(fila);
    });
    return salida;
}

// Validación de la plantilla. Se evalúa DESPUÉS de aplicar el emparejamiento manual (mapeo):
// si el usuario asignó una columna del archivo a un campo, ese campo cuenta como disponible.
const MENSAJE_PLANTILLA = 'Matriz incompleta. Faltan columnas obligatorias (turno, paciente, fecha_turno, color_letras, estado_registro y hubo_atencion_medica o atendido). Descarga la plantilla, llénala y vuelve a subirla.';
function validarPlantilla(columnas, mapeo = null) {
    const propias = columnas.filter(c => c !== 'id' && !c.startsWith('__empty'));
    const disponibles = new Set(propias);
    if (mapeo) {
        for (const [campo, col] of Object.entries(mapeo)) {
            if (col && disponibles.has(col)) disponibles.add(campo);
        }
    }
    const columnasNucleo = ['turno', 'paciente', 'fecha_turno', 'prioridad', 'estado', 'atendido'];
    const faltantes = columnasNucleo.filter(c => {
        // "atendido" puede venir como columna propia o derivarse de hubo_atencion_medica
        if (c === 'atendido') return !(disponibles.has('atendido') || disponibles.has('hubo_atencion_medica'));
        return !(COLUMNAS_ARCHIVO[c] || [c]).some(a => disponibles.has(a));
    });
    // Columnas sobrantes: las que el archivo trae y el sistema no reconoce ni usa.
    const reconocidas = new Set([
        ...Object.values(COLUMNAS_ARCHIVO).flat(),
        'hubo_toma_signos_vitales', 'hubo_atencion_medica'
    ]);
    const sobrantes = propias.filter(c => !reconocidas.has(c));
    return { ok: faltantes.length === 0, faltantes, sobrantes };
}

// Clave natural para detectar duplicados: numero + turno + fecha_turno (al minuto,
// porque un CSV pasado por Excel pierde los segundos).
function claveFila(numero, turno, fecha) {
    return `${numero ?? ''}|${turno ?? ''}|${fecha ? String(fecha).slice(0, 16) : ''}`;
}

// Firma estable del conjunto de filas: el mismo contenido produce la misma firma,
// aunque el archivo cambie de nombre o se vuelva a exportar.
function firmaDeClaves(claves) {
    return crypto.createHash('sha256').update(claves.slice().sort().join('\n')).digest('hex');
}
// Identidad de contenido de una fila: turno + fecha + número + paciente.
function claveContenido(f) {
    return `${claveFila(f.numero, f.turno, f.fecha_turno)}|${(f.paciente ?? '').toString().trim()}`;
}
function firmaMatriz(filasBD) {
    return firmaDeClaves(filasBD.map(claveContenido));
}

// ---- Comparación de filas del archivo contra las ya guardadas ----
// Normaliza un valor para comparar sin falsos cambios por formato (fechas,
// número entero, atendido booleano o texto vacío vs NULL).
// Lleva una fecha al formato que devuelve to_char(timestamp): AAAA-MM-DD HH:MM:SS.
// La plantilla Excel suele entregar solo la fecha (AAAA-MM-DD) para fecha_nacimiento.
function fechaComparable(valor) {
    if (valor === null || valor === undefined) return null;
    let s = String(valor).trim().replace('T', ' ');
    if (!s || s.toLowerCase() === 'null') return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += ' 00:00:00';
    else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) s += ':00';
    return s.slice(0, 19);
}

function valorComparable(columna, valor) {
    if (valor === null || valor === undefined) return null;
    if (columna === 'numero') {
        if (String(valor).trim() === '') return null;
        const n = Number(valor);
        return Number.isFinite(n) ? n : null;
    }
    if (columna === 'atendido') {
        if (typeof valor === 'boolean') return valor;
        return String(valor).trim().toLowerCase() === 'true';
    }
    if (columna.startsWith('fecha_')) {
        return fechaComparable(valor);
    }
    const s = String(valor).trim();
    return s === '' ? null : s;
}

function igualValor(columna, a, b) {
    return valorComparable(columna, a) === valorComparable(columna, b);
}

function filaCoincide(fila, existente, campos) {
    for (const c of campos) {
        if (!igualValor(c, fila[c], existente[c])) return false;
    }
    return true;
}

function contarCoincidencias(fila, existente, campos) {
    let iguales = 0;
    for (const c of campos) {
        if (igualValor(c, fila[c], existente[c])) iguales++;
    }
    return iguales;
}

function minutoFecha(fecha) {
    const f = fechaComparable(fecha);
    return f ? f.slice(0, 16) : '';
}

// Claves de identidad de una fila:
// - naturales: turno + fecha (al minuto) o número + fecha si no hay turno.
// - código: número + turno, turno + documento o turno solo. Sirven de respaldo
//   cuando se corrige la fecha de un turno ya cargado; luego se exige además
//   que coincida el documento o el nombre del paciente.
function clavesIdentidadFila(f) {
    const n = Number(f.numero);
    const num = (f.numero === null || f.numero === undefined || String(f.numero).trim() === '' || !Number.isFinite(n))
        ? '' : String(n);
    const turno = (f.turno ?? '').toString().trim();
    const fecha = minutoFecha(f.fecha_turno);
    const doc = (f.documento_turno ?? '').toString().trim();
    const naturales = [];
    const codigo = [];
    if (turno && fecha) naturales.push(`tf|${turno}|${fecha}`);
    if (num && fecha && !turno) naturales.push(`nf|${num}|${fecha}`);
    if (num && turno) codigo.push(`nt|${num}|${turno}`);
    if (turno && doc) codigo.push(`td|${turno}|${doc}`);
    if (num && doc && !turno) codigo.push(`nd|${num}|${doc}`);
    if (turno) codigo.push(`t|${turno}`);
    return { naturales, codigo };
}

function normPaciente(v) {
    return (v ?? '').toString().trim().toUpperCase().replace(/\s+/g, ' ');
}

function compatiblePorPaciente(fila, existente) {
    const docF = valorComparable('documento_turno', fila.documento_turno);
    const docE = valorComparable('documento_turno', existente.documento_turno);
    if (docF && docE) return docF === docE;
    const pacF = normPaciente(fila.paciente);
    const pacE = normPaciente(existente.paciente);
    if (pacF && pacE) return pacF === pacE;
    // Si ninguno de los dos trae documento ni nombre, se acepta la clave de código.
    return !docF && !docE && !pacF && !pacE;
}

// Columnas de la tabla que el archivo realmente trae (según sus encabezados y el mapeo).
// Así una reimportación parcial no borra columnas que el archivo nuevo no incluye.
function camposDisponiblesEnArchivo(filas, mapeo) {
    const columnas = new Set(Object.keys((filas && filas[0]) || {}));
    const disponibles = new Set();
    for (const campo of COLUMNAS_BD) {
        let nombres;
        if (!mapeo) {
            nombres = COLUMNAS_ARCHIVO[campo] || [campo];
        } else if (Object.prototype.hasOwnProperty.call(mapeo, campo)) {
            nombres = mapeo[campo] ? [mapeo[campo]] : [];
        } else {
            const alias = COLUMNAS_ARCHIVO[campo] || [campo];
            const aliasEnMapeo = alias.filter(a => Object.prototype.hasOwnProperty.call(mapeo, a));
            nombres = aliasEnMapeo.length ? aliasEnMapeo.map(a => mapeo[a]).filter(Boolean) : alias;
        }
        if (nombres.some(n => columnas.has(n))) disponibles.add(campo);
    }
    // "atendido" también se deriva de hubo_atencion_medica al construir las filas.
    if (disponibles.has('hubo_atencion_medica')) disponibles.add('atendido');
    return disponibles;
}

function tipoColumnaBD(c) {
    return (c === 'numero' || c === 'id' || c === 'matriz_id') ? 'integer'
        : c === 'atendido' ? 'boolean'
        : c.startsWith('fecha_') ? 'timestamp'
        : 'text';
}

const ETIQUETAS_CAMPOS = {
    numero: 'Número', turno: 'Turno', paciente: 'Paciente', prioridad: 'Prioridad (color Manchester)',
    color_letras: 'Color Manchester (color_letras)',
    estado: 'Estado', estado_registro: 'Estado del registro',
    atendido: 'Atendido', fecha_turno: 'Fecha del turno', fecha_llamado: 'Fecha de llamado',
    fecha_sig_vitales: 'Fecha de signos vitales', fecha_signos_vitales: 'Fecha de signos vitales',
    fecha_triage: 'Fecha de triage',
    resp_sig_vitales: 'Responsable de signos vitales', responsable_sig_vitales: 'Responsable de signos vitales',
    resp_triage: 'Responsable de triage', responsable_atencion_triage: 'Responsable de triage',
    medico_responsable: 'Médico responsable', consultorio: 'Consultorio', observacion_estado: 'Observación del estado',
    resultado_observacion: 'Resultado / observación',
    unidad_salud: 'Unidad de salud', unicodigo: 'Unicódigo', documento_turno: 'Documento del paciente', categoria_turno: 'Categoría del turno',
    hubo_toma_signos_vitales: 'Hubo toma de signos vitales', hubo_atencion_medica: 'Hubo atención médica',
    edad: 'Edad del paciente (años)', fecha_nacimiento: 'Fecha de nacimiento'
};

// Lee el emparejamiento que envía el modal (JSON en req.body.mapeo). null si no viene o es inválido.
function leerMapeo(req) {
    try {
        if (req.body && typeof req.body.mapeo === 'string' && req.body.mapeo.trim()) {
            const parsed = JSON.parse(req.body.mapeo);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        }
    } catch { /* mapeo inválido: usar los nombres conocidos */ }
    return null;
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

        // 2) Emparejamiento manual (si lo hay) y validación de plantilla CON ese emparejamiento
        const mapeo = leerMapeo(req);
        const plantilla = validarPlantilla(Object.keys(filas[0]), mapeo);
        if (!plantilla.ok) {
            return res.status(400).json({
                success: false,
                error: 'Faltan columnas obligatorias: ' + plantilla.faltantes.map(c => ETIQUETAS_CAMPOS[c] || c).join(', ')
            });
        }

        // 3) Construir filas para la base de datos
        const filasBD = construirFilasBD(filas, mapeo);
        if (filasBD.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'No se reconoció ninguna fila válida. Revisa los nombres de las columnas.',
                columnas: Object.keys(filas[0]),
                filasLeidas: filas.length
            });
        }

        // 4) Duplicados solo dentro del mismo archivo.
        //    Se usa la misma clave que la firma (incluye paciente) para no descartar filas distintas
        //    que comparten número/turno/fecha o vienen con esos campos vacíos.
        const vistos = new Set();
        const entrantes = [];
        let duplicados = 0;
        for (const f of filasBD) {
            const k = claveContenido(f);
            if (vistos.has(k)) { duplicados++; continue; }
            vistos.add(k);
            entrantes.push(f);
        }
        const firma = firmaMatriz(entrantes);
        const camposArchivo = camposDisponiblesEnArchivo(filas, mapeo);
        const camposLista = COLUMNAS_BD.filter(c => camposArchivo.has(c));

        client = await pool.connect();
        await client.query('BEGIN');
        // Una importación a la vez: evita ids repetidos (MAX+1) y carreras entre subidas iguales.
        await client.query('SELECT pg_advisory_xact_lock(7001)');

        // Matriz destino: la última del hospital (si existe). Las filas nuevas se agregan
        // a ella y las existentes se actualizan en su lugar, sin duplicarse.
        const { rows: destinos } = await client.query(
            `SELECT m.id, m.nombre_archivo, m.fecha_subida
             FROM esq_emergencia.matrices m
             JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
             WHERE m.hospital_id = $1 AND h.tipo = 'MSP'
             ORDER BY m.id DESC
             LIMIT 1`, [hospitalId]
        );
        const matrizDestino = destinos[0] || null;

        // Filas ya guardadas del hospital, con las fechas en el mismo formato canónico
        // que produce la importación.
        const selectExistentes = ['r.id', 'r.matriz_id', ...COLUMNAS_BD.map(c =>
            c.startsWith('fecha_')
                ? `to_char(r.${c}, 'YYYY-MM-DD HH24:MI:SS') AS ${c}`
                : `r.${c}`)];
        const { rows: existentes } = await client.query(
            `SELECT ${selectExistentes.join(', ')}
             FROM esq_emergencia.reporte_emergencia r
             JOIN esq_emergencia.matrices m ON m.id = r.matriz_id
             JOIN esq_emergencia.hospitales h ON h.id = m.hospital_id
             WHERE m.hospital_id = $1 AND h.tipo = 'MSP'
             ORDER BY r.id`, [hospitalId]
        );

        // Mapas de identidad de las filas existentes.
        const mapaNatural = new Map();
        const mapaCodigo = new Map();
        const agregarIndice = (mapa, clave, indice) => {
            if (!mapa.has(clave)) mapa.set(clave, []);
            mapa.get(clave).push(indice);
        };
        existentes.forEach((r, idx) => {
            r._usado = false;
            const claves = clavesIdentidadFila(r);
            claves.naturales.forEach(k => agregarIndice(mapaNatural, k, idx));
            claves.codigo.forEach(k => agregarIndice(mapaCodigo, k, idx));
        });
        const indicesEnMapa = (mapa, claves) => {
            const salida = [];
            const vistosIdx = new Set();
            for (const k of claves) {
                for (const idx of (mapa.get(k) || [])) {
                    if (!vistosIdx.has(idx)) { vistosIdx.add(idx); salida.push(idx); }
                }
            }
            return salida;
        };
        const candidatosNaturales = (f) => indicesEnMapa(mapaNatural, clavesIdentidadFila(f).naturales);
        const candidatosCodigo = (f) => indicesEnMapa(mapaCodigo, clavesIdentidadFila(f).codigo)
            .filter(idx => compatiblePorPaciente(f, existentes[idx]));

        let insertados = 0;
        let actualizados = 0;
        let sinCambios = 0;
        const inserciones = [];
        const actualizaciones = [];
        const pendientes = [];

        // Primera pasada: detectar filas idénticas a las ya guardadas (sin cambios).
        for (const f of entrantes) {
            const nat = candidatosNaturales(f);
            let elegido = -1;
            for (const idx of nat) {
                if (!existentes[idx]._usado && filaCoincide(f, existentes[idx], camposLista)) {
                    elegido = idx;
                    break;
                }
            }
            if (elegido < 0 && nat.length === 0) {
                for (const idx of candidatosCodigo(f)) {
                    if (!existentes[idx]._usado && filaCoincide(f, existentes[idx], camposLista)) {
                        elegido = idx;
                        break;
                    }
                }
            }
            if (elegido >= 0) {
                existentes[elegido]._usado = true;
                sinCambios++;
            } else {
                pendientes.push(f);
            }
        }

        // Segunda pasada: actualizar la fila existente que corresponde o marcar para insertar.
        for (const f of pendientes) {
            const nat = candidatosNaturales(f);
            const candidatos = nat.length > 0 ? nat : candidatosCodigo(f);
            const libres = candidatos.filter(idx => !existentes[idx]._usado);
            if (libres.length === 0) {
                inserciones.push(f);
                continue;
            }
            let mejor = libres[0];
            let mejorCoincidencias = -1;
            for (const idx of libres) {
                const coinc = contarCoincidencias(f, existentes[idx], camposLista);
                if (coinc > mejorCoincidencias) {
                    mejorCoincidencias = coinc;
                    mejor = idx;
                }
            }
            existentes[mejor]._usado = true;
            actualizaciones.push({ id: existentes[mejor].id, fila: f });
            actualizados++;
        }
        insertados = inserciones.length;

        // Si todo el archivo ya existe y no cambió nada, no se crea ni modifica nada.
        if (entrantes.length > 0 && sinCambios === entrantes.length) {
            await client.query('ROLLBACK');
            const prev = matrizDestino || { id: null, nombre_archivo: req.file.originalname, fecha_subida: new Date() };
            const fecha = new Date(prev.fecha_subida).toLocaleString('es-EC');
            return res.status(409).json({
                success: false,
                duplicada: true,
                matrizId: prev.id,
                sin_cambios: sinCambios,
                error: `Estos mismos datos ya existen para ${hospital.nombre} (matriz #${prev.id}, ${prev.nombre_archivo}, ${fecha}). No se volvieron a cargar.`
            });
        }

        // 5) Registro de la matriz y actualización/inserción atómica de las filas.
        const nombreArchivo = req.file.originalname;
        const totalDataset = existentes.length + insertados;
        let matrizId;
        if (matrizDestino) {
            matrizId = matrizDestino.id;
            await client.query(
                `UPDATE esq_emergencia.matrices
                 SET nombre_archivo = $1, validada = TRUE, total_filas = $2,
                     firma = $3, fecha_subida = NOW()
                 WHERE id = $4`,
                [nombreArchivo, totalDataset, firma, matrizId]
            );
        } else {
            const { rows: [{ id }] } = await client.query(
                `INSERT INTO esq_emergencia.matrices (nombre_archivo, validada, total_filas, firma, hospital_id, fecha_subida)
                 VALUES ($1, TRUE, $2, $3, $4, NOW()) RETURNING id`,
                [nombreArchivo, totalDataset, firma, hospitalId]
            );
            matrizId = id;
        }

        // Actualizar solo las filas que cambiaron, conservando su id y su matriz.
        const LOTE_UPD = 1000;
        if (actualizaciones.length > 0) {
            const columnasUpd = camposLista;
            const castCols = columnasUpd.map((c, i) => `$${i + 2}::${tipoColumnaBD(c)}[]`).join(', ');
            const sqlUpdate = `UPDATE esq_emergencia.reporte_emergencia r
                SET ${columnasUpd.map(c => `${c} = v.${c}`).join(', ')}
                FROM unnest($1::integer[], ${castCols}) AS v(id, ${columnasUpd.join(', ')})
                WHERE r.id = v.id`;
            for (let i = 0; i < actualizaciones.length; i += LOTE_UPD) {
                const lote = actualizaciones.slice(i, i + LOTE_UPD);
                const params = [lote.map(x => x.id), ...columnasUpd.map(c => lote.map(x => x.fila[c]))];
                await client.query(sqlUpdate, params);
            }
        }

        // Insertar solo las filas nuevas, en bloques con unnest.
        if (insertados > 0) {
            // Los ids continúan desde el mayor existente (no se reinician)
            const { rows: [{ max }] } = await client.query(`SELECT COALESCE(MAX(id), 0) AS max FROM esq_emergencia.reporte_emergencia`);
            let siguienteId = Number(max);
            inserciones.forEach(f => { f.id = ++siguienteId; f.matriz_id = matrizId; });

            const LOTE = 2000;
            const COLS_CON_ID = ['id', 'matriz_id', ...COLUMNAS_BD];
            const selectColumnas = COLS_CON_ID.map((c, i) => `$${i + 1}::${tipoColumnaBD(c)}[]`).join(', ');
            const sqlInsert = `INSERT INTO esq_emergencia.reporte_emergencia (${COLS_CON_ID.join(', ')})
                SELECT * FROM unnest(${selectColumnas})`;
            for (let i = 0; i < inserciones.length; i += LOTE) {
                const lote = inserciones.slice(i, i + LOTE);
                const columnas = COLS_CON_ID.map(c => lote.map(f => f[c]));
                await client.query(sqlInsert, columnas);
            }
            // La importación asigna ids explícitos (MAX+1): la secuencia debe quedar por delante
            // para que un INSERT futuro sin id no choque con la PK.
            await client.query(
                `SELECT setval('esq_emergencia.reporte_emergencia_id_seq',
                    GREATEST($1::bigint, (SELECT last_value FROM esq_emergencia.reporte_emergencia_id_seq), 1),
                    true)`,
                [siguienteId]
            );
        }
        await client.query('COMMIT');

        const partes = [];
        if (insertados > 0) partes.push(`${insertados} nuevo(s)`);
        if (actualizados > 0) partes.push(`${actualizados} actualizado(s)`);
        if (sinCambios > 0) partes.push(`${sinCambios} sin cambios`);
        if (duplicados > 0) partes.push(`${duplicados} repetido(s) en el archivo`);
        const resumen = partes.join(', ');

        // 6) Notificar a todas las pantallas que la matriz se actualizó
        emitirEvento('matriz:actualizada', {
            insertados,
            actualizados,
            sin_cambios: sinCambios,
            duplicados,
            totalArchivo: filas.length,
            archivo: req.file.originalname,
            matrizId,
            hospitalId,
            hospital: hospital.nombre,
            fecha: new Date().toISOString()
        });

        res.json({
            success: true,
            mensaje: `Matriz #${matrizId} para ${hospital.nombre}: ${resumen}. Los registros existentes no se duplicaron.`,
            insertados,
            actualizados,
            sin_cambios: sinCambios,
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
// Compatibilidad con la plantilla anterior: si el archivo trae el nombre interno del sistema
// (prioridad, estado, fecha_sig_vitales...), se sugiere para el encabezado equivalente del documento.
function sugerirColumnaDoc(docCol, columnas) {
    const disponibles = new Set(columnas);
    if (disponibles.has(docCol)) return docCol;
    for (const [campo, alias] of Object.entries(COLUMNAS_ARCHIVO)) {
        if (!alias.includes(docCol)) continue;
        const candidato = [campo, ...alias].find(a => a !== docCol && disponibles.has(a));
        if (candidato) return candidato;
    }
    return '';
}

// Ya NO rechaza archivos con columnas faltantes: devuelve el análisis con una advertencia para que
// el modal permita emparejar manualmente. La validación definitiva ocurre en /importar.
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
        const muestra = {};
        columnas.forEach(c => {
            const fila = filas.find(r => !esNulo(r[c]));
            muestra[c] = fila ? String(fila[c]).slice(0, 40) : '';
        });
        // El modal muestra los 77 encabezados del documento del hospital, en su orden.
        const campos = COLUMNAS_DOCUMENTO.map(campo => ({
            campo,
            etiqueta: ETIQUETAS_CAMPOS[campo] || campo.replace(/_/g, ' '),
            requerido: CAMPOS_REQUERIDOS_DOC.has(campo)
                && !(campo === 'hubo_atencion_medica' && columnas.includes('atendido')),
            sugerida: sugerirColumnaDoc(campo, columnas)
        }));
        res.json({
            success: true,
            archivo: req.file.originalname,
            totalFilas: filas.length,
            columnas,
            muestra,
            campos,
            plantillaCompleta: plantilla.ok,
            advertencia: plantilla.ok ? null : MENSAJE_PLANTILLA,
            faltantes: plantilla.faltantes,
            sobrantes: plantilla.sobrantes
        });
    } catch (error) {
        console.error('Error analizando matriz:', error);
        res.status(500).json({ success: false, error: 'No se pudo leer el archivo: ' + error.message });
    } finally {
        if (ruta && fs.existsSync(ruta)) { try { fs.unlinkSync(ruta); } catch { /* ignorar */ } }
    }
});

// ---- Plantilla descargable con las columnas que acepta la importación ----
const AYUDA_CAMPOS = {
    numero: 'Número del turno (entero)',
    turno: 'Código del turno',
    paciente: 'Nombre del paciente',
    prioridad: 'Color Manchester: ROJO, NARANJA, AMARILLO, VERDE o AZUL',
    color_letras: 'Color Manchester: ROJO, NARANJA, AMARILLO, VERDE o AZUL',
    estado: 'pendiente, llamado, en_triage, pendiente_medico, en_atencion_medica, finalizado, no_asiste o cancelado (vacío = pendiente)',
    estado_registro: 'CON SIGNOS Y ATENCION MEDICA REGISTRADOS / CON SIGNOS, SIN ATENCION MEDICA REGISTRADA / SIN SIGNOS NI ATENCION MEDICA REGISTRADOS',
    atendido: 'true o false',
    hubo_toma_signos_vitales: 'SI o NO',
    hubo_atencion_medica: 'SI o NO (define si el paciente fue atendido)',
    responsable_sig_vitales: 'Nombre de quien tomó los signos vitales',
    responsable_atencion_triage: 'Nombre de quien hizo el triage',
    resultado_observacion: 'Observación o resultado del estado',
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
    responsable_llamado_signos_2: 'Quien hizo el 2.º llamado a signos vitales (opcional)',
    edad: 'Edad del paciente en años (opcional). Ejemplo: 45',
    fecha_nacimiento: 'Fecha de nacimiento (opcional): AAAA-MM-DD. Si no hay edad, se calcula la edad a la fecha del turno'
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
            return res.send('\uFEFF' + COLUMNAS_DOCUMENTO.join(';') + '\r\n');
        }
        const FILAS = 1000;
        const hoja = XLSX.utils.aoa_to_sheet([COLUMNAS_DOCUMENTO]);
        // Fechas y tiempos en formato texto, para que Excel no los reinterprete (p. ej. cambiar día/mes)
        COLUMNAS_DOCUMENTO.forEach((c, i) => {
            if (c.startsWith('fecha_') || c.startsWith('tiempo_')) {
                for (let r = 1; r <= FILAS; r++) hoja[XLSX.utils.encode_cell({ r, c: i })] = { t: 's', v: '', z: '@' };
            }
        });
        hoja['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: FILAS, c: COLUMNAS_DOCUMENTO.length - 1 } });
        hoja['!cols'] = COLUMNAS_DOCUMENTO.map(c => ({ wch: Math.max(c.length + 2, 16) }));

        const ayuda = [['Campo', 'Obligatorio', 'Qué debe contener']]
            .concat(COLUMNAS_DOCUMENTO.map(c => [c, CAMPOS_REQUERIDOS_DOC.has(c) ? 'Sí' : 'No', textoAyuda(c)]));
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

// Última matriz subida (metadatos + validada)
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
            WHERE h.tipo = 'MSP' ${hospitalId ? 'AND m.hospital_id = $1' : ''}
        `, hospitalId ? [hospitalId] : []);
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
// Vista de red: un registro por hospital MSP. Suma todas las matrices distintas
// subidas al hospital y nunca mezcla datos entre hospitales.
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
            ),
            mediana AS (
                -- Mediana (en segundos) del tiempo de espera turno -> signos vitales, por hospital.
                -- sqlIntervalo devuelve NULL para valores inválidos y PERCENTILE_CONT los ignora.
                SELECT a.hospital_id,
                       PERCENTILE_CONT(0.5) WITHIN GROUP (
                           ORDER BY EXTRACT(EPOCH FROM ${sqlIntervalo('r.tiempo_espera_turno_signos')})
                       ) AS espera_signos_mediana_seconds
                FROM acumuladas a
                JOIN esq_emergencia.reporte_emergencia r ON r.matriz_id = a.id
                GROUP BY a.hospital_id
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
                   COUNT(r.id) FILTER (WHERE UPPER(BTRIM(COALESCE(r.prioridad, ''))) IN ('ROJO','P1','1','P1-RESUCITACION','P1-RESUCITACIÓN'))::int AS criticos_p1,
                   COUNT(r.id) FILTER (WHERE r.categoria_turno = 'Emergencia-Triaje-Grupo-Prioritario')::int AS atenciones_grupo_prioritario,
                   COALESCE(AVG(EXTRACT(EPOCH FROM ${sqlIntervalo('r.tiempo_total_turno_triage')})) / 60, 0) AS avg_total_triage,
                   COALESCE(ind.camas_totales, 0)::int AS camas_totales,
                   COALESCE(ind.camas_ocupadas, 0)::int AS camas_ocupadas,
                   COALESCE(ind.medicos, 0)::int AS medicos,
                   COALESCE(ind.especialidades, 0)::int AS especialidades,
                   md.espera_signos_mediana_seconds,
                   (SELECT COUNT(*)::int FROM esq_emergencia.matrices m2 WHERE m2.hospital_id = h.id) AS matrices_subidas
            FROM esq_emergencia.hospitales h
            JOIN esq_emergencia.provincias p ON p.id = h.provincia_id
            JOIN acumuladas a ON a.hospital_id = h.id
            LEFT JOIN esq_emergencia.reporte_emergencia r ON r.matriz_id = a.id
            LEFT JOIN ultima u ON u.hospital_id = h.id
            LEFT JOIN mediana md ON md.hospital_id = h.id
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
                     ind.camas_totales, ind.camas_ocupadas, ind.medicos, ind.especialidades,
                     md.espera_signos_mediana_seconds
            ORDER BY p.nombre, h.nombre
        `);

        // Sparkline de demanda horaria acumulada (todas las matrices MSP de cada hospital).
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
                // Activos = los que siguen en el flujo (excluye finalizados, no asistieron y cancelados)
                pacientes_activos: suma('pendientes'),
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

// Ruta catch-all (sintaxis de Express 5; en Express 4 usar '*').
app.get('/{*path}', (req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ success: false, error: 'API endpoint no encontrado' });
    }
    if (req.path.startsWith('/frontend/')) {
        return res.status(404).json({ success: false, error: 'Recurso frontend no encontrado' });
    }
    res.sendFile(path.join(__dirname, '..', 'frontend', 'menu', 'menu.html'));
});

// Crea en la tabla las columnas extra que falten. Es seguro repetirlo: solo agrega lo que no existe.
async function asegurarColumnasExtra() {
    const defs = Object.keys(COLUMNAS_EXTRA).map(c =>
        `ADD COLUMN IF NOT EXISTS ${c} ${c.startsWith('fecha_') ? 'timestamp without time zone' : 'character varying'}`);
    // unicodigo es un campo base de COLUMNAS_BD (no está en EXTRA); se asegura aquí para que el INSERT no falle.
    defs.push('ADD COLUMN IF NOT EXISTS unicodigo character varying');
    await pool.query(`ALTER TABLE esq_emergencia.reporte_emergencia ${defs.join(', ')}`);
    console.log(`Columnas extra de la matriz verificadas (${defs.length})`);
}

// Espera a que el esquema esté listo antes de aceptar peticiones.
// Si falla, el servidor NO inicia (mejor caerse que correr con el esquema roto).
(async () => {
    try {
        await crearTablaMatrices();
        await crearTablasHospitales();
        await asegurarEsquemaAcumulativo();
        await asegurarColumnasExtra();
        // La importación inserta ids explícitos: la secuencia nunca debe quedar por detrás.
        await pool.query(`
            SELECT setval('esq_emergencia.reporte_emergencia_id_seq',
                GREATEST(
                    COALESCE((SELECT MAX(id) FROM esq_emergencia.reporte_emergencia), 1),
                    (SELECT last_value FROM esq_emergencia.reporte_emergencia_id_seq),
                    1
                ), true)`);
        console.log('Esquema de matrices verificado');
    } catch (error) {
        console.error('No se pudo preparar el esquema de matrices:', error);
        process.exit(1);
    }
    const PUERTO = Number(process.env.PORT) || 3000;
    server.listen(PUERTO, () => {
        console.log(`Servidor iniciado en puerto ${PUERTO}`);
    });
})();