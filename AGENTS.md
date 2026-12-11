# Guía de trabajo de PATNav

Estas instrucciones se aplican a todo el repositorio, en Linux y Windows, a funcionalidades existentes y nuevas. Las instrucciones actuales del usuario prevalecen. Antes de cambiar comportamiento, leer [los criterios de desarrollo](docs/criterios-desarrollo.md) y consultar [el plan global y su estado](docs/plan-optimizacion-global.md).

## Objetivo del producto

PATNav permite operar La Naviera sobre una base SQL Server compartida con un sistema legacy y dispositivos móviles. Priorizar una operación ágil, comprensible y fiable: menos pasos manuales, información visible y datos coherentes entre equipos. Optimizar sin quitar controles de integridad ni cambiar reglas comerciales por conveniencia técnica.

## Cómo desarrollar

- Investigar la causa y los consumidores de una función antes de modificarla. Buscar componentes, consultas y servicios existentes antes de crear otro equivalente.
- Resolver las necesidades repetidas en una capa compartida. Al cambiar un contrato compartido, revisar todos sus consumidores. Una migración puede ser gradual; documentar qué falta, sin presentar un arreglo de una pantalla como global.
- Mantener la misma lógica comercial en ambos sistemas operativos. Encapsular diferencias de rutas, ejecutables y empaquetado en infraestructura; evitar caminos funcionales divergentes.
- No añadir SQL, OCR, llamadas de red o procesos síncronos que bloqueen el hilo principal de Electron o la interfaz. Declarar una función `async` no elimina el bloqueo de `spawnSync`.
- Usar caché temporal compartida para lecturas reutilizables, con vencimiento, invalidación y control de respuestas obsoletas. Después de una modificación, releer los datos afectados desde SQL para confirmar el resultado y recoger cambios de otros equipos.
- Validar contra datos actuales al guardar, cobrar, eliminar o autorizar. Nunca decidir un saldo, disponibilidad, duplicidad o número fiscal exclusivamente con caché.
- Conservar la entrada del usuario durante las consultas. Una selección debe funcionar con un clic; una respuesta antigua no debe volver a mostrar sugerencias ni reemplazar la selección actual.
- Agrupar campos por intención: selección del cliente/punto, información actual, cambios propuestos, referencia y resultado. Aplicar el mismo patrón en Alta, Cambios, Bajas y pantallas equivalentes.
- Mostrar éxito únicamente cuando se confirma la operación correspondiente. Distinguir autorización fiscal, guardado local y correo; permitir recuperación sin duplicar facturas ni pagos.

## Datos y operaciones sensibles

- Respetar el esquema legacy, claves compuestas, campos vacíos frente a `NULL`, estados y dependencias. Investigar los consumidores legacy/móviles antes de cambiar su significado.
- Guardar modificaciones relacionadas en transacciones. Comprobar filas afectadas y resultado; no convertir una salida inválida del puente en éxito ni repetir automáticamente una escritura de resultado incierto.
- En operaciones fiscales, preservar identidad, idempotencia, recuperación y actualización de `Talonario.ult_numero`. Un número autorizado o convertido a NC no se libera. Prestar especial atención a FA/FB punto 8; consultar las reglas del documento enlazado.
- No usar producción como prueba de una mejora técnica. Emitir facturas/NC, enviar correos o corregir/borrar datos reales requiere estar dentro del pedido autorizado; no pedir confirmación nuevamente si ese alcance ya está autorizado.
- Para correcciones reales, conservar evidencia y valores anteriores en `records/`, sin credenciales. Separar los respaldos de datos de la reversión del código; un efecto fiscal externo no se revierte con un rollback local.

## Validación y continuidad

- Revisar `git status` y conservar cambios existentes del usuario. No mezclar una tarea acotada con una reescritura o limpieza ajena.
- Probar lo que pueda fallar: reglas, integridad, concurrencia, caché y recuperación. Los retoques visuales/documentales simples no requieren tests que reproduzcan la implementación.
- Para cambios de rendimiento, medir antes/después y separar tiempo de SQL, arranque de procesos y renderizado. Una prueba Linux no demuestra el comportamiento del ejecutable Windows.
- Usar scripts portables y rutas relativas/configurables. No guardar rutas personales ni secretos como requisito de ejecución.
- Al cerrar una etapa, actualizar el plan con alcance real, validación, limitaciones y siguiente paso. Distinguir código preparado, probado, empaquetado y verificado en cada plataforma.
- Explicar al usuario qué cambió y qué efecto tiene, sin afirmar que quedó desplegado, sincronizado o probado donde no lo está.

## Mapa inicial

- `main.js`, `preload.js`, `script.py`: Electron, IPC y puente Python/SQL.
- `src/components/admin/views/`, `src/components/`, `src/hooks/`: pantallas y elementos de interfaz reutilizables.
- `scripts/arca/`: servicios de facturación, repositorios y acceso SQL; el nombre de la carpeta no implica que todas sus funciones llamen ARCA.
- `tests/`: verificaciones existentes; consultar `package.json` para comandos de desarrollo y build.
- `docs/`: decisiones y documentación técnica; `records/`: evidencia de operaciones concretas. Los registros históricos no sustituyen las reglas actuales ni autorizan repetir operaciones.
