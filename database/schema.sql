-- ============================================================
-- HEP Dashboard - Hospital de Especialidades Portoviejo
-- Esquema de base de datos (Supabase / PostgreSQL)
-- Esquema: esq_emergencia
-- Actualizado: 2026-12-17
-- Incluye: reporte_emergencia (con matriz_id y columnas de la
-- matriz del hospital), matrices, catálogo de hospitales, datos
-- administrativos e índices.
-- ============================================================

CREATE SCHEMA IF NOT EXISTS esq_emergencia;

-- ------------------------------------------------------------
-- Secuencia para la columna id (reporte_emergencia)
-- ------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS esq_emergencia.reporte_emergencia_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

-- ------------------------------------------------------------
-- Tabla principal: reporte_emergencia
-- Tabla de turnos y atencion de pacientes del area de emergencia
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS esq_emergencia.reporte_emergencia (
    id                             integer NOT NULL DEFAULT nextval('esq_emergencia.reporte_emergencia_id_seq'::regclass) PRIMARY KEY,
    numero                         integer,
    fecha_turno                    timestamp without time zone,
    fecha_llamado                  timestamp without time zone,
    fecha_sig_vitales              timestamp without time zone,
    resp_sig_vitales               character varying(200),
    fecha_triage                   timestamp without time zone,
    resp_triage                    character varying(200),
    turno                          character varying(20),
    paciente                       character varying(200),
    fecha_ing_observacion          timestamp without time zone,
    fecha_soli_hosp                timestamp without time zone,
    fecha_ing_hospitalizacion      timestamp without time zone,
    tiempo_espera_turno_signos     character varying(20),
    tiempo_duracion_signos_vitales character varying(20),
    tiempo_espera_signos_triage    character varying(20),
    tiempo_duracion_triage         character varying(20),
    tiempo_total_turno_triage      character varying(20),
    prioridad                      character varying(20),
    atendido                       boolean DEFAULT false,
    estado                         character varying(30) DEFAULT 'pendiente'::character varying,
    fecha_inicio_triage            timestamp without time zone,
    fecha_fin_triage               timestamp without time zone,
    fecha_inicio_atencion_medica   timestamp without time zone,
    fecha_fin_atencion_medica      timestamp without time zone,
    medico_responsable             character varying(150),
    consultorio                    character varying(50),
    observacion_estado             text,
    -- Acumulación de matrices
    matriz_id                      integer,
    activo                         boolean NOT NULL DEFAULT true,
    id_carga                       integer,
    -- Columnas de la matriz del hospital (opcionales al importar)
    unidad_salud                   character varying,
    unicodigo                      character varying,
    id_turno_diario                character varying,
    id_triage                      character varying,
    id_secuencial                  character varying,
    documento_turno                character varying,
    categoria_turno                character varying,
    color_letras                   character varying,
    fecha_ultimo_llamado_signos    timestamp without time zone,
    consultorio_ultimo_llamado_signos character varying,
    area_ultimo_llamado_signos     character varying,
    fecha_llamado_signos_1         timestamp without time zone,
    consultorio_llamado_signos_1   character varying,
    area_llamado_signos_1          character varying,
    responsable_llamado_signos_1   character varying,
    fecha_llamado_signos_2         timestamp without time zone,
    consultorio_llamado_signos_2   character varying,
    area_llamado_signos_2          character varying,
    responsable_llamado_signos_2   character varying,
    fecha_llamado_signos_3         timestamp without time zone,
    consultorio_llamado_signos_3   character varying,
    area_llamado_signos_3          character varying,
    responsable_llamado_signos_3   character varying,
    fecha_signos_vitales           timestamp without time zone,
    responsable_sig_vitales        character varying,
    fecha_llamado_medico_1         timestamp without time zone,
    consultorio_llamado_medico_1   character varying,
    area_llamado_medico_1          character varying,
    responsable_llamado_medico_1   character varying,
    fecha_llamado_medico_2         timestamp without time zone,
    consultorio_llamado_medico_2   character varying,
    area_llamado_medico_2          character varying,
    responsable_llamado_medico_2   character varying,
    fecha_llamado_medico_3         timestamp without time zone,
    consultorio_llamado_medico_3   character varying,
    area_llamado_medico_3          character varying,
    responsable_llamado_medico_3   character varying,
    fecha_primer_llamado_medico    timestamp without time zone,
    fecha_ultimo_llamado_medico    timestamp without time zone,
    consultorio_ultimo_llamado_medico character varying,
    area_ultimo_llamado_medico     character varying,
    responsable_atencion_triage    character varying,
    hubo_toma_signos_vitales       character varying,
    hubo_atencion_medica           character varying,
    estado_registro                character varying,
    hora_triage                    character varying,
    anio_triage                    character varying,
    mes_triage                     character varying,
    fecha_atencion                 timestamp without time zone,
    hora_atencion                  character varying,
    tiempo_espera_turnos_a_signos  character varying,
    tiempo_espera_signos_a_llamado_triage character varying,
    tiempo_total_turno_a_triage    character varying,
    cantidad_llamados_signos       character varying,
    cantidad_llamados_medico       character varying,
    transferido                    character varying,
    hospital_destino_transferencia character varying,
    fecha_ingreso_observacion      timestamp without time zone,
    fecha_alta_medica              timestamp without time zone,
    hubo_ingreso_observacion       character varying,
    hubo_alta_medica               character varying,
    fecha_solicitud_hospitalizacion timestamp without time zone,
    fecha_ultima_solicitud_hospitalizacion timestamp without time zone,
    hubo_solicitud_internacion     character varying,
    cantidad_solicitudes_hospitalizacion character varying,
    estado_ultima_solicitud_cama   character varying,
    id_servicio_origen_ultima_solicitud character varying,
    id_servicio_destino_ultima_solicitud character varying,
    resultado_observacion          character varying,
    -- Fecha de nacimiento del paciente (opcional), usada para calcular la edad
    fecha_nacimiento               timestamp without time zone
);

-- Si la tabla ya existía de una versión anterior, agrega las columnas nuevas.
-- (El servidor también las crea automáticamente al iniciar.)
ALTER TABLE esq_emergencia.reporte_emergencia
    ADD COLUMN IF NOT EXISTS matriz_id integer,
    ADD COLUMN IF NOT EXISTS activo boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS id_carga integer,
    ADD COLUMN IF NOT EXISTS unidad_salud character varying,
    ADD COLUMN IF NOT EXISTS unicodigo character varying,
    ADD COLUMN IF NOT EXISTS id_turno_diario character varying,
    ADD COLUMN IF NOT EXISTS id_triage character varying,
    ADD COLUMN IF NOT EXISTS id_secuencial character varying,
    ADD COLUMN IF NOT EXISTS documento_turno character varying,
    ADD COLUMN IF NOT EXISTS categoria_turno character varying,
    ADD COLUMN IF NOT EXISTS color_letras character varying,
    ADD COLUMN IF NOT EXISTS fecha_ultimo_llamado_signos timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_ultimo_llamado_signos character varying,
    ADD COLUMN IF NOT EXISTS area_ultimo_llamado_signos character varying,
    ADD COLUMN IF NOT EXISTS fecha_llamado_signos_1 timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_llamado_signos_1 character varying,
    ADD COLUMN IF NOT EXISTS area_llamado_signos_1 character varying,
    ADD COLUMN IF NOT EXISTS responsable_llamado_signos_1 character varying,
    ADD COLUMN IF NOT EXISTS fecha_llamado_signos_2 timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_llamado_signos_2 character varying,
    ADD COLUMN IF NOT EXISTS area_llamado_signos_2 character varying,
    ADD COLUMN IF NOT EXISTS responsable_llamado_signos_2 character varying,
    ADD COLUMN IF NOT EXISTS fecha_llamado_signos_3 timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_llamado_signos_3 character varying,
    ADD COLUMN IF NOT EXISTS area_llamado_signos_3 character varying,
    ADD COLUMN IF NOT EXISTS responsable_llamado_signos_3 character varying,
    ADD COLUMN IF NOT EXISTS fecha_signos_vitales timestamp without time zone,
    ADD COLUMN IF NOT EXISTS responsable_sig_vitales character varying,
    ADD COLUMN IF NOT EXISTS fecha_llamado_medico_1 timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_llamado_medico_1 character varying,
    ADD COLUMN IF NOT EXISTS area_llamado_medico_1 character varying,
    ADD COLUMN IF NOT EXISTS responsable_llamado_medico_1 character varying,
    ADD COLUMN IF NOT EXISTS fecha_llamado_medico_2 timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_llamado_medico_2 character varying,
    ADD COLUMN IF NOT EXISTS area_llamado_medico_2 character varying,
    ADD COLUMN IF NOT EXISTS responsable_llamado_medico_2 character varying,
    ADD COLUMN IF NOT EXISTS fecha_llamado_medico_3 timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_llamado_medico_3 character varying,
    ADD COLUMN IF NOT EXISTS area_llamado_medico_3 character varying,
    ADD COLUMN IF NOT EXISTS responsable_llamado_medico_3 character varying,
    ADD COLUMN IF NOT EXISTS fecha_primer_llamado_medico timestamp without time zone,
    ADD COLUMN IF NOT EXISTS fecha_ultimo_llamado_medico timestamp without time zone,
    ADD COLUMN IF NOT EXISTS consultorio_ultimo_llamado_medico character varying,
    ADD COLUMN IF NOT EXISTS area_ultimo_llamado_medico character varying,
    ADD COLUMN IF NOT EXISTS responsable_atencion_triage character varying,
    ADD COLUMN IF NOT EXISTS hubo_toma_signos_vitales character varying,
    ADD COLUMN IF NOT EXISTS hubo_atencion_medica character varying,
    ADD COLUMN IF NOT EXISTS estado_registro character varying,
    ADD COLUMN IF NOT EXISTS hora_triage character varying,
    ADD COLUMN IF NOT EXISTS anio_triage character varying,
    ADD COLUMN IF NOT EXISTS mes_triage character varying,
    ADD COLUMN IF NOT EXISTS fecha_atencion timestamp without time zone,
    ADD COLUMN IF NOT EXISTS hora_atencion character varying,
    ADD COLUMN IF NOT EXISTS tiempo_espera_turnos_a_signos character varying,
    ADD COLUMN IF NOT EXISTS tiempo_espera_signos_a_llamado_triage character varying,
    ADD COLUMN IF NOT EXISTS tiempo_total_turno_a_triage character varying,
    ADD COLUMN IF NOT EXISTS cantidad_llamados_signos character varying,
    ADD COLUMN IF NOT EXISTS cantidad_llamados_medico character varying,
    ADD COLUMN IF NOT EXISTS transferido character varying,
    ADD COLUMN IF NOT EXISTS hospital_destino_transferencia character varying,
    ADD COLUMN IF NOT EXISTS fecha_ingreso_observacion timestamp without time zone,
    ADD COLUMN IF NOT EXISTS fecha_alta_medica timestamp without time zone,
    ADD COLUMN IF NOT EXISTS hubo_ingreso_observacion character varying,
    ADD COLUMN IF NOT EXISTS hubo_alta_medica character varying,
    ADD COLUMN IF NOT EXISTS fecha_solicitud_hospitalizacion timestamp without time zone,
    ADD COLUMN IF NOT EXISTS fecha_ultima_solicitud_hospitalizacion timestamp without time zone,
    ADD COLUMN IF NOT EXISTS hubo_solicitud_internacion character varying,
    ADD COLUMN IF NOT EXISTS cantidad_solicitudes_hospitalizacion character varying,
    ADD COLUMN IF NOT EXISTS estado_ultima_solicitud_cama character varying,
    ADD COLUMN IF NOT EXISTS id_servicio_origen_ultima_solicitud character varying,
    ADD COLUMN IF NOT EXISTS id_servicio_destino_ultima_solicitud character varying,
    ADD COLUMN IF NOT EXISTS resultado_observacion character varying,
    ADD COLUMN IF NOT EXISTS fecha_nacimiento timestamp without time zone;

-- La edad se calcula a partir de fecha_nacimiento; se elimina la antigua columna edad.
ALTER TABLE esq_emergencia.reporte_emergencia DROP COLUMN IF EXISTS edad;

-- ------------------------------------------------------------
-- Restriccion de estados validos del turno
-- ------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'chk_reporte_emergencia_estado'
          AND conrelid = 'esq_emergencia.reporte_emergencia'::regclass
    ) THEN
        ALTER TABLE ONLY esq_emergencia.reporte_emergencia
            ADD CONSTRAINT chk_reporte_emergencia_estado
            CHECK (((estado)::text = ANY ((ARRAY[
                'pendiente'::character varying,
                'llamado'::character varying,
                'en_triage'::character varying,
                'pendiente_medico'::character varying,
                'en_atencion_medica'::character varying,
                'finalizado'::character varying,
                'no_asiste'::character varying,
                'cancelado'::character varying
            ])::text[])));
    END IF;
END $$;

-- ------------------------------------------------------------
-- Catálogo de provincias y hospitales
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS esq_emergencia.provincias (
    id     SERIAL PRIMARY KEY,
    nombre VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS esq_emergencia.hospitales (
    id           SERIAL PRIMARY KEY,
    provincia_id INTEGER NOT NULL REFERENCES esq_emergencia.provincias(id),
    nombre       VARCHAR(200) NOT NULL,
    ciudad       VARCHAR(120),
    tipo         VARCHAR(20) DEFAULT 'MSP',
    nivel        VARCHAR(10),
    activo       BOOLEAN DEFAULT TRUE,
    UNIQUE (provincia_id, nombre)
);

-- ------------------------------------------------------------
-- Control de matrices subidas (cada archivo importado)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS esq_emergencia.matrices (
    id             SERIAL PRIMARY KEY,
    nombre_archivo VARCHAR(255) NOT NULL,
    fecha_subida   TIMESTAMP DEFAULT NOW(),
    validada       BOOLEAN DEFAULT FALSE,
    total_filas    INTEGER DEFAULT 0,
    firma          VARCHAR(64),
    hospital_id    INTEGER REFERENCES esq_emergencia.hospitales(id)
);

CREATE INDEX IF NOT EXISTS idx_matrices_hospital ON esq_emergencia.matrices (hospital_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_matrices_hospital_firma ON esq_emergencia.matrices (hospital_id, firma);
CREATE INDEX IF NOT EXISTS idx_matrices_firma ON esq_emergencia.matrices (firma);

-- ------------------------------------------------------------
-- Integridad de reporte_emergencia: PK, FK a matrices y secuencia
-- (idempotente para bases creadas antes de estas restricciones)
-- ------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'reporte_emergencia_pkey'
          AND conrelid = 'esq_emergencia.reporte_emergencia'::regclass
    ) THEN
        ALTER TABLE esq_emergencia.reporte_emergencia
            ADD CONSTRAINT reporte_emergencia_pkey PRIMARY KEY (id);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'reporte_emergencia_matriz_id_fkey'
          AND conrelid = 'esq_emergencia.reporte_emergencia'::regclass
    ) THEN
        ALTER TABLE esq_emergencia.reporte_emergencia
            ADD CONSTRAINT reporte_emergencia_matriz_id_fkey
            FOREIGN KEY (matriz_id) REFERENCES esq_emergencia.matrices(id);
    END IF;
END $$;

-- La importación inserta ids explícitos (MAX+1): la secuencia debe quedar por delante.
SELECT setval(
    'esq_emergencia.reporte_emergencia_id_seq',
    COALESCE((SELECT MAX(id) FROM esq_emergencia.reporte_emergencia), 1),
    EXISTS (SELECT 1 FROM esq_emergencia.reporte_emergencia)
);

-- ------------------------------------------------------------
-- Datos administrativos por hospital
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS esq_emergencia.hospital_indicadores (
    id             SERIAL PRIMARY KEY,
    hospital_id    INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
    fecha          DATE NOT NULL DEFAULT CURRENT_DATE,
    camas_totales  INTEGER DEFAULT 0,
    camas_ocupadas INTEGER DEFAULT 0,
    medicos        INTEGER DEFAULT 0,
    especialidades INTEGER DEFAULT 0,
    created_at     TIMESTAMP DEFAULT NOW(),
    satisfaccion   NUMERIC(5,1),
    reingreso_pct  NUMERIC(5,1),
    reingreso_min  INTEGER,
    UNIQUE (hospital_id, fecha)
);

CREATE TABLE IF NOT EXISTS esq_emergencia.equipos (
    id                 SERIAL PRIMARY KEY,
    hospital_id        INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
    nombre             VARCHAR(150) NOT NULL,
    estado             VARCHAR(40) DEFAULT 'Operativo',
    cantidad           INTEGER DEFAULT 1,
    fecha_actualizacion DATE DEFAULT CURRENT_DATE
);

CREATE TABLE IF NOT EXISTS esq_emergencia.cirugias (
    id          SERIAL PRIMARY KEY,
    hospital_id INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
    fecha       DATE NOT NULL DEFAULT CURRENT_DATE,
    programadas INTEGER DEFAULT 0,
    emergencia  INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS esq_emergencia.insumos (
    id        SERIAL PRIMARY KEY,
    nombre    VARCHAR(150) NOT NULL UNIQUE,
    unidad    VARCHAR(40),
    categoria VARCHAR(80)
);

CREATE TABLE IF NOT EXISTS esq_emergencia.movimientos_insumos (
    id          SERIAL PRIMARY KEY,
    hospital_id INTEGER NOT NULL REFERENCES esq_emergencia.hospitales(id) ON DELETE CASCADE,
    insumo_id   INTEGER NOT NULL REFERENCES esq_emergencia.insumos(id),
    fecha       DATE NOT NULL DEFAULT CURRENT_DATE,
    tipo        VARCHAR(10) NOT NULL CHECK (tipo IN ('entrada', 'salida', 'ajuste')),
    cantidad    NUMERIC(12,2) NOT NULL DEFAULT 0,
    signo       INTEGER NOT NULL DEFAULT 1,
    referencia  VARCHAR(200),
    created_at  TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mov_insumos_hospital ON esq_emergencia.movimientos_insumos (hospital_id, insumo_id);

-- ------------------------------------------------------------
-- Índices para consultas frecuentes de reporte_emergencia
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_fecha_turno
    ON esq_emergencia.reporte_emergencia USING btree (fecha_turno);

CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_estado
    ON esq_emergencia.reporte_emergencia USING btree (estado);

CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_estado_fecha_turno
    ON esq_emergencia.reporte_emergencia USING btree (estado, fecha_turno);

CREATE INDEX IF NOT EXISTS idx_atendido_fecha
    ON esq_emergencia.reporte_emergencia USING btree (atendido, fecha_turno);

CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_matriz
    ON esq_emergencia.reporte_emergencia USING btree (matriz_id);

CREATE INDEX IF NOT EXISTS idx_reporte_emergencia_matriz_estado_fecha
    ON esq_emergencia.reporte_emergencia USING btree (matriz_id, estado, fecha_turno);

-- ------------------------------------------------------------
-- Notas
-- - Los catálogos de provincias/hospitales se cargan al iniciar el
--   servidor desde backend/hospitales_catalogo.js.
-- - Los datos administrativos de ejemplo (camas, médicos, equipos,
--   cirugías, insumos) solo se siembran si se define
--   SEMBRAR_DATOS_EJEMPLO=true en backend/.env.
-- ------------------------------------------------------------
