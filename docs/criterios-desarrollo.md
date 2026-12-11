# Criterios de desarrollo de PATNav

Acuerdo de trabajo establecido el 09/12/2026. Aplica a toda la aplicación y a futuras herramientas. Especifica la dirección del desarrollo; el [plan global](plan-optimizacion-global.md) distingue qué existe de lo que falta implementar. Punto de entrada para nuevas sesiones: [AGENTS.md](../AGENTS.md).

## 1. Un producto coherente

La aplicación debe acompañar la forma de trabajar del operador: identificar por dirección completa, revisar, seleccionar y ejecutar con pocos pasos. Automatizar lo determinista; cuando una decisión requiere criterio humano, mostrar información suficiente y una previsualización clara. No adivinar precios, datos fiscales o decisiones comerciales para evitar una pregunta.

Resolver patrones comunes una vez y reutilizarlos: buscadores, fechas, importes, tablas, selección de cliente/punto, mensajes, acceso SQL y trabajos en segundo plano. No es necesario unificar todas las pantallas en un solo formulario: compartir comportamiento e infraestructura, conservando diferencias funcionales justificadas. No introducir capas genéricas sin consumidores reales.

Toda mejora transversal debe identificar sus consumidores y cubrirlos o dejar una migración explícita. Una herramienta nueva debe usar la solución compartida disponible; no copiar el camino anterior por comodidad.

## 2. Fluidez y acceso a datos

- El renderizador presenta e interpreta entradas. Los servicios aplican reglas. La infraestructura gestiona SQL, procesos y ARCA. Mantener credenciales y acceso directo a la base fuera del renderizador.
- Dirección objetivo: puente SQL persistente y asíncrono compartido por los servicios, con conexiones reutilizadas y trabajos costosos fuera del hilo principal. No basta mover un proceso por consulta a otro hilo para eliminar su coste.
- Preparar lecturas por conjuntos y evitar consultas por cada fila cuando se puede recuperar el conjunto necesario. Agrupar trabajo no significa crear una transacción enorme ni ejecutar escrituras fiscales en paralelo.
- Limitar concurrencia y priorizar acciones del usuario sobre precargas, OCR y correos. No intentar pausar una transacción activa para atender otra tarea; aislar las colas cuando sea necesario.
- Cancelar o descartar consultas visuales obsoletas. No cancelar ni repetir ciegamente una escritura ya enviada porque la pantalla cambió o venció su espera.
- Reutilizar formateadores y evitar recalcular/renderizar tablas completas por cambios ajenos a sus datos. Medir antes de añadir memoización o virtualización.

## 3. Caché temporal, con límites claros

La caché acelera lecturas; SQL sigue siendo la fuente de verdad. Es compartida entre pantallas, acotada y en memoria: no debe persistir al cerrar la app. Su clave debe incluir entorno/base, contexto de usuario o permisos y parámetros relevantes. Limpiar al cerrar sesión o cambiar de contexto.

Valores iniciales propuestos, ajustables con mediciones:

| Información | Vigencia inicial | Condición |
| --- | --- | --- |
| Directorio de clientes/puntos/direcciones | 5 minutos | Conjunto suficiente para búsqueda local; respetar activos/inactivos y permisos. |
| Datos de consulta de cliente/punto | 5 minutos | Cargar lo necesario para operar; no el historial completo de todos los clientes. |
| Categorías, municipios, calles y catálogos poco variables | 15–30 minutos | Invalidación al modificarlos. |
| Precios y disponibilidad en previsualizaciones | Corta, según el flujo | Revalidación obligatoria al confirmar. |
| Saldos finales, numeración fiscal y validación de una escritura | Sin confiar en caché | Comprobar datos actuales en la operación. |

La vigencia se cuenta desde la consulta, no se renueva con cada lectura. Unificar solicitudes simultáneas del mismo dato y evitar que una respuesta anterior a un guardado repueble la caché con datos viejos. No cachear fallos como listas vacías exitosas. Liberar entradas para limitar memoria.

Cambiar una fecha de referencia puede recalcular localmente los abonos elegibles si el conjunto cargado cubre esa fecha. No reutilizar una lista previamente filtrada como si contuviera todo el historial. Si falta cobertura o venció la información, consultar nuevamente.

Después de guardar, invalidar las dependencias afectadas y recargar de SQL el estado necesario de la pantalla: ventas, movimientos, cobros y demás datos relacionados según la operación. Conservar esta comprobación para detectar cambios de otros equipos. Una carga pendiente anterior al guardado no cuenta como recarga posterior.

Los cambios de otro equipo no invalidan automáticamente la memoria local. Mantener vencimiento y recarga explícita/al volver a un contexto vencido; revalidar al confirmar. No prometer sincronización instantánea sin un mecanismo específico que la implemente.

Precargar catálogos y preparar infraestructura en segundo plano con baja prioridad. Cargar datos de clientes después de autenticar y según permisos. El inicio de sesión y las acciones del usuario tienen prioridad; evitar consultas masivas de movimientos al iniciar.

## 4. Búsquedas y formularios

- Buscar clientes por código, calle, número, observaciones del domicilio y localidad, conservando los criterios útiles del buscador de Movimientos. Mostrar la dirección completa y cliente/punto; no depender de razón social como identificador principal.
- Guardar el identificador seleccionado separado del texto de búsqueda. Seleccionar una sugerencia debe cargar los datos y cerrar las sugerencias una sola vez. No exigir un botón Cargar para repetir esa selección.
- Conservar filtros propios de cada contexto: por ejemplo, una referencia de ruta debe tener la ruta correspondiente. Compartir directorio no elimina esos requisitos.
- Mantener formularios visibles desde el inicio, con secciones seleccionables independientemente. Separar los controles que eligen el registro de los campos que lo modifican.
- En rutas, agrupar dirección/ruta de referencia y antes/después. Separarlos de la ruta actual y sus valores a cambiar. Reordenar las rutas afectadas de forma transaccional conservando orden y espaciado; no limitarse a mostrar una posición propuesta.
- Alta, Cambios y Bajas deben compartir organización, tamaños, alineación, selectores y validaciones compatibles. El correo de un punto pertenece a los datos del punto.
- Mostrar fechas completas como `DD/MM/AAAA`, con entrada de dígitos y calendario en español. Para períodos mensuales, mes/año. Mantener tipos y representación correctos en SQL/API y distinguir período, emisión fiscal y vencimientos.
- Importes con formato argentino y decimales. Interpretar correctamente coma decimal y separadores de miles; no redondear o truncar al editar, parsear OCR o guardar. Usar una política común de precisión monetaria.
- Evitar que una consulta borre campos, mueva el foco o deshaga cambios sin guardar. Mantener el período de abono independiente de cada ítem.

## 5. Previsualización y resultado visible

Antes de confirmar, mostrar qué registros y montos serán afectados. En operaciones de Movimientos, usar resaltado de fila para selecciones/períodos y guardado, manteniendo convenciones:

- CI ingresado/seleccionado: marca naranja visible a la derecha, sin agregar un recuadro azul ni colorear toda la fila solo por esa coincidencia.
- Períodos de abono: escala coherente compartida entre ventas, movimientos y cobros relacionados; reservar el verde intenso para lo efectivamente guardado.
- Notas de crédito: diferenciación suave roja dentro de la misma tabla; estado `N`, sin mostrarlas como facturas pendientes ni crear una tabla separada solo por estilo.
- Eliminación: previsualizar y resaltar las filas a eliminar de las categorías seleccionadas; identificar cliente/punto.

El color debe acompañarse de etiquetas/estados cuando sea necesario para entender el resultado. No usar advertencias rojas para situaciones informativas normales. Quitar avisos que quedaron resueltos al guardar. Mantener una indicación clara del resultado confirmado sin agregar banners redundantes.

En lotes, informar cantidades realmente guardadas, pendientes, omitidas y con error. Un resultado parcial no es éxito total. Separar “ARCA autorizó”, “se guardó en NAVIERA” y “correo enviado”; enviado no demuestra entrega al destinatario.

## 6. Integridad del negocio y automatización

- Respetar compatibilidad con procedimientos legacy y dispositivos móviles. `NULL`, cadena vacía, estados y campos calculados pueden tener efectos distintos. No normalizarlos indiscriminadamente.
- Tratar identidad de venta, movimiento físico, comprobante de cobro y factura pagada como conceptos distintos. Al renumerar, actualizar las dependencias correspondientes; no cambiar la factura pagada porque cambió el recibo.
- Mantener la clasificación fiscal y el tipo de facturación por cliente/punto. En CC, respetar `tipo_fact_ctacte`, período mensual y precios de lista conforme al flujo vigente. Las excepciones comerciales confirmadas no se extrapolan a otros clientes.
- `VentasItems.litros_abonados` conserva el valor por unidad: el sistema legacy aplica la cantidad. Evitar multiplicarla dos veces. La validación de dispensers admite abonos/alquileres `tipo_item` A/Q en los flujos correspondientes.
- Al actualizar pagos, marcar facturas pagadas `P` y NC sin clasificar `N`; una NC no es un cobro. Respetar las reglas de selección que excluyen comprobantes con estados `P`, `N` o `E` cuando corresponde.
- Numeración fiscal: ARCA determina el último autorizado por tipo/punto; considerar también reservas locales para no colisionar. Actualizar `Talonario.ult_numero` de forma monotónica en todos los caminos que generan/regularizan, especialmente FA/FB-8. No reconstruirlo solo con facturas que aún existen en `Ventas`: convertir a NC no libera números. Ver [antecedente y corrección](fiscal-numeracion-2026-10-22.md).
- ARCA y SQL no forman una única transacción. Conservar solicitud, respuesta e identidad para recuperar un autorizado no guardado; ante incertidumbre, conciliar antes de emitir otra vez. Una Idempotency-Key identifica la misma operación, no otro lote o comprobante nuevo.
- Autorizar secuencialmente dentro de cada serie. Guardar y registrar progreso por factura; detener la serie ante resultados inciertos. Un lote puede actualizar máximos al finalizar si conserva coherencia y recuperación ante interrupción; no depender únicamente de que llegue al final.
- Separar generación/guardado de correos y PDFs en segundo plano según el flujo. Reintentar tareas externas solo con identificación y comprobación que eviten duplicados. No modificar destinatarios ni reenviar lotes por una optimización técnica.

## 7. Entrega y documentación

Cada cambio debe poder explicarse por su efecto en la operación. Para modificaciones transversales registrar: causa, consumidores, implementación, comprobaciones, limitaciones y reversión. No hace falta un registro extenso por cada retoque de texto.

Validar en un entorno aislado las reglas y errores relevantes. Para rendimiento comparar operaciones equivalentes antes/después: búsqueda, selección, cambio de fecha, guardado y lote. Registrar plataforma y modo de ejecución; incluir Windows empaquetado cuando se afirme una mejora en Windows. Diferenciar fallos previos de los introducidos.

Mantener documentación y comandos portables, con secretos fuera de git. Las reglas viven en estos documentos versionables, no solamente en un chat o una memoria personal. Para continuar desde otro equipo, sincronizar también estos archivos junto con el código.
