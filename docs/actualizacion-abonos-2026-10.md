# Actualización de abonos — octubre de 2026

## Base de referencia: abonos facturados en octubre

Filtro: vencimiento en octubre de 2026, facturas `FA`, `FB` o `FC` con prefijo 4 o 7, sin cuenta corriente ni contado. La tabla representa la facturación histórica; los cambios posteriores de abono no la modifican.

| Precio | Clientes distintos | Relaciones cliente–entrega | Unidades | Comprobantes |
|---:|---:|---:|---:|---:|
| $28.000 | 1 | 1 | 1 | 1 |
| $29.000 | 2 | 2 | 2 | 2 |
| $30.000 | 6 | 6 | 6 | 6 |
| $31.000 | 1 | 1 | 1 | 1 |
| $32.000 | 31 | 31 | 35 | 31 |
| $33.000 | 3 | 3 | 3 | 3 |
| $35.000 | 150 | 154 | 157 | 154 |
| $36.000 | 528 | 572 | 610 | 572 |
| $45.000 | 6 | 8 | 10 | 8 |
| $48.000 | 1 | 1 | 1 | 1 |
| $54.000 | 3 | 3 | 3 | 3 |
| $56.000 | 1 | 1 | 3 | 1 |
| $72.000 | 1 | 1 | 1 | 1 |

## Cambio efectivo

- Se actualizaron **38 dispensers activos**, correspondientes a **34 clientes**, al abono **22 — AESP35-4** (precio de lista: **$35.000**).
- No se modificaron facturas históricas ni líneas de `VentasItems`.
- El cambio se hizo en `Dispenser.cod_abono_o_alquiler`; impactará en las próximas facturaciones.

## Criterio aplicado

1. Facturas `FA`, `FB` o `FC` con prefijo **4** o **7**.
2. Vencimiento durante octubre de 2026.
3. Abonos con precio de octubre menor o igual a $33.000, excluyendo $30.000.
4. Clientes que no son cuenta corriente ni contado.
5. Al menos dos meses calendario consecutivos con el mismo precio hasta octubre.
6. Se excluyeron expresamente los abonos `A9300-3` (ítem 12) y `10A-7` (ítem 24).

## Casos excluidos / pendientes

| Cliente | Situación de octubre | Detalle | Motivo |
|---|---|---|---|
| Walter Cautellier (1860) | A9300-3, $28.000 | Dispenser 1432, ítem 12 | Excluido inicialmente; luego migrado al ítem 28 por instrucción posterior. |
| CF (3031) | 10A-7, $32.000 | Dispenser 1849, ítem 24; cinco meses continuos a $32.000 desde junio | Abono excluido expresamente. |
| Mangarella Silvia Beatriz (3056) | AESP32-4, $32.000 | Dispenser 1047, ítem 23; un mes continuo a este precio | No cumple los dos meses con el mismo precio. |
| CF (2979) | AESP32-4, $32.000 | Factura de octubre con ítem 23; seis meses continuos a $32.000 desde mayo | No tiene dispenser activo asignado, por lo que no se actualizó. |

## Aclaración de trazabilidad

Hubo una actualización inicial basada en un filtro incompleto de tipos de factura. Fue revertida por completo antes de aplicar el cambio efectivo registrado arriba.

## Segunda actualización: abonos de $35.000

- Se migraron **152 dispensers activos**, de **145 clientes**, al ítem **13 — A9500-4** (precio de lista: **$38.000**).
- Criterio: abonos facturados a $35.000, vencidos en octubre de 2026, en facturas `FA`, `FB` o `FC` con prefijo 4 o 7, sin cuenta corriente ni contado, y con al menos dos meses consecutivos a ese precio.
- No se modificaron comprobantes históricos.

### Excluidos o pendientes de esta segunda actualización

| Cliente | Situación | Tratamiento |
|---|---|---|
| Cansillieri Bryan Ismael (3055) | Un mes a $35.000, desde octubre | Excluido por el criterio solicitado. |
| CF (2827) | Elegible, pero sin dispenser activo | Pendiente de asignación de dispenser. |
| CF (2847) | Elegible, pero sin dispenser activo | Pendiente de asignación de dispenser. |
| CF (2918) | Elegible, pero sin dispenser activo | Pendiente de asignación de dispenser. |
| Parque Tomografías Computadas SA (2987) | Elegible por su factura de octubre, pero su dispenser activo 753 ya tenía el ítem 15 — A9000-6 | No se sobrescribió esa asignación distinta. |

## Tercera actualización: casos con un mes a $36.000

- Se mantuvieron sin cambios los abonos a $36.000 con dos o más meses consecutivos a ese precio.
- Se migraron al ítem **21 — AESP36-4** (precio de lista: **$36.000**) los cinco dispensers activos que llevaban sólo un mes a $36.000:
  - CF (3026), dispenser 1939.
  - González Cecilia del Valle (3061), dispenser 1061.
  - López Salomón Matías Alejandro (3059), dispenser 1556.
  - Marcantonio Deportes S.R.L. (3054), dispenser 1235.
  - Pérez Carolina Mabel (3052), lugar de entrega 2, dispenser 1705.
- Rodríguez Johana Soledad (3060) también llevaba un mes a $36.000, pero no tiene dispenser activo. No se creó una asignación nueva; queda pendiente.
- No se modificaron comprobantes históricos.

## Cuarta actualización: Walter Cautellier (1860)

- Por instrucción posterior, se migró el dispenser activo **1432** del cliente **1860 — Walter Cautellier** desde el ítem **12 — A10500-3** al ítem **28 — AESP32-3**.
- Ambos abonos tienen precio vigente de **$32.000**. El cambio reemplaza la exclusión inicial de este cliente; no modifica su factura histórica de octubre, emitida a $28.000 bajo la denominación anterior del ítem 12.
- Verificación posterior: dispenser 1432, cliente 1860, ítem 28, AESP32-3, $32.000.

## Quinta actualización: migración de ítem 10 a ítem 24

- Por instrucción posterior, se migraron todos los dispensers activos asignados al ítem **10 — 10A5142-7** al ítem **24 — 10A-7**.
- Alcance verificado: **3 dispensers activos**: 895 (Rossini, cliente 1002), 1603 (George Mónica Virginia, cliente 784) y 1779 (Franca Ghiotto, cliente 2190).
- El ítem 24 se verificó a **$36.000**, igual que el ítem 10 al momento del cambio; por ello, este movimiento no altera el importe proyectado por esas tres unidades.
- Verificación posterior: los tres dispensers quedaron en el ítem 24.

## Sexta actualización: lista de precios de Gramajo Mariela Carolina (2859)

- Se cambió la lista de precios asignada al cliente **2859 — Gramajo Mariela Carolina** de la lista **2 — L2-7300** a la lista **1 — L1-9000**.
- La lista estaba configurada en la ficha del cliente. Su lugar de entrega 1 tiene lista `0`, por lo que hereda la lista del cliente.
- Verificación posterior: lista de cliente 1, lista de lugar 0, lista efectiva 1.

## Séptima actualización: lista de precios de clientes con lista 3

- Se migraron las listas configuradas en los lugares de entrega de **CF. (298), lugar 1**, y **CF (2889), lugar 1**, desde la lista **3 — L3-6900** a la lista **15 — L15-8500**.
- Los dos clientes permanecen con su abono **22 — AESP35-4**, a $35.000; este cambio sólo afecta la lista de precios de los contenidos/ventas adicionales.
- Verificación posterior: ambos lugares de entrega quedaron con lista 15.

## Octava actualización: lista de precios de clientes con lista 5

- Se migró la lista configurada en las fichas de **CF (394)** y **E: Rodrigo (1032)** desde la lista **5 — L5-6400** a la lista **3**.
- Ambos lugares de entrega 1 tenían lista `0` y continúan heredando la configuración del cliente.
- Verificación posterior: lista de cliente 3, lista de lugar 0 y lista efectiva 3 para ambos clientes.
- La denominación vigente de la lista 3 se verificó como **L3-7000** al momento del cambio.

## Novena actualización: lista de precios de Nuevo Hans SAS (2899)

- Se cambió la lista de precios asignada al cliente **2899 — Nuevo Hans SAS** desde la lista **11 — CC11-7000** a la lista **10 — CC10-6800**.
- El lugar de entrega activo 1 tiene lista `0`, por lo que hereda la lista asignada al cliente.
- Verificación posterior: lista de cliente 10, lista de lugar 0 y lista efectiva 10. No se modificó el abono.

## Décima actualización: consolidación de cuentas corrientes en listas 10 y 11

- Se migraron a la lista **10 — CC10-6800** las fichas de **Clínica Casa Grande SRL (593)**, **Indiana SACIFI (882)**, **Hermanas Dominicas del Santísimo N. Jesús (941)** y **B y V Transportes S.R.L. (1733)**.
- **Registro Civil de la Provincia de Tucumán (104)** se migró a la lista **11 — CC11-7000**, como excepción indicada.
- Los restantes clientes revisados del grupo (Carrizo 247, Inter Accesorios 1875 y Nuevo Hans 2899) ya se encontraban en lista 10.
- Todos los lugares activos de estos clientes tienen lista `0` y heredan la asignación de la ficha del cliente. No se modificaron abonos ni facturas históricas.

## Undécima actualización: migración de lista 12 a lista 15

- Se migraron todas las asignaciones activas con lista efectiva **12 — L12-7900** a la lista **15 — L15-9000**.
- Alcance: **30 clientes y 36 lugares activos**. Se actualizaron 29 asignaciones directas de lugar de entrega y 2 fichas de cliente que aportaban 7 lugares por herencia.
- Verificación posterior: no quedaron clientes ni lugares activos con lista 12; la lista 15 quedó con 58 clientes y 67 lugares activos.
- No se modificaron abonos ni facturas históricas.

## Duodécima actualización: corrección de lista para Hermanas Dominicas y B y V

- Se migraron **Hermanas Dominicas del Santísimo N. Jesús (941)** y **B y V Transportes S.R.L. (1733)** desde la lista **10 — CC10-7500** a la lista **7 — CC7-8300**.
- Ambas cuentas tenían como último precio facturado $7.900; la lista 10 hubiera representado una baja a $7.500. La lista 7 tiene precio vigente de $8.300 por 20 L.
- Verificación posterior: ambos clientes quedaron con `Cliente.Cod_lista = 7`. No se modificaron sus facturas históricas.
