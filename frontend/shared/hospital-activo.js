// Hospital activo para las pantallas operativas (Sala de Espera, Tiempo de Espera y Menú).
// Prioridad: ?hospital=<id> en la URL > último hospital elegido en el Menú.
// Si no hay ninguno, se mantiene el comportamiento global anterior.
(function () {
    const CLAVE = 'hospitalActivoId';
    const parseId = (valor) => {
        const n = Number(valor);
        return Number.isInteger(n) && n > 0 ? n : null;
    };
    const params = new URLSearchParams(location.search);
    let id = parseId(params.get('hospital')) || parseId(localStorage.getItem(CLAVE)) || null;
    const oyentes = [];

    window.HospitalActivo = { id, matriz: null, hospital: null };

    const escapar = (valor) => String(valor == null ? '' : valor)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    function actualizarTituloDocumento(nombre) {
        if (!nombre) return;
        const actual = document.title || '';
        const prefijo = actual.includes(' - ') ? actual.split(' - ')[0] : '';
        document.title = prefijo ? `${prefijo} - ${nombre}` : nombre;
    }

    function actualizarUrl(nuevoId) {
        try {
            const url = new URL(location.href);
            if (nuevoId) url.searchParams.set('hospital', String(nuevoId));
            else url.searchParams.delete('hospital');
            history.replaceState(null, '', url.toString());
        } catch (e) { /* historial no disponible */ }
    }

    function notificar(nuevoId) {
        oyentes.forEach((cb) => {
            try { cb(nuevoId); } catch (e) { console.error('Error en oyente de hospital activo:', e); }
        });
    }

    // Cambia el hospital activo, lo persiste y actualiza la URL sin recargar la página.
    // Devuelve true si el hospital cambió.
    function establecerHospitalActivo(nuevoId, opciones) {
        opciones = opciones || {};
        const n = parseId(nuevoId);
        if (!n) return false;
        const cambio = n !== id;
        if (cambio) {
            id = n;
            window.HospitalActivo.id = n;
            window.HospitalActivo.matriz = null;
            window.HospitalActivo.hospital = null;
            if (opciones.persistir !== false) {
                try { localStorage.setItem(CLAVE, String(n)); } catch (e) { /* almacenamiento no disponible */ }
            }
            if (opciones.actualizarUrl !== false) actualizarUrl(n);
        }
        if (cambio && opciones.notificar !== false) notificar(n);
        if (opciones.recargarBadge !== false && (cambio || opciones.forzarBadge)) {
            cargarBadgeHospital('badgeMatriz');
        }
        return cambio;
    }

    window.establecerHospitalActivo = establecerHospitalActivo;

    window.alCambiarHospitalActivo = function (cb) {
        if (typeof cb === 'function') oyentes.push(cb);
    };

    // Las pantallas abiertas adoptan el hospital de la matriz recién subida aunque
    // la subida se haya hecho desde otra pestaña u otro equipo.
    window.adoptarHospitalDeEventoMatriz = function (d) {
        if (!d) return false;
        const nuevo = parseId(d.hospitalId);
        if (!nuevo) return false;
        const cambio = establecerHospitalActivo(nuevo, { notificar: false, recargarBadge: false });
        if (d.hospital) {
            window.HospitalActivo.hospital = d.hospital;
            const titulo = document.getElementById('tituloHospital') || document.getElementById('tituloMenuHospital');
            if (titulo) titulo.textContent = d.hospital;
            actualizarTituloDocumento(d.hospital);
        }
        return cambio;
    };

    window.conHospitalActivo = function (url) {
        if (!id) return url;
        return url + (url.includes('?') ? '&' : '?') + 'hospital=' + encodeURIComponent(id);
    };

    async function cargarBadgeHospital(elId) {
        const el = document.getElementById(elId);
        const idSolicitado = id;
        try {
            const r = await fetch(window.conHospitalActivo('/api/matriz/ultima'), { cache: 'no-store' });
            const d = await r.json();
            if (idSolicitado !== id) return; // llegó tarde una respuesta de otro hospital
            const hospitalInfo = d.hospital || (d.matriz && d.matriz.hospital ? { nombre: d.matriz.hospital } : null);
            if (hospitalInfo && hospitalInfo.nombre) {
                window.HospitalActivo.hospital = hospitalInfo.nombre;
                const titulo = document.getElementById('tituloHospital') || document.getElementById('tituloMenuHospital');
                if (titulo) titulo.textContent = hospitalInfo.nombre;
                actualizarTituloDocumento(hospitalInfo.nombre);
            }
            if (!d.success) {
                window.HospitalActivo.matriz = null;
                if (el) {
                    el.textContent = hospitalInfo && hospitalInfo.nombre
                        ? `Sin matrices para ${hospitalInfo.nombre}`
                        : (id ? 'Sin matrices para este hospital' : 'Sin matrices subidas');
                    el.title = '';
                }
                return;
            }
            const m = d.matriz;
            window.HospitalActivo.matriz = m;
            window.HospitalActivo.hospital = m.hospital || null;
            const titulo = document.getElementById('tituloHospital') || document.getElementById('tituloMenuHospital');
            if (titulo && m.hospital) titulo.textContent = m.hospital;
            if (m.hospital) actualizarTituloDocumento(m.hospital);
            if (!el) return;
            const fecha = m.fecha_subida
                ? new Date(m.fecha_subida).toLocaleString('es-EC', { dateStyle: 'short', timeStyle: 'short' })
                : '';
            el.innerHTML = `<b>Última matriz #${escapar(m.id)}</b> · ${escapar(m.hospital || 'Sin hospital')}` +
                `<span>${escapar(m.nombre_archivo || '')} · ${escapar(m.total_filas || 0)} filas${fecha ? ' · ' + escapar(fecha) : ''}</span>`;
            el.title = `${m.hospital || ''} — ${m.nombre_archivo || ''}`;
        } catch (e) {
            if (idSolicitado !== id) return;
            if (el) el.textContent = 'No se pudo cargar la última matriz';
        }
    }

    window.cargarBadgeHospital = cargarBadgeHospital;

    // Validar que el hospital guardado/en la URL siga existiendo y sea MSP.
    // Si era un hospital del IESS, se descarta y la pantalla vuelve al MSP por defecto.
    if (id) {
        const idValidar = id;
        fetch('/api/hospitales', { cache: 'no-store' })
            .then(r => r.json())
            .then(d => {
                if (idValidar !== id) return;
                const ids = new Set((d.hospitales || []).map(h => Number(h.id)));
                if (ids.has(Number(id))) return;
                localStorage.removeItem(CLAVE);
                const url = new URL(location.href);
                url.searchParams.delete('hospital');
                location.replace(url.toString());
            })
            .catch(() => {});
    }

    // Si el Menú cambia el hospital activo en otra pestaña, las pantallas abiertas se actualizan.
    window.addEventListener('storage', (e) => {
        if (e.key !== CLAVE) return;
        const nuevo = parseId(e.newValue);
        if (!nuevo || nuevo === id) return;
        establecerHospitalActivo(nuevo, { persistir: false, notificar: true, recargarBadge: true });
    });
})();
