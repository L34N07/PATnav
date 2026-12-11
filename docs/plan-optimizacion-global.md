# Plan global de rendimiento y coherencia

Estado inicial documentado el 09/12/2026. Guía: [criterios de desarrollo](criterios-desarrollo.md); entrada para agentes: [AGENTS.md](../AGENTS.md).

## Alcance y estado real

El objetivo es compartir mejoras entre toda la aplicación, incluyendo funcionalidades nuevas. La implementación será incremental para poder comparar resultados y preservar reglas comerciales. La migración no se considera global hasta cubrir sus consumidores.

Este documento establece el plan; su creación no implementa el puente unificado, la caché ni la migración de pantallas. Hay cambios previos de Abonos preparados en el árbol de trabajo; conservarlos y verificar su estado antes de integrarlos. No asumir que lo presente en Linux está instalado o probado en Windows.

## Diagnóstico de partida

| Área | Evidencia en el código | Implicación |
| --- | --- | --- |
| Puente existente | `PythonBridge` en `main.js`; bucle de comandos y pool en `script.py` | Ya hay infraestructura persistente aprovechable; no toda la aplicación la usa. |
| Repositorios SQL | `PythonOdbcSqlServer` en `scripts/arca/local-sql-server.js` usa `spawnSync` | Inicia un proceso por consulta y bloquea el hilo que lo invoca. |
| Windows empaquetado | `main.js` configura `script.exe`; `package.json` lo construye con PyInstaller `--onefile` | El coste de iniciar repetidamente el ejecutable puede ser mayor; falta medirlo en Windows real. |
| Movimientos | `refreshAuxiliaryData` en `MovimientosView.tsx` consulta cuenta, ventas pendientes, abonos y facturas para NC | Varias lecturas por interacción; `Promise.all` no evita el bloqueo de llamadas internas síncronas. Conservar la recarga después de guardar. |
| Abonos | `run-abono-worker.js` / `abono-worker-runtime.js` separan tareas del proceso principal; el runtime sigue usando el adaptador SQL por consulta | El aislamiento preparado ayuda a la interfaz, pero aún no resuelve el coste global de acceso SQL. |
| Búsquedas | Distintas pantallas reutilizan o replican consultas de clientes/puntos | Conviene un directorio compartido con filtros por contexto y protección contra respuestas tardías. |

Las mediciones previas en Linux identificaron coste de procesos y bloqueo del event loop. Son indicios útiles, no un benchmark del ejecutable Windows ni una prueba de que todo el retraso sea SQL. Volver a registrar valores comparables antes de cada etapa de implementación.

## Etapas de implementación

### 1. Acceso SQL compartido sin bloqueo

Estado: **pendiente** como solución global.

- Inventariar comandos del puente persistente y repositorios que usan procesos por consulta. Definir un contrato asíncrono compatible con ambos entornos.
- Reutilizar/consolidar infraestructura persistente; aislar SQL y tareas pesadas del hilo principal. Evitar crear un nuevo proceso por operación como arquitectura definitiva.
- Definir límites, prioridad y separación de trabajo interactivo/frente a tareas de fondo. Una cola única no debe dejar login o búsquedas esperando detrás de OCR/correos.
- Asegurar protocolo de respuestas identificadas, errores diferenciados, rollback y limpieza de conexiones tras fallos. Una respuesta perdida después de un commit requiere conciliación, no repetir la escritura.
- Migrar repositorios y handlers por grupos, revisando consumidores de métodos que pasan de síncronos a asíncronos. Mantener reglas, transacciones y verificaciones fiscales.

Aceptación: interacciones siguen respondiendo durante lecturas/lotes; baja el número de arranques de procesos; no quedan nuevas llamadas SQL bloqueantes en el proceso principal. Probar pérdida del puente, reconexión de lectura y resultado incierto de escritura. Verificar empaquetado y funcionamiento Windows/Linux.

### 2. Caché y búsqueda compartidas

Estado: **pendiente**.

- Servicio central de memoria con TTL, límite de tamaño, claves por contexto, solicitudes simultáneas unificadas e invalidación protegida frente a respuestas viejas.
- Directorio de cliente/punto con dirección completa, observaciones y datos mínimos para filtrar. No cargar toda la contabilidad ni filtrar localmente solo los primeros resultados de una consulta limitada.
- Conservar coincidencias por texto, números y direcciones; distinguir activos/inactivos y referencias con ruta. Usar los mismos criterios en todos los selectores compatibles.
- Crear selección reutilizable con texto e identidad separados, selección única y descarte de respuestas obsoletas.
- Precarga de baja prioridad después de autenticar para datos de clientes; limpieza al salir/cambiar entorno. Infraestructura y catálogos apropiados pueden prepararse antes.

Aceptación: seleccionar una vez no vuelve a sugerir el mismo cliente; una consulta lenta anterior no pisa la selección. Reutilizar lecturas dentro del TTL, consultar al vencer e invalidar tras cambios de cliente/punto/ruta. Comprobar cambios externos al recargar y en validaciones de guardado.

### 3. Datos por cliente y respuesta visual

Estado: **pendiente**.

- Compartir un conjunto de datos por cliente/punto para las operaciones que lo necesitan, con cobertura de fechas explícita. Recalcular abonos elegibles sin SQL cuando la información sigue vigente y cubre la fecha.
- Conservar la recarga real posterior al guardado, agrupando consultas cuando convenga. No quitar la comprobación para mejorar un contador de rendimiento.
- Revisar renderizados, formateadores, solicitudes duplicadas y estabilidad del foco. Aplicar patrones compartidos de resaltado, previsualización y resultado.
- Extender organización de secciones y selectores a Alta/Cambios/Bajas y pantallas equivalentes, conservando diferencias funcionales.

Aceptación: cambios de fecha locales no generan consultas redundantes; guardar confirma el estado actual de SQL. Tablas, importes y selecciones siguen correctos; no se pierden entradas ni reglas de color/NC.

### 4. Preparación de lotes y tareas de fondo

Estado: **parcial en Abonos** por el trabajo previo de workers/cola de correos; preparación SQL agrupada y alcance global **pendientes**. No equivale a validación en Windows.

- Recuperar candidatos, dispensers, ítems, precios y comprobantes existentes con lecturas por conjuntos, evitando consultas repetidas por factura.
- Mantener validación actual antes de confirmar, secuencia por serie fiscal, guardado y recuperación por factura, y actualización monotónica de talonarios.
- Completar facturación sin esperar los correos. Mostrar progreso y resultados parciales; conservar cola recuperable donde una tarea debe sobrevivir al cierre. La caché de consultas sigue siendo temporal.
- Revisar el mismo patrón para CC, Facultad, regularización y otros lotes. Reutilizar servicios y evitar flujos fiscales alternativos.

Aceptación: menos procesos/lecturas para un lote equivalente; UI utilizable; interrupción recuperable sin facturas duplicadas, números reutilizados ni correos repetidos. No envolver todas las autorizaciones externas en una supuesta transacción SQL única.

## Cobertura a revisar durante la migración

Estas filas son un inventario inicial, no una afirmación de implementación. Al cerrar una etapa, registrar consumidores migrados y pendientes.

| Pantallas/funciones | Elementos compartidos a revisar |
| --- | --- |
| Login, inicio, navegación y permisos | Prioridad interactiva, arranque del puente, contexto y limpieza de caché. |
| Clientes/Pagos, irregularidades y autorización pendiente | Acceso SQL, actualización de estados, numeración y refresco. |
| Alta/Cambios/Bajas | Búsqueda, formularios, calles, dispensers, rutas e invalidación de dependencias. |
| Movimientos: movimiento, cobro, Venta CI, factura, eliminación y NC | Conjunto por cliente, fechas, previsualización, estados, importes y guardado. |
| Dispensers | Selección, disponibilidad actual, A/Q, cambios y retiro. |
| Transferencias, retenciones y comprobantes | Búsqueda, selección, decimales, aplicaciones, OCR y prioridades. |
| Abonos, CC y Facultad | Preparación por conjuntos, reglas comerciales, autorización, recuperación y progreso. |
| Correos y PDFs | Cola de fondo, resultados verificables y destinatarios correctos. |
| Préstamos/Devoluciones, Hoja de Ruta y Facturas Atrasadas | Compatibilidad legacy, lecturas, cálculos y refresco tras modificaciones. |
| Tablas de Transferencias y Admin Panel | Permisos, selectores compartidos e invalidación de catálogos/contexto. |

## Registro de avance

| Fecha | Cambio | Validación y límites | Próximo paso |
| --- | --- | --- | --- |
| 09/12/2026 | Criterios globales, instrucciones para agentes y plan persistidos en el repositorio. | Documentación; no modifica SQL, ARCA ni comportamiento de ejecución. No implica build Windows. | Implementar etapa 1, comenzando por inventario de consumidores y medición comparable. |
| 09/12/2026 | [Validación del árbol actual](validacion-2026-12-09.md), sin cambios de código. | Build correcto en Linux; 63 casos aprobados y 10 omitidos. TypeScript conserva los mismos 10 diagnósticos de HEAD. Windows revisado estáticamente, sin ejecutar instalador. | Resolver errores de tipos como tarea diferenciada y verificar ejecución/empaquetado en Windows real; mantener pendiente la migración global. |

En cada avance añadir una fila breve con archivos/consumidores cubiertos, comprobaciones y pendientes. Si cambia el alcance, actualizar el estado de la etapa. No marcar una migración completa por haber corregido solo su primer consumidor.
