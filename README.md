# Sistema Unificado de Gestión de Turnos — Área de Emergencia

**Red de Hospitales del MSP — Dashboard Unificado**

Sistema web para la gestión de turnos y visualización de indicadores del **Departamento de Emergencia** de hospitales del MSP en Ecuador. Unifica en una sola aplicación la **Sala de Espera (TV)**, la pantalla de **Tiempo de Espera Manchester (TV)** y el **Dashboard de indicadores (Red de Hospitales)**, con un **menú central de acceso**, importación de matrices por hospital y actualización en **tiempo real** vía Socket.IO.

Cada matriz de turnos importada pertenece a un hospital del catálogo MSP. Las pantallas operativas trabajan con el **hospital activo** (parámetro `?hospital=<id>` o último hospital elegido guardado en el navegador) y el Dashboard presenta la vista consolidada de la red.

---

## Pantallas del Sistema (Unificado)

### 0. Menú Central — `frontend/menu/menu.html`

Portada y centro de control del sistema.

- **4 tarjetas de acceso**: *Subir matriz* (abre el modal de importación), *Sala de espera*, *Tiempo de espera Manchester* y *Dashboard*.
- **Hospital activo** visible en la cabecera (se toma de `?hospital=<id>` o del último hospital guardado en el navegador; solo hospitales MSP del catálogo).
- **Estado del sistema en vivo**: matrices subidas, pacientes atendidos, pacientes en espera y espera promedio, más campana de alertas por espera prolongada.
- **Gráficos**: dona y evolución de turnos por hora; tabla de **prioridad y espera estimada**; **resumen del día** (turnos totales, atendidos, pendientes, cancelados).
- Los totales y gráficos consolidan las matrices subidas del hospital activo (igual que el Dashboard). Los tiempos de espera por prioridad son en vivo y se muestran en 0 si no hay cola.
- Reloj y fecha en tiempo real, e **indicador de conexión** por Socket.IO.
- Al recibir `matriz:actualizada` o eventos de turnos refresca sus datos automáticamente y adopta el hospital de la matriz recién subida.

### 1. Sala de Espera — `frontend/sala-espera/index.html`

Pantalla de **TV** para mostrar en la sala de espera del área de emergencia.

- Turno en atención actual (con consultorio, prioridad y hora de llamado).
- Próximos turnos en cola con su clasificación Manchester.
- Estadísticas en vivo (pendientes, en triage, en consulta, atendidos, promedio). Los totales de atenciones y el promedio se consolidan con las matrices subidas del hospital.
- Objetivos y promedios de espera por prioridad Manchester (Rojo / Naranja / Amarillo / Verde / Azul). Los tiempos de espera son en vivo y se muestran en 0 si no hay cola.
- Botón *Volver a llamar* y actualización en tiempo real (Socket.IO) con respaldo por sondeo cada 15 s.
- Sonidos y voz de llamado (`sound.js`) y botón de **pantalla completa**.
- Usa el **hospital activo** (`?hospital=<id>` o el último guardado desde el Menú), valida que exista en el catálogo MSP y cambia automáticamente al hospital de la matriz recién subida (`matriz:actualizada`).

### 2. Tiempo de Espera Manchester — `frontend/espera/espera.html`

Pantalla de **TV** informativa para pacientes.

- Tiempo estimado de espera por cada nivel de clasificación Manchester, calculado con los turnos en vivo de la Sala de Espera. Si no hay cola, se muestra 0.
- Panel de video institucional.
- Reloj en tiempo real, botón de **pantalla completa** y actualización en tiempo real (Socket.IO) con respaldo por sondeo.
- Usa el mismo **hospital activo** que la Sala de Espera y cambia automáticamente al hospital de la matriz recién subida (`matriz:actualizada`).

### 3. Dashboard de Indicadores (KPI) — `frontend/dashboard/dashboard.html`

Panel analítico y administrativo de la **Red de Hospitales MSP**.

- **Vista general de la red**: una tarjeta por hospital con filtros por **zona, provincia y tipo**. Cada tarjeta muestra especialidades, médicos, atenciones, atenciones de grupo prioritario, espera mediana a signos vitales y accesos de descarga en Excel/PDF.
- **Actualizar** manual, **Auto-refresh** (cada 30 s) y refresco automático por Socket.IO ante eventos de turnos y matrices; selector de tema claro/oscuro.
- **Vista detallada por hospital** (al hacer clic en una tarjeta): filtros de período (chips rápidos y rango de fechas), KPIs de estancia promedio, finalizados y ausentismo, **registro por grupos de edad** con su gráfica (Neonato, Niños, Adolescentes, Adultos, Mayores de 60 años y Sin edad registrada) en la columna central, distribución de admisiones por hora del día, distribución por prioridad de triage y ubicación del hospital.
- **Exportación a Excel y PDF** por hospital, con logo del hospital; incluye todas las métricas y secciones del Dashboard, incluida la distribución por grupo de edad.
- Chart.js, ExcelJS, jsPDF y html2canvas se cargan desde CDN (para gráficos y exportaciones del Dashboard se requiere acceso a internet en el equipo que lo usa).

Las pantallas de *Sala de Espera* y *Tiempo de Espera Manchester* están diseñadas en formato **16:9** para montarse en **pantallas/TV independientes** (una pestaña/distinto monitor por pantalla).

---

## Tecnologías Utilizadas

| Componente | Tecnología |
|---|---|
| **Backend** | Node.js (v18+) + Express.js + Socket.IO |
| **Base de Datos** | PostgreSQL (esquema `esq_emergencia`; local o Supabase) |
| **Frontend** | HTML5, CSS3 y JavaScript (vanilla) |
| **Tiempo real** | Socket.IO (el cliente se sirve localmente en `/socket.io/socket.io.js`) |
| **Lectura/escritura CSV y Excel** | SheetJS `xlsx` 0.20.3 (fijado al tarball oficial de SheetJS en `package.json`) |
| **Gráficos** | Chart.js (CDN) |
| **Exportación** | ExcelJS (Excel) · jsPDF + html2canvas (PDF) (CDN) |
| **Tipografía** | Google Fonts — Outfit |
| **Control de Versiones** | Git + GitHub |

---

## Estructura del Proyecto

```
sistema_turno/
├── backend/
│   ├── .env.example             # Variables de entorno (conexión y opcionales)
│   ├── .env                     # Credenciales locales (no versionado)
│   ├── db.js                    # Conexión a PostgreSQL con reconexión automática
│   ├── hospitales_catalogo.js   # Catálogo de provincias y hospitales
│   ├── server.js                # Servidor Express + Socket.IO (turnos, sala, KPIs, matrices y red)
│   ├── package.json
│   ├── package-lock.json
│   └── logs/                    # Generado por start_backend.bat (no versionado)
│
├── frontend/
│   ├── menu/
│   │   ├── menu.html            # Menú central del sistema
│   │   ├── menu.css             # Estilos del menú
│   │   └── menu.js              # Reloj, estado en vivo, gráficos e importación de matriz
│   ├── sala-espera/
│   │   ├── index.html           # Pantalla de Sala de Espera
│   │   ├── app.js               # Lógica de la sala (Socket.IO, llamar/rellamar)
│   │   ├── style.css            # Estilos de la sala
│   │   └── sound.js             # Sonidos y voz de llamado
│   ├── espera/
│   │   ├── espera.html          # Pantalla de Tiempo de Espera Manchester
│   │   ├── espera.js            # Lógica de la pantalla Manchester
│   │   └── espera.css           # Estilos de la pantalla Manchester
│   ├── dashboard/
│   │   ├── dashboard.html       # Dashboard de indicadores (Red de Hospitales)
│   │   ├── dashboard.js         # Lógica del dashboard (red, detalle, Chart.js, Socket.IO)
│   │   ├── dashboard-exports.js # Exportación a Excel y PDF
│   │   ├── dashboard.css        # Estilos del dashboard
│   │   └── theme.js             # Tema claro/oscuro del dashboard
│   ├── shared/
│   │   └── hospital-activo.js   # Hospital activo compartido por las pantallas
│   └── assets/
│       ├── img/
│       │   ├── logo-hospital.png    # Logo para Sala de Espera y Manchester
│       │   ├── logo-dashboard.png   # Logo para Menú, Dashboard y exportaciones
│       │   ├── icono-excel.png      # Icono de descarga Excel
│       │   └── icono-pdf.png        # Icono de descarga PDF
│       └── videos/
│           └── video*.mp4           # Videos institucionales (no versionados)
│
├── database/
│   └── schema.sql               # Esquema de la base de datos (tablas, columnas, PK/FK, CHECK e índices)
│
├── start_backend.bat            # Arranque en segundo plano en Windows (logs y PID)
├── .gitignore
├── hospital_datos.txt           # Datos sensibles locales (no versionado)
└── README.md
```

---

## Instalación en otra máquina (paso a paso)

### 1. Requisitos previos

- **Node.js** v18 o superior → [https://nodejs.org](https://nodejs.org) (descargar LTS).
- **Git** → [https://git-scm.com](https://git-scm.com).
- Acceso a la base de datos (PostgreSQL local, o Supabase u otro PostgreSQL gestionado). Si solo se va a *ver* la interfaz con datos ya cargados, igual se necesita la conexión a la base.

### 2. Clonar el repositorio

```bash
git clone https://github.com/etandazo9256/Unificado_hospital.git
cd Unificado_hospital
```

### 3. Instalar dependencias del backend

```bash
cd backend
npm install
```

> `xlsx` se instala desde el tarball oficial de SheetJS (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`) declarado en `package.json`; no se usa la versión antigua del registro npm. Al momento de la actualización, `npm audit` no reporta vulnerabilidades.

### 4. Configurar la conexión a la base de datos

Crear el archivo **`backend/.env`** (no viene incluido por seguridad) con estas variables:

```
DB_HOST=<host de PostgreSQL>
DB_PORT=6543
DB_USER=<usuario>
DB_PASSWORD=<contraseña>
DB_NAME=<nombre de la base>
```

> Hay un archivo de referencia en `backend/.env.example`.
>
> Si el host es local (`localhost` / `127.0.0.1`), el SSL se desactiva automáticamente en `db.js`. Para un host remoto con SSL habilitado, funciona sin configuración extra.
>
> **Supabase:** usa el **pooler de transacciones** (`DB_PORT=6543`). El pooler de sesión (`5432`) tiene un límite de 15 clientes y puede fallar con `EMAXCONNSESSION` bajo carga o después de varios reinicios.

> **Variables opcionales:**
> - `CORS_ORIGINS`: lista de orígenes externos (separados por coma) autorizados a consumir la API. Si no se define, solo se permite el mismo origen que sirve el frontend.
> - `SEMBRAR_DATOS_EJEMPLO=true`: siembra datos administrativos de ejemplo (camas, médicos, equipos, cirugías, insumos) en hospitales sin registros. Por defecto está desactivado.
> - `API_TOKEN`: token compartido para peticiones de escritura (`POST`, `PUT`, `PATCH`, `DELETE`) a `/api`. Si se define, las páginas HTML del frontend reciben una cookie `HttpOnly; SameSite=Strict; Path=/` de mismo origen al cargarse (las acciones siguen funcionando sin cambios) y las integraciones externas deben enviar el encabezado `x-api-token`. Los `GET` y `OPTIONS` no se protegen y no es autenticación por usuario: es una barrera básica para redes de confianza.

### 5. Importar el esquema de la base de datos

Si aún no existe la estructura, ejecutar el script de esquema en la base de datos destino con psql, pgAdmin o DBeaver:

```bash
psql "$CADENA_DE_CONEXION" -f database/schema.sql
```

- `schema.sql` es **idempotente** (`IF NOT EXISTS`): crea el esquema `esq_emergencia`, la tabla `reporte_emergencia` (con `matriz_id`, PK en `id`, FK a `matrices` y las columnas de la matriz del hospital), `matrices`, el catálogo de provincias/hospitales, las tablas administrativas (`hospital_indicadores`, `equipos`, `cirugias`, `insumos`, `movimientos_insumos`), el `CHECK` de estados y los índices.
- Sobre bases ya creadas, el script agrega también la PK, la FK y sincroniza la secuencia de `reporte_emergencia` con `MAX(id)`.
- El servidor, al iniciar, agrega automáticamente las columnas e índices que falten en bases heredadas, sincroniza la secuencia con `MAX(id)` y carga el catálogo de provincias/hospitales.
- La plantilla de matriz se descarga desde el propio sistema (`GET /api/matriz/plantilla?formato=xlsx` o `?formato=csv`); no hace falta un archivo estático.

### 6. Iniciar el servidor

**Manual (multiplataforma):** desde la carpeta `backend/`:

```bash
npm start
```

**Windows:** doble clic en `start_backend.bat` (en la raíz del proyecto) o ejecutarlo desde consola:

- Valida que `node` esté disponible e instala dependencias si falta `node_modules`.
- Arranca el backend en segundo plano (sin bloquear la consola).
- Guarda los logs en `backend/logs/backend_out.log` y `backend/logs/backend_err.log`, el registro de inicio en `backend/logs/backend_start.log` y el PID real en `backend/logs/backend.pid` (carpeta `backend/logs/` ignorada por Git).
- Para detenerlo desde PowerShell: `Stop-Process -Id (Get-Content backend\logs\backend.pid)`.

Luego abrir el navegador en **`http://localhost:3000`** (el servidor no abre el navegador automáticamente).

> **Después de cambios:** si se modifican archivos del backend (`server.js`, `db.js`, etc.) hay que **reiniciar el proceso**; si se modifican archivos del frontend (`.js`, `.css`, `.html`), recargar las pantallas con **Ctrl+F5** para evitar caché del navegador.

### 7. Abrir las pantallas en los monitores

En cada monitor/TV abrir el navegador en pantalla completa (F11 o el botón ⛶ de las pantallas TV):

| Monitor | URL |
|---|---|
| Menú central (PC del área) | `http://localhost:3000/` |
| TV 1 — Sala de espera | `http://localhost:3000/frontend/sala-espera/index.html` |
| TV 2 — Tiempos Manchester | `http://localhost:3000/frontend/espera/espera.html` |
| PC de dirección — Dashboard | `http://localhost:3000/frontend/dashboard/dashboard.html` |

> Las URLs anteriores (`/frontend/index.html`, `/frontend/espera.html` y `/frontend/menu.html`) redirigen automáticamente a la nueva ubicación de cada pantalla, conservando parámetros como `?hospital=<id>`.

Para fijar un hospital concreto en una pantalla se puede agregar `?hospital=<id>` a la URL de Sala de Espera o Manchester (por ejemplo `...?hospital=59`).

> **Nota de red:** el resto de máquinas de la red puede acceder al sistema desde la IP del equipo servidor (ej. `http://192.168.1.X:3000`), siempre que el firewall de Windows permita el puerto 3000.

---

## Endpoints de la API

### Gestión de turnos

| Método | Endpoint | Descripción |
|---|---|---|
| GET | `/healthcheck` | Estado del servidor y de la base de datos (para monitoreo) |
| GET | `/api/turnos/sala` | Estado completo de la sala (turno actual, próximos, stats) |
| GET | `/api/turnos` | Turnos recientes |
| GET | `/api/turnos/pendientes` | Turnos pendientes |
| GET | `/api/turnos/pendientes-triage` | Cola pendiente de triage |
| GET | `/api/turnos/pendientes-medico` | Cola pendiente de médico |
| GET | `/api/turnos/en-atencion-medica` | Turnos en atención médica |
| GET | `/api/turnos/actual` | Turno actual en atención |
| GET | `/api/personal` | Personal (médicos y responsables) del hospital |
| POST | `/api/turnos/llamar-siguiente` | Llamar al siguiente turno pendiente |
| POST | `/api/turnos/siguiente` | Avanzar al siguiente turno |
| POST | `/api/turnos/:id/llamar` | Llamar a un turno |
| POST | `/api/turnos/:id/rellamar` | Volver a llamar |
| POST | `/api/turnos/:id/iniciar-triage` | Iniciar triage |
| POST | `/api/turnos/:id/finalizar-triage` | Finalizar triage (asigna prioridad) |
| POST | `/api/turnos/:id/iniciar-atencion` | Enviar a consulta médica |
| POST | `/api/turnos/:id/finalizar-atencion` | Finalizar atención |
| POST | `/api/turnos/:id/no-asiste` | Marcar no asiste |
| POST | `/api/turnos/:id/cancelar` | Cancelar turno |
| POST | `/api/turnos/reiniciar` | Reiniciar el sistema de turnos |

### Dashboard de KPIs

| Método | Endpoint | Descripción |
|---|---|---|
| GET | `/api/kpis/resumen` | Métricas generales (totales y promedios) |
| GET | `/api/kpis/prioridad` | Distribución por prioridad Manchester |
| GET | `/api/kpis/edad` | Distribución por grupo de edad (Neonato, Niños, Adolescentes, Adultos, Mayores de 60 y Sin edad registrada) |
| GET | `/api/kpis/productividad` | Personal destacado (signos vitales y triage) |
| GET | `/api/kpis/tendencia-hora` | Admisiones por hora del día |
| GET | `/api/kpis/tendencia-fecha` | Tendencia diaria de admisiones y tiempos |
| GET | `/api/kpis/estado-sala` | Conteo de turnos por estado |
| GET | `/api/kpis/alertas` | Turnos con espera prolongada |
| GET | `/api/kpis/comparar` | Comparación con el período anterior |

### Matrices, hospitales y red

| Método | Endpoint | Descripción |
|---|---|---|
| POST | `/api/matriz/analizar` | Analiza un archivo (`multipart`, campo `archivo`) sin guardar: columnas detectadas, muestra y sugerencia de mapeo |
| POST | `/api/matriz/importar` | Importa la matriz (`multipart`: `archivo`, `hospital_id` y, si hay, mapeo de columnas) |
| GET | `/api/matriz/plantilla` | Descarga la plantilla de ejemplo (`?formato=xlsx` o `?formato=csv`) |
| GET | `/api/matrices` | Lista de matrices subidas (filtrable por `?hospital=<id>`) |
| GET | `/api/matriz/ultima` | Última matriz subida (metadatos y hospital) |
| GET | `/api/hospitales` | Catálogo de provincias y hospitales MSP activos |
| GET | `/api/hospitales/:id/datos` | Ficha del hospital: indicadores, equipos, cirugías, insumos y matrices |
| GET | `/api/red/resumen` | Vista consolidada de la red MSP: un registro por hospital con datos de sus matrices y su última matriz |

**Filtros y parámetros comunes:**

- `?hospital=<id>`: filtra por ese hospital MSP. La Sala de Espera, los endpoints de turnos y los KPIs con `?matriz=ultima` usan la **última matriz de ese hospital**; `/api/matriz/ultima` devuelve la última matriz del hospital; `/api/personal` y `/api/matrices` trabajan con las matrices de ese hospital. Las pantallas operativas envían el parámetro automáticamente con el hospital activo.
- En los KPIs que aceptan filtros (`resumen`, `prioridad`, `edad`, `productividad`, `tendencia-hora`, `tendencia-fecha`), `?matriz=ultima` usa la última matriz del hospital, `?matriz=acumulada` suma todas las matrices del hospital y `?matriz=<id>` usa una matriz concreta. Sin `matriz`, los KPIs leen el histórico completo. Los endpoints de sala y turnos usan por defecto la última matriz del hospital.
- `/api/turnos/sala` separa la **cola en vivo** (última matriz del hospital y ventana de vigencia de 24 h) de los **totales y promedios históricos** (matrices acumuladas del hospital). Los totales y promedios de estancia se muestran con los datos de las matrices; los tiempos de espera por prioridad Manchester se calculan solo con la cola en vivo y valen 0 cuando no hay pacientes en espera.
- `?fechaInicio=AAAA-MM-DD&fechaFin=AAAA-MM-DD`: rango de fechas. Si se envía una fecha con formato inválido o inexistente (por ejemplo `2026-02-31`), los endpoints KPI responden **HTTP 400** con `{ "error": "..." }`.
- `/api/red/resumen` consolida las matrices acumuladas de cada hospital MSP y expone la última matriz como metadato; nunca mezcla datos entre hospitales.
- Todos los endpoints restringen la información a hospitales **MSP** (los hospitales del IESS no forman parte del sistema).
- Si `API_TOKEN` está definido, las peticiones de escritura a `/api` deben enviar `x-api-token` o la cookie de sesión del frontend; en caso contrario responden **HTTP 401**.

---

## Esquema de la Base de Datos

**Tabla principal**: `esq_emergencia.reporte_emergencia`

| Columna | Tipo | Descripción |
|---|---|---|
| `id` | integer (PK, secuencia) | Identificador único del registro |
| `matriz_id` | integer (FK → `matrices.id`) | Matriz a la que pertenece la fila |
| `numero` | integer | Número secuencial del turno en el día |
| `turno` | varchar | Código del turno (ej. `ET1`, `ET15`) |
| `paciente` | varchar | Nombre o documento del paciente |
| `fecha_turno` | timestamp | Emisión del turno |
| `fecha_llamado` | timestamp | Llamado al paciente |
| `fecha_sig_vitales` / `resp_sig_vitales` | timestamp / varchar | Toma de signos vitales |
| `fecha_triage` / `resp_triage` | timestamp / varchar | Evaluación del triage |
| `fecha_inicio_triage` / `fecha_fin_triage` | timestamp | Inicio y fin del triage |
| `fecha_inicio_atencion_medica` / `fecha_fin_atencion_medica` | timestamp | Inicio y fin de la atención médica |
| `fecha_soli_hosp` / `fecha_ing_hospitalizacion` | timestamp | Solicitud e ingreso a hospitalización |
| `prioridad` | varchar | Manchester: `ROJO` / `NARANJA` / `AMARILLO` / `VERDE` / `AZUL` (también se normalizan `P1`–`P5` y `1`–`5` a formas largas tipo `P1-RESUCITACION`) |
| `estado` | varchar | `pendiente`, `llamado`, `en_triage`, `pendiente_medico`, `en_atencion_medica`, `finalizado`, `no_asiste`, `cancelado` |
| `atendido` | boolean | Indica si el turno fue atendido |
| `medico_responsable` / `consultorio` | varchar | Médico y consultorio asignados |
| `tiempo_*` | varchar | Tiempos por etapa del flujo (`HH:MM:SS`) |
| `observacion_estado` | text | Observaciones (motivo de cancelación, etc.) |
| Columnas del formato del hospital | varias | El esquema incluye las columnas de la matriz del hospital (encabezados del documento, fechas de llamado/atención, responsables, `color_letras`, `estado_registro`, `hubo_atencion_medica`, etc.) |

El flujo de estados es: `pendiente` → `llamado` → `en_triage` → `pendiente_medico` → `en_atencion_medica` → `finalizado` (o `no_asiste` / `cancelado`).

**Otras tablas del esquema `esq_emergencia`:**

- `provincias`, `hospitales`: catálogo geográfico y de establecimientos (tipo `MSP` / `IESS`, nivel, activo).
- `matrices`: registro de cada archivo importado (`nombre_archivo`, `fecha_subida`, `validada`, `total_filas`, `firma`, `hospital_id`).
- `hospital_indicadores`: camas totales/ocupadas, médicos y especialidades por hospital y fecha.
- `equipos`, `cirugias`, `insumos`, `movimientos_insumos`: datos administrativos del hospital (se conservan en la base; la vista detallada del Dashboard ya no muestra el equipamiento clave).
- `reporte_emergencia` tiene `CHECK` sobre los estados válidos, **PK en `id`**, **FK `matriz_id → matrices(id)`** y secuencia sincronizada con `MAX(id)`.

---

## Tiempo Real (Socket.IO)

El backend emite eventos `turno:*`, `sala:*` y `matriz:actualizada` por Socket.IO en el puerto 3000. El cliente de Socket.IO se sirve desde el propio backend (`/socket.io/socket.io.js`), sin depender de un CDN.

- **Sala de Espera** y **Manchester**: se refrescan al instante al llamarse un turno; si Socket.IO no carga, siguen funcionando con el sondeo periódico.
- **Dashboard**: refresca la red al recibir eventos y respeta el interruptor manual *Auto-refresh*.
- **Menú central**: refresca KPIs y gráficos al recibir eventos de turnos y `matriz:actualizada`.
- Todas tienen respaldo por sondeo HTTP en caso de perder la conexión (indicador visual de estado).

---

## Funcionalidad: Importación de Matriz (CSV / Excel)

La importación se hace desde el **Menú Central** (`http://localhost:3000/`), en la tarjeta **"Subir matriz"**. Cada matriz se asocia a un hospital del catálogo MSP y se agrega como una nueva carga; **no se borran ni se truncan las matrices anteriores**.

### ¿Cómo subir una matriz?

1. En el Menú Central, hacer clic en la tarjeta **"Subir matriz"**.
2. **Hospital y archivo**: seleccionar la **provincia** y el **hospital** MSP al que pertenece la matriz, y luego elegir o arrastrar el archivo. También están disponibles los enlaces para descargar la plantilla en Excel o CSV.
3. **Mapeo de columnas**: el sistema analiza el archivo (`POST /api/matriz/analizar`) y muestra una tabla para emparejar cada campo de la base de datos con una columna del archivo. Los encabezados coincidentes se asignan automáticamente, las demás relaciones se sugieren y los campos obligatorios están marcados con `*`. El botón de importar permanece deshabilitado hasta asignar todos los obligatorios; el botón *Cambiar archivo* permite volver al paso anterior.
4. **Confirmar e importar**: se envía el archivo, el mapeo y el hospital (`POST /api/matriz/importar`). Al terminar se muestra el resultado y se emite `matriz:actualizada` para refrescar el Menú, la Sala de Espera, Manchester y el Dashboard.

### Formatos admitidos

- `.csv` (detecta automáticamente el delimitador `,` o `;`).
- `.xlsx` / `.xls` (Excel, leídos con SheetJS `xlsx` 0.20.3).

### Campos mapeables (ejemplo)

El modal muestra los encabezados del documento del hospital y los campos internos de la base de datos; entre ellos:

| Campo del archivo | Campo de la BD |
|---|---|
| `numero` | `numero` |
| `turno` | `turno` |
| `paciente` | `paciente` |
| `prioridad` / `color_letras` | `prioridad` |
| `fecha_turno` | `fecha_turno` |
| `fecha_llamado` | `fecha_llamado` |
| `atendido` | `atendido` |
| `estado_registro` / `estado` | `estado` |
| `medico_responsable` | `medico_responsable` |
| `consultorio` | `consultorio` |
| `resultado_observacion` / `observacion_estado` | `observacion_estado` |
| `edad` (opcional) | `edad` |
| `fecha_nacimiento` / `fecha_de_nacimiento` / `fecha_nac` (opcional) | `fecha_nacimiento` |
| ...y las demás columnas de la matriz del hospital | ... |

La plantilla de ejemplo (79 columnas: 77 del documento + `edad` y `fecha_nacimiento` opcionales) se puede descargar desde el mismo modal o desde `GET /api/matriz/plantilla?formato=xlsx` / `?formato=csv`. La edad se calcula con `fecha_nacimiento` (si existe) o con el texto de `edad`; sin ambos datos el paciente cuenta como **Sin edad registrada**.

### Qué ocurre al importar

- **Hospital obligatorio**: el hospital debe existir, estar activo y ser de tipo **MSP**; los hospitales del IESS se rechazan.
- **Validación y mapeo**: se validan las columnas obligatorias con el mapeo indicado y se construyen las filas para la base.
- **Duplicados dentro del archivo**: se descartan filas repetidas y se informan en `duplicados`.
- **Matriz ya importada**: si el mismo contenido (firma calculada) ya fue cargado antes **para ese hospital**, la carga se rechaza con **HTTP 409** indicando la matriz anterior (`matrizId`, archivo y fecha) y no se inserta nada. Los mismos datos sí se pueden cargar en otro hospital.
- **Inserción atómica**: en una transacción (con bloqueo de importación para evitar carreras) se crea el registro en `matrices` y se insertan las filas en lotes con `id` continuando desde `MAX(id) + 1` y `matriz_id` de la nueva matriz. Al finalizar se sincroniza la secuencia de `id` y se confirma la transacción; si algo falla, se revierte todo.
- **Histórico**: las matrices anteriores se conservan. El Dashboard, el Menú y los totales/promedios de las pantallas operativas consolidan todas las matrices del hospital activo; la cola en vivo y los tiempos de espera Manchester usan la última matriz y valen 0 si no hay pacientes en espera. Al recibir `matriz:actualizada`, las pantallas abiertas cambian al hospital de la matriz subida y recargan sus datos.
- **Normalización de datos**: las fechas se aceptan en formatos habituales (`d/m/aaaa`, `m/d/aaaa`, `d-m-aaaa`, ISO con `T`/zona horaria, etc.); una fecha inválida se guarda como `NULL` en lugar de abortar toda la importación. Las prioridades `P1`–`P5` y `1`–`5` se normalizan a `P1-RESUCITACION`, `P2-EMERGENCIA`, `P3-URGENCIA`, `P4-MENOS_URGENTE` y `P5-NO_URGENTE`.
- **Evento**: tras el `COMMIT` se emite `matriz:actualizada` con `matrizId`, `hospitalId`, `hospital`, `archivo`, `insertados`, `duplicados` y `totalArchivo`.

---

## Notas de Operación

- **Reinicio del backend**: tras cambiar archivos del backend hay que reiniciar el proceso (`start_backend.bat` o `npm start`). El script de Windows sobrescribe `backend/logs/backend.pid` con el PID real del proceso.
- **Caché del frontend**: tras cambios en el frontend, recargar con **Ctrl+F5** (los scripts principales usan parámetros `?v=...` para evitar caché).
- **Token de API**: si se define `API_TOKEN` en `backend/.env`, reiniciar el backend. Las pantallas del frontend reciben la cookie al cargarse; las integraciones externas deben enviar `x-api-token` en cada petición de escritura.
- **Datos de ejemplo administrativos**: `SEMBRAR_DATOS_EJEMPLO=true` es opcional y está desactivado por defecto; solo llena tablas administrativas (camas, médicos, equipos, cirugías, insumos) en hospitales que aún no tengan registros.

---

## Autor

- **Repositorio**: [etandazo9256/Unificado_hospital](https://github.com/etandazo9256/Unificado_hospital)
- Equipo de prácticas — Hospital de Especialidades Portoviejo

---

## 📄 Licencia

Proyecto de uso interno del Hospital de Especialidades Portoviejo.
