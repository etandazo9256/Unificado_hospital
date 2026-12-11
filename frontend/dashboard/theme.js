// ============================================================
// Gestor de tema global (Claro / Oscuro)
// El tema se aplica en <html data-theme="light|dark"> y se
// guarda en localStorage para que persista al recargar.
// Reutilizable en otras pantallas incluyendo este mismo archivo.
// ============================================================

(function () {
    const CLAVE_TEMA = 'theme';
    const TEMA_POR_DEFECTO = 'dark'; // El modo oscuro es el actual del dashboard.
    const raiz = document.documentElement;

    function temaGuardado() {
        try {
            const valor = localStorage.getItem(CLAVE_TEMA);
            return (valor === 'light' || valor === 'dark') ? valor : null;
        } catch (e) {
            return null;
        }
    }

    function temaPreferido() {
        const guardado = temaGuardado();
        if (guardado) return guardado;
        // Sin preferencia guardada: se conserva el aspecto oscuro actual.
        // Si más adelante quieres seguir al sistema, cambia esto por:
        // return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
        return TEMA_POR_DEFECTO;
    }

    function actualizarControles(tema) {
        document.querySelectorAll('[data-tema]').forEach(function (boton) {
            const activo = boton.dataset.tema === tema;
            boton.classList.toggle('activo', activo);
            boton.setAttribute('aria-pressed', activo ? 'true' : 'false');
        });
    }

    function aplicarTema(tema, persistir) {
        const nuevo = tema === 'light' ? 'light' : 'dark';
        raiz.setAttribute('data-theme', nuevo);
        raiz.style.colorScheme = nuevo;

        if (persistir) {
            try { localStorage.setItem(CLAVE_TEMA, nuevo); } catch (e) { /* almacenamiento no disponible */ }
        }

        actualizarControles(nuevo);

        // Permite que gráficos u otros componentes reaccionen al cambio.
        document.dispatchEvent(new CustomEvent('tema:cambiado', { detail: { tema: nuevo } }));
    }

    function toggleTheme() {
        aplicarTema(raiz.getAttribute('data-theme') === 'light' ? 'dark' : 'light', true);
    }

    function temaActual() {
        return raiz.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    }

    // API pública reutilizable desde cualquier pantalla.
    window.aplicarTema = aplicarTema;
    window.toggleTheme = toggleTheme;
    window.alternarTema = toggleTheme;
    window.temaActual = temaActual;

    // Sincroniza el estado al cargar el DOM.
    document.addEventListener('DOMContentLoaded', function () {
        aplicarTema(temaPreferido(), false);

        document.querySelectorAll('[data-tema]').forEach(function (boton) {
            boton.addEventListener('click', function () {
                aplicarTema(boton.dataset.tema, true);
            });
        });
    });

    // Si el sistema cambia de tema y no hay preferencia guardada, se acompaña.
    try {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const alCambiarSistema = function (e) {
            if (!temaGuardado()) aplicarTema(e.matches ? 'dark' : 'light', false);
        };
        if (mq.addEventListener) mq.addEventListener('change', alCambiarSistema);
        else if (mq.addListener) mq.addListener(alCambiarSistema);
    } catch (e) { /* matchMedia no disponible */ }
})();
