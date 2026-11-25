# Correccion de numeracion fiscal FA/FB-8

## Diagnostico

El 22/10/2026 ARCA informo ultimo FA/8 = 14520, proximo = 14521.
La consulta de FA/8-14520 devolvio CAE 86428333389825, CUIT 30716193450,
importe 9000 y fecha 18/10/2026. En NAVIERA ese cliente (2476/1) tiene
NA/8-3 por 9000, CAE 86428614915189, fecha 20/10/2026.

El flujo legacy transforma la identidad de la venta al emitir la NC. La
sincronizacion anterior asignaba a FA/FB-8 el MAX(numero) de las ventas que
seguian con CAE, incluso si eso hacia retroceder Talonario. Al desaparecer
FA/8-14520 de Ventas, ese maximo paso a 14519. Se reutilizo 14520 para
2227/1, CI 469111, por 18000, aun sin autorizar. ARCA no reutiliza un
numero anulado. No corresponde copiarle el CAE de la factura de 2476/1.

Tambien estaban pendientes 14521 (2227/2), 14522 (332/1), 14523 (2683/1)
y 14524 (761/1). El lote empezaba por 14520 y chocaba con 14521 ocupada.

## Cambio

- Talonario nunca retrocede por sincronizacion. Para FA/FB-8 se conservan
  ademas los numeros reservados localmente sin CAE.
- El trigger considera inserted y deleted: una conversion a NC o borrado
  no libera un numero ya usado. No devuelve result sets.
- La cola consulta ARCA y atiende primero la pendiente que ocupa su
  proximo numero, siempre dentro de las facturas seleccionadas. Luego
  renumera las restantes a lugares libres. No autoriza fuera del rango.
- El preflight automatico reutiliza la misma cola y correccion de fecha.
- La migracion transaccional existente conserva VentasItems,
  CobrosAplicados, Cobros y movimientos relacionados. El vencimiento local
  no cambia; solo se corrige fecha_operacion cuando ARCA lo requiere.
- Ante rechazo o fallo de guardado se detiene esa serie, sin seguir emitiendo.

## Verificacion y reversibilidad

Pruebas aisladas: `node --test tests/fiscal-authorization.test.js`.
No llaman ARCA ni modifican la base real.

Las autorizaciones fiscales reales no se revierten borrando filas. Requieren
NC si fueran incorrectas. Antes de regularizar estas cinco ventas se debe
guardar snapshot de las tablas afectadas, trigger y Talonario, y registrar
cada respuesta de ARCA antes de guardar la autorizacion local.

Revertir codigo: cambios acotados a fiscal-talonario-sync.js,
fiscal-backlog-authorization-service.js y pending-fiscal-preflight.js.
No reinstalar el trigger anterior: reproduce el retroceso del talonario.

## Regularizacion realizada

El 22/10/2026 se autorizaron y guardaron las cinco pendientes:

| Cliente/punto | Numero anterior | FA/8 autorizada | Importe | CAE |
| --- | --- | --- | --- | --- |
| 2227/2 | 14521 | 14521 | 27000 | 86439017554218 |
| 332/1 | 14522 | 14522 | 9000 | 86439017559284 |
| 2683/1 | 14523 | 14523 | 18000 | 86439017564245 |
| 761/1 | 14524 | 14524 | 18000 | 86439017568383 |
| 2227/1 | 14520 | 14525 | 18000 | 86439017572474 |

La ultima fila migro tambien Cobros y CobrosAplicados a FA/8-14525.
Se conservaron importes, aplicaciones, numeros CI y vencimientos locales.
Los movimientos fisicos no cambiaron. Emision fiscal: 22/10/2026;
vencimiento CAE: 01/11/2026. Las cinco mantienen estado P y saldo cero.

Respaldo, solicitudes, respuestas, resultado y verificacion en
`records/fiscal-fa8-2026-10-22/`. El script de ejecucion puntual es
`scripts/arca/regularize-fa8-october-2026.js`; sin `--apply` solo verifica
y prueba la migracion con rollback. Su validacion impide repetir el lote
una vez autorizado.

Verificacion final: FA/8 ultimo 14525, proximo 14526; FB/8 ultimo 4787,
proximo 4788. Ambos talonarios coinciden con ARCA. No quedaron pendientes
FA/FB en los puntos 7 y 8 al finalizar.
