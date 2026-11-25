# Datos detallados para visual: abonos de octubre vs. noviembre 2026

> Proyección de noviembre recalculada con la configuración vigente al **01/11/2026**, luego de los movimientos posteriores documentados.

## Uso recomendado

Este documento está preparado para entregarlo a una IA que genere un dashboard, infografía o presentación. Los datos comparan:

- **Octubre real:** abonos que se facturaron con vencimiento en octubre de 2026.
- **Noviembre proyectado:** configuración actual de dispensers activos y lista de precios vigente para facturar durante noviembre de 2026.

No se emitieron comprobantes para noviembre: es una proyección operativa.

## Filtros y definiciones

### Octubre real

- Facturas `FA`, `FB` y `FC`, puntos de venta/prefijos 4 y 7.
- Vencimiento entre 01/10/2026 y 31/10/2026.
- Sólo ítems de tipo abono.
- Excluye cuentas corrientes y contado.

### Noviembre proyectado

- Cliente tipo 1, activo.
- Lugar de entrega sin fecha de fin de contrato.
- Dispenser activo (`MControl2 = 'S'`) con abono asignado.
- Día de facturación dentro de noviembre.
- Excluye el cliente 1130, ignorado manualmente por el proceso de abonos.

### Cómo interpretar las columnas

- **Clientes:** códigos de cliente distintos.
- **Relaciones:** combinación única cliente–lugar de entrega.
- **Unidades octubre:** cantidad facturada; una relación puede tener más de un dispenser/unidad.
- **Dispensers noviembre:** cantidad de dispensers activos a facturar según la configuración actual.
- El mismo código de ítem puede cambiar de precio entre octubre y noviembre porque se modificó la lista de precios.
- Los movimientos de abono hacen que la cantidad de un ítem pueda cambiar, aunque su precio vigente no cambie.

## Resumen general

| Métrica | Octubre real | Noviembre proyectado | Diferencia |
|---|---:|---:|---:|
| Importe total | $29.871.000 | $31.230.000 | **+$1.359.000 (+4,5%)** |
| Unidades / dispensers | 833 | 820 | -13 |
| Clientes | No consolidado en un único padrón de factura | 718 | — |
| Relaciones cliente–entrega | No consolidado en un único padrón de factura | 771 | — |

## Tabla principal: ítems facturados antes vs. configuración nueva

| Ítem | Abono / denominación vigente | Precio octubre | Precio vigente noviembre | Cambio de precio | Clientes octubre | Relaciones octubre | Unidades octubre | Importe octubre | Clientes noviembre | Relaciones noviembre | Dispensers noviembre | Importe noviembre |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 | 10A5142-7 | $36.000 | $36.000 | $0 | 3 | 3 | 3 | $108.000 | 0 | 0 | 0 | $0 |
| 11 | AESP29-4 | $29.000 | $29.000 | $0 | 2 | 2 | 2 | $58.000 | 0 | 0 | 0 | $0 |
| 12 | A10500-3 | $28.000 | $32.000 | +$4.000 | 1 | 1 | 1 | $28.000 | 0 | 0 | 0 | $0 |
| 13 | A9500-4 | $36.000 | $38.000 | +$2.000 | 525 | 569 | 607 | $21.852.000 | 658 | 707 | 748 | $28.424.000 |
| 14 | A9500-5 | $45.000 | $47.000 | +$2.000 | 6 | 8 | 10 | $450.000 | 5 | 7 | 8 | $376.000 |
| 15 | A9500-6 | $54.000 | $57.000 | +$3.000 | 3 | 3 | 3 | $162.000 | 4 | 4 | 4 | $228.000 |
| 17 | A9500-8 | $72.000 | $76.000 | +$4.000 | 1 | 1 | 1 | $72.000 | 1 | 1 | 1 | $76.000 |
| 19 | AESP8000-7 | $56.000 | $56.000 | $0 | 1 | 1 | 3 | $168.000 | 1 | 1 | 3 | $168.000 |
| 21 | AESP36-4 | $33.000 | $36.000 | +$3.000 | 3 | 3 | 3 | $99.000 | 5 | 5 | 5 | $180.000 |
| 22 | AESP35-4 | $35.000 | $35.000 | $0 | 72 | 74 | 75 | $2.625.000 | 34 | 34 | 38 | $1.330.000 |
| 23 | AESP32-4 | $32.000 | $32.000 | $0 | 30 | 30 | 34 | $1.088.000 | 1 | 1 | 1 | $32.000 |
| 24 | 10A-7 | $32.000 | $36.000 | +$4.000 | 1 | 1 | 1 | $32.000 | 4 | 4 | 4 | $144.000 |
| 25 | AESPx6 | $48.000 | $48.000 | $0 | 1 | 1 | 1 | $48.000 | 1 | 1 | 1 | $48.000 |
| 26 | AESP35-4 | $35.000 | $35.000 | $0 | 78 | 80 | 82 | $2.870.000 | 0 | 0 | 0 | $0 |
| 27 | AESP31-4 | $31.000 | $31.000 | $0 | 1 | 1 | 1 | $31.000 | 0 | 0 | 0 | $0 |
| 28 | AESP32-3 | $30.000 | $32.000 | +$2.000 | 6 | 6 | 6 | $180.000 | 7 | 7 | 7 | $224.000 |

## Distribución por banda de precio

| Precio | Unidades octubre | Importe octubre | Dispensers noviembre | Importe noviembre |
|---:|---:|---:|---:|---:|
| $28.000 | 1 | $28.000 | 0 | $0 |
| $29.000 | 2 | $58.000 | 0 | $0 |
| $30.000 | 6 | $180.000 | 0 | $0 |
| $31.000 | 1 | $31.000 | 0 | $0 |
| $32.000 | 35 | $1.120.000 | 8 | $256.000 |
| $33.000 | 3 | $99.000 | 0 | $0 |
| $35.000 | 157 | $5.495.000 | 38 | $1.330.000 |
| $36.000 | 610 | $21.960.000 | 9 | $324.000 |
| $38.000 | 0 | $0 | 748 | $28.424.000 |
| $45.000 | 10 | $450.000 | 0 | $0 |
| $47.000 | 0 | $0 | 8 | $376.000 |
| $48.000 | 1 | $48.000 | 1 | $48.000 |
| $54.000 | 3 | $162.000 | 0 | $0 |
| $56.000 | 3 | $168.000 | 3 | $168.000 |
| $57.000 | 0 | $0 | 4 | $228.000 |
| $72.000 | 1 | $72.000 | 0 | $0 |
| $76.000 | 0 | $0 | 1 | $76.000 |

## Movimientos de abono realizados

| Lote | Regla | Cambio aplicado | Resultado |
|---|---|---|---|
| Abonos hasta $33.000, excepto $30.000 | Dos o más meses consecutivos al mismo precio; se excluyeron A9300-3 y 10A-7 | Migración al ítem 22, AESP35-4 | 38 dispensers activos, 34 clientes |
| Abonos facturados a $35.000 | Dos o más meses consecutivos a $35.000; se excluyó el cliente con sólo un mes | Migración al ítem 13, A9500-4 | 152 dispensers activos, 145 clientes |
| Abonos facturados a $36.000 | Sólo los que llevaban un mes a $36.000 | Migración al ítem 21, AESP36-4 | 5 dispensers activos |
| Walter Cautellier (1860) | Instrucción posterior; reemplaza la exclusión inicial de A9300-3/A10500-3 | Ítem 12 → ítem 28, AESP32-3 | 1 dispenser activo (1432); mismo precio vigente de $32.000 |
| Abono 10 a 24 | Todos los dispensers activos del ítem 10 | Ítem 10 → ítem 24, 10A-7 | 3 dispensers; ambos ítems a $36.000 al verificar el cambio |

## Casos pendientes que afectan la comparación

- CF (2979): seis meses a $32.000 en octubre, pero sin dispenser activo para migrar.
- Rodríguez Johana Soledad (3060): un mes a $36.000, pero sin dispenser activo para migrar al ítem 21.
- CF (2827), CF (2847) y CF (2918): elegibles en la migración desde $35.000, pero sin dispenser activo.
- Parque Tomografías Computadas SA (2987): tenía una factura de octubre a $35.000, pero su dispenser activo ya estaba en el ítem 15; se preservó esa asignación.

## Indicaciones para una visualización externa

1. Usar un gráfico de barras agrupadas para comparar **importe octubre** vs. **importe noviembre** por banda de precio.
2. Usar un segundo gráfico de barras para **unidades octubre** vs. **dispensers noviembre**. No tratarlos como exactamente equivalentes: una factura puede incluir varias unidades y la proyección surge de dispensers activos.
3. Destacar visualmente el corrimiento de $36.000 a $38.000: 610 unidades en octubre frente a 751 dispensers previstos a $38.000 en noviembre.
4. Incluir una tarjeta de resumen con la variación total: **+$1.359.000 (+4,5%)**.
5. Mantener los casos pendientes separados de los cambios aplicados.

