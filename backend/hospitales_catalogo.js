// Catálogo base de provincias y hospitales públicos con especialidades.
// Se carga al iniciar el servidor. Se puede ampliar o corregir sin tocar el código
// del Dashboard: la tabla es la fuente de verdad.

const PROVINCIAS = [
    'Azuay', 'Bolívar', 'Cañar', 'Carchi', 'Chimborazo', 'Cotopaxi', 'El Oro',
    'Esmeraldas', 'Galápagos', 'Guayas', 'Imbabura', 'Loja', 'Los Ríos', 'Manabí',
    'Morona Santiago', 'Napo', 'Orellana', 'Pastaza', 'Pichincha', 'Santa Elena',
    'Santo Domingo de los Tsáchilas', 'Sucumbíos', 'Tungurahua', 'Zamora Chinchipe'
];

// tipo: MSP | IESS | FFAA | Otro
// nivel: I, II, III (referencial)
const HOSPITALES = [
    // Pichincha
    { provincia: 'Pichincha', nombre: 'Hospital de Especialidades Eugenio Espejo', ciudad: 'Quito', tipo: 'MSP', nivel: 'III' },
    { provincia: 'Pichincha', nombre: 'Hospital Carlos Andrade Marín', ciudad: 'Quito', tipo: 'IESS', nivel: 'III' },
    { provincia: 'Pichincha', nombre: 'Hospital San Francisco de Quito', ciudad: 'Quito', tipo: 'IESS', nivel: 'II' },
    { provincia: 'Pichincha', nombre: 'Hospital IESS Quito Sur', ciudad: 'Quito', tipo: 'IESS', nivel: 'II' },

    // Guayas
    { provincia: 'Guayas', nombre: 'Hospital de Especialidades Teodoro Maldonado Carbo', ciudad: 'Guayaquil', tipo: 'IESS', nivel: 'III' },
    { provincia: 'Guayas', nombre: 'Hospital del Día Dr. Efrén Jurado López', ciudad: 'Guayaquil', tipo: 'IESS', nivel: 'II' },
    { provincia: 'Guayas', nombre: 'Hospital General Guasmo Sur', ciudad: 'Guayaquil', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Guayas', nombre: 'Hospital de Especialidades Alfredo Paulson', ciudad: 'Guayaquil', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Guayas', nombre: 'Hospital de Durán', ciudad: 'Durán', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Guayas', nombre: 'Hospital de Milagro Dr. Federico Bolaños Moreira', ciudad: 'Milagro', tipo: 'MSP', nivel: 'II' },

    // Azuay
    { provincia: 'Azuay', nombre: 'Hospital Vicente Corral Moscoso', ciudad: 'Cuenca', tipo: 'MSP', nivel: 'III' },
    { provincia: 'Azuay', nombre: 'Hospital de Especialidades José Carrasco Arteaga', ciudad: 'Cuenca', tipo: 'IESS', nivel: 'III' },
    { provincia: 'Azuay', nombre: 'Hospital de Sigsig', ciudad: 'Sigsig', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Azuay', nombre: 'Hospital El Girón', ciudad: 'Cuenca', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Azuay', nombre: 'Hospital Paute', ciudad: 'Paute', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Azuay', nombre: 'Hospital Gualaceo', ciudad: 'Gualaceo', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Azuay', nombre: 'Hospital Santa Isabel', ciudad: 'Santa Isabel', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Azuay', nombre: 'Hospital Mariano Estrella', ciudad: 'Cuenca', tipo: 'MSP', nivel: 'I' },

    // Bolívar
    { provincia: 'Bolívar', nombre: 'Hospital Alfredo Noboa Montenegro', ciudad: 'Guaranda', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Bolívar', nombre: 'Hospital San Miguel', ciudad: 'San Miguel', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Bolívar', nombre: 'Hospital Chillanes', ciudad: 'Chillanes', tipo: 'MSP', nivel: 'I' },

    // Carchi
    { provincia: 'Carchi', nombre: 'Hospital Luis G. Dávila', ciudad: 'Tulcán', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Carchi', nombre: 'Hospital El Ángel', ciudad: 'El Ángel', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Carchi', nombre: 'Hospital San Gabriel', ciudad: 'San Gabriel', tipo: 'MSP', nivel: 'I' },

    // Cañar
    { provincia: 'Cañar', nombre: 'Hospital Homero C. Crespo', ciudad: 'Azogues', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Cañar', nombre: 'Hospital Luis Fernando Martínez', ciudad: 'Cañar', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Cañar', nombre: 'Hospital Darío Machuca Palacios', ciudad: 'La Troncal', tipo: 'MSP', nivel: 'I' },

    // Cotopaxi
    { provincia: 'Cotopaxi', nombre: 'Hospital Latacunga', ciudad: 'Latacunga', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Cotopaxi', nombre: 'Hospital Salcedo', ciudad: 'Salcedo', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Cotopaxi', nombre: 'Hospital Pujilí', ciudad: 'Pujilí', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Cotopaxi', nombre: 'Hospital Pangua', ciudad: 'Pangua', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Cotopaxi', nombre: 'Hospital Zumbahua', ciudad: 'Zumbahua', tipo: 'MSP', nivel: 'I' },

    // Chimborazo
    { provincia: 'Chimborazo', nombre: 'Hospital de Riobamba', ciudad: 'Riobamba', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Chimborazo', nombre: 'Hospital Alfonso Villagómez', ciudad: 'Riobamba', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Chimborazo', nombre: 'Hospital de Chunchi', ciudad: 'Chunchi', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Chimborazo', nombre: 'Hospital de Colta', ciudad: 'Colta', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Chimborazo', nombre: 'Hospital Alausí', ciudad: 'Alausí', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Chimborazo', nombre: 'Hospital Guamote', ciudad: 'Guamote', tipo: 'MSP', nivel: 'I' },

    // El Oro
    { provincia: 'El Oro', nombre: 'Hospital Teófilo Dávila', ciudad: 'Machala', tipo: 'MSP', nivel: 'II' },
    { provincia: 'El Oro', nombre: 'Hospital San Vicente de Paúl', ciudad: 'Machala', tipo: 'MSP', nivel: 'I' },
    { provincia: 'El Oro', nombre: 'Maternidad Ángela Loaiza Ollague', ciudad: 'Machala', tipo: 'MSP', nivel: 'II' },
    { provincia: 'El Oro', nombre: 'Hospital Santa Teresita', ciudad: 'Santa Rosa', tipo: 'MSP', nivel: 'I' },
    { provincia: 'El Oro', nombre: 'Hospital Arenillas', ciudad: 'Arenillas', tipo: 'MSP', nivel: 'I' },
    { provincia: 'El Oro', nombre: 'Hospital Huaquillas', ciudad: 'Huaquillas', tipo: 'MSP', nivel: 'I' },
    { provincia: 'El Oro', nombre: 'Hospital Piñas', ciudad: 'Piñas', tipo: 'MSP', nivel: 'I' },

    // Esmeraldas
    { provincia: 'Esmeraldas', nombre: 'Hospital de Esmeraldas', ciudad: 'Esmeraldas', tipo: 'IESS', nivel: 'II' },
    { provincia: 'Esmeraldas', nombre: 'Hospital San Lorenzo', ciudad: 'San Lorenzo', tipo: 'IESS', nivel: 'I' },

    // Galápagos
    { provincia: 'Galápagos', nombre: 'Hospital Básico Santa Cruz', ciudad: 'Puerto Ayora', tipo: 'MSP', nivel: 'I' },

    // Imbabura
    { provincia: 'Imbabura', nombre: 'Hospital San Vicente de Paúl', ciudad: 'Ibarra', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Imbabura', nombre: 'Hospital IESS Ibarra', ciudad: 'Ibarra', tipo: 'IESS', nivel: 'II' },

    // Loja
    { provincia: 'Loja', nombre: 'Hospital Isidro Ayora', ciudad: 'Loja', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Loja', nombre: 'Hospital Manuel Ygnacio Monteros', ciudad: 'Loja', tipo: 'IESS', nivel: 'II' },

    // Los Ríos
    { provincia: 'Los Ríos', nombre: 'Hospital de Babahoyo', ciudad: 'Babahoyo', tipo: 'IESS', nivel: 'II' },
    { provincia: 'Los Ríos', nombre: 'Hospital de Quevedo', ciudad: 'Quevedo', tipo: 'MSP', nivel: 'II' },

    // Manabí
    { provincia: 'Manabí', nombre: 'Hospital de Especialidades Portoviejo', ciudad: 'Portoviejo', tipo: 'MSP', nivel: 'III' },
    { provincia: 'Manabí', nombre: 'Hospital Básico Pedernales', ciudad: 'Pedernales', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Manabí', nombre: 'Hospital General de Chone', ciudad: 'Chone', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Manabí', nombre: 'Hospital General de Manta', ciudad: 'Manta', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Manabí', nombre: 'Hospital General Jipijapa', ciudad: 'Jipijapa', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Manabí', nombre: 'Hospital Básico de Rocafuerte', ciudad: 'Rocafuerte', tipo: 'MSP', nivel: 'I' },
    { provincia: 'Manabí', nombre: 'Hospital Básico San Andrés', ciudad: 'San Andrés', tipo: 'MSP', nivel: 'I' },

    // Morona Santiago
    { provincia: 'Morona Santiago', nombre: 'Hospital Macas', ciudad: 'Macas', tipo: 'MSP', nivel: 'II' },

    // Napo
    { provincia: 'Napo', nombre: 'Hospital General Tena', ciudad: 'Tena', tipo: 'MSP', nivel: 'II' },

    // Orellana
    { provincia: 'Orellana', nombre: 'Hospital Francisco de Orellana', ciudad: 'Puerto Francisco de Orellana', tipo: 'MSP', nivel: 'II' },

    // Pastaza
    { provincia: 'Pastaza', nombre: 'Hospital Puyo', ciudad: 'Puyo', tipo: 'MSP', nivel: 'II' },

    // Santa Elena
    { provincia: 'Santa Elena', nombre: 'Hospital de Ancón', ciudad: 'Ancón', tipo: 'IESS', nivel: 'I' },
    { provincia: 'Santa Elena', nombre: 'Hospital La Libertad', ciudad: 'La Libertad', tipo: 'MSP', nivel: 'II' },

    // Santo Domingo de los Tsáchilas
    { provincia: 'Santo Domingo de los Tsáchilas', nombre: 'Hospital General Santo Domingo', ciudad: 'Santo Domingo', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Santo Domingo de los Tsáchilas', nombre: 'Hospital IESS Santo Domingo', ciudad: 'Santo Domingo', tipo: 'IESS', nivel: 'II' },

    // Sucumbíos
    { provincia: 'Sucumbíos', nombre: 'Hospital General Nueva Loja', ciudad: 'Nueva Loja', tipo: 'IESS', nivel: 'II' },

    // Tungurahua
    { provincia: 'Tungurahua', nombre: 'Hospital Ambato', ciudad: 'Ambato', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Tungurahua', nombre: 'Hospital IESS Ambato', ciudad: 'Ambato', tipo: 'IESS', nivel: 'II' },

    // Zamora Chinchipe
    { provincia: 'Zamora Chinchipe', nombre: 'Hospital de Zamora', ciudad: 'Zamora', tipo: 'MSP', nivel: 'II' },
    { provincia: 'Zamora Chinchipe', nombre: 'Hospital de Yantzaza', ciudad: 'Yantzaza', tipo: 'MSP', nivel: 'I' }
];

module.exports = { PROVINCIAS, HOSPITALES };
