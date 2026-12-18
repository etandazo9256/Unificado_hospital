// Hospital activo para las pantallas operativas (Sala de Espera y Manchester).
// Prioridad: ?hospital=<id> en la URL > último hospital elegido en el Menú.
// Si no hay ninguno, se mantiene el comportamiento global anterior.
(function () {
    const params = new URLSearchParams(location.search);
    const deUrl = Number(params.get('hospital'));
    const guardado = Number(localStorage.getItem('hospitalActivoId'));
    const id = Number.isInteger(deUrl) && deUrl > 0
        ? deUrl
        : (Number.isInteger(guardado) && guardado > 0 ? guardado : null);

    window.HospitalActivo = { id, matriz: null, hospital: null };

    const escapar = (valor) => String(valor == null ? '' : valor)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    // Validar que el hospital guardado/en la URL siga existiendo y sea MSP.
    // Si era un hospital del IESS, se descarta y la pantalla vuelve al MSP por defecto.
    if (id) {
        fetch('/api/hospitales', { cache: 'no-store' })
            .then(r => r.json())
            .then(d => {
                const ids = new Set((d.hospitales || []).map(h => Number(h.id)));
                if (ids.has(Number(id))) return;
                localStorage.removeItem('hospitalActivoId');
                const url = new URL(location.href);
                url.searchParams.delete('hospital');
                location.replace(url.toString());
            })
            .catch(() => {});
    }

    window.conHospitalActivo = function (url) {
        if (!id) return url;
        return url + (url.includes('?') ? '&' : '?') + 'hospital=' + encodeURIComponent(id);
    };

    window.cargarBadgeHospital = async function (elId) {
        const el = document.getElementById(elId);
        try {
            const r = await fetch(window.conHospitalActivo('/api/matriz/ultima'), { cache: 'no-store' });
            const d = await r.json();
            const hospitalInfo = d.hospital || (d.matriz && d.matriz.hospital ? { nombre: d.matriz.hospital } : null);
            if (hospitalInfo && hospitalInfo.nombre) {
                window.HospitalActivo.hospital = hospitalInfo.nombre;
                const titulo = document.getElementById('tituloHospital') || document.getElementById('tituloMenuHospital');
                if (titulo) titulo.textContent = hospitalInfo.nombre;
            }
            if (!d.success) {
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
            if (!el) return;
            const fecha = m.fecha_subida
                ? new Date(m.fecha_subida).toLocaleString('es-EC', { dateStyle: 'short', timeStyle: 'short' })
                : '';
            el.innerHTML = `<b>Última matriz #${escapar(m.id)}</b> · ${escapar(m.hospital || 'Sin hospital')}` +
                `<span>${escapar(m.nombre_archivo || '')} · ${escapar(m.total_filas || 0)} filas${fecha ? ' · ' + escapar(fecha) : ''}</span>`;
            el.title = `${m.hospital || ''} — ${m.nombre_archivo || ''}`;
        } catch (e) {
            if (el) el.textContent = 'No se pudo cargar la última matriz';
        }
    };
})();
