# Eliminacion completa por CI

La eliminacion ya no depende de que exista una cabecera en MovFisicos.
El mismo alcance se utiliza en la vista previa y en la transaccion de borrado.

## Alcance

- Movimiento fisico por tipo, prefijo y numero, con items y equipos.
- Ventas con esa identidad y ventas vinculadas mediante numero_ci.
- Cobro con esa identidad, sus aplicaciones, y aplicaciones vinculadas
  mediante numero_ci o a las ventas que se eliminan.
- Recibos de esas aplicaciones solo cuando no conservan otras aplicaciones.
- Retenciones y CobrosImportes dependientes de los recibos eliminados.
- Recalculo de P/NULL en las facturas sobrevivientes cuyo pago se retiro.
  No se cambian los estados N/E ni las notas de credito.

El cliente y punto siguen siendo obligatorios. Si el CI identifica registros
de otro cliente/punto, se bloquea antes de borrar. Una venta fiscal FA/FB o
nota de credito vinculada al CI sigue bloqueando la eliminacion; tambien
se protege cualquier venta con CAE. Un cobro CI puede eliminarse aunque
pagara una factura fiscal: esa factura se conserva y recupera su saldo.

Todo se ejecuta con XACT_ABORT y una transaccion, sin deshabilitar claves
foraneas. La interfaz muestra cantidades, ventas y aplicaciones afectadas;
resalta las filas correspondientes y confirma las cantidades eliminadas.
Las transferencias bancarias no se borran ni se cambian de estado.

## Seleccion de tipos

"Eliminar todo" comienza marcado. Al desmarcarlo aparecen casillas
independientes para Ventas, Movimientos y Cobros, inicialmente sin marcar.
Se puede seleccionar cualquier combinacion; una seleccion vacia no permite
eliminar. La seleccion se envia tanto a la vista previa como al borrado y
forma parte de la identidad de la vista previa para no reutilizar un alcance
anterior mientras se recalculan los datos.

Eliminar ventas exige quitar sus aplicaciones por integridad referencial,
pero si Cobros no esta seleccionado, los recibos y retenciones se conservan.
Seleccionar solo Cobros mantiene las ventas y los movimientos. La proteccion
fiscal se aplica si se intenta borrar la venta fiscal o su movimiento;
no impide quitar exclusivamente un cobro y reabrir el saldo de la factura.

## Verificacion

`PATNAV_TEST_DELETE_SQL=1 node --test tests/movement-deletion.test.js`

Las pruebas SQL clonan solamente la estructura de las tablas en un esquema
aislado y ejecutan rollback al finalizar cada caso. No borran registros de
las tablas reales. La consulta de un CI real sin movimiento fisico se probo
exclusivamente como vista previa.

Se genero el build de Vite. El chequeo global de TypeScript sigue mostrando
errores anteriores en otras secciones y lineas no modificadas de Movimientos.
Reiniciar Electron para cargar el nuevo backend.

## Fluidez de la pantalla

La vista previa y la transaccion siguen comprobando titularidad, dependencias,
facturas fiscales y claves foraneas. Se eliminaron las lecturas redundantes y
las busquedas que recorrían tablas completas por `numero_ci`:

- Indices agregados en `scripts/optimize-movement-deletion.sql` para Ventas y
  CobrosAplicados por CI, y para las aplicaciones por comprobante de cobro.
- La vista previa se ejecuta en un worker separado. La ventana de Electron
  permanece disponible mientras SQL responde.
- Al confirmar, la transaccion protegida vuelve a validar bajo bloqueos, pero
  ya no ejecuta una segunda vista previa sin bloqueos.
- La interfaz espera 160 ms y descarta las consultas intermedias al editar un
  CI, de modo que no se acumula una consulta por cada tecla.

En una vista previa real de CI con cobro y sin movimiento físico, la consulta
bajó de aproximadamente 3,1 s a 0,13–0,19 s tras aplicar los índices. Es una
medición de lectura: no se eliminó ni modificó ningún comprobante durante la
prueba.
