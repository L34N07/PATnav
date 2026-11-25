# Comparativo de abonos: octubre real vs. noviembre proyectado

> Proyección de noviembre recalculada con la configuración vigente al **01/11/2026**.

## Resumen ejecutivo

| Indicador | Octubre real | Noviembre proyectado | Variación |
|---|---:|---:|---:|
| Importe total | $29.871.000 | $31.230.000 | **+$1.359.000 (+4,5%)** |
| Unidades / dispensers | 833 unidades facturadas | 820 dispensers activos | -13 |
| Clientes | — | 718 | — |
| Relaciones cliente–entrega | — | 771 | — |

El visual asociado está disponible en [comparativo-octubre-noviembre-2026.svg](comparativo-octubre-noviembre-2026.svg).

## Criterio de comparación

### Octubre real

Abonos facturados con vencimiento en octubre de 2026, en facturas `FA`, `FB` o `FC` de prefijo 4 o 7. Se excluyeron cuenta corriente y contado.

### Noviembre proyectado

Proyección basada en la configuración vigente de abonos:

- Cliente tipo 1 y activo.
- Lugar de entrega sin fecha de finalización de contrato.
- Dispenser activo (`MControl2 = 'S'`) con abono asignado.
- Día de facturación válido en noviembre.
- Se excluye el cliente manualmente ignorado por el proceso de abonos (1130).

No se emitieron ni modificaron facturas para elaborar esta proyección.

## Distribución por precio

| Precio | Octubre: unidades | Octubre: importe | Noviembre: dispensers | Noviembre: importe proyectado |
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

## Movimientos de abonos que explican la nueva lista

| Grupo analizado | Movimiento vigente |
|---|---|
| Abonos hasta $33.000, salvo $30.000 | 38 dispensers activos de 34 clientes pasaron al ítem 22, AESP35-4 ($35.000). |
| Abonos facturados a $35.000 con al menos dos meses al precio | 152 dispensers activos de 145 clientes pasaron al ítem 13, A9500-4 (precio vigente $38.000). |
| Abonos facturados a $36.000 con un solo mes al precio | 5 dispensers activos pasaron al ítem 21, AESP36-4 ($36.000). |
| Walter Cautellier (1860) | El dispenser 1432 pasó del ítem 12 al ítem 28; ambos a $32.000. |
| Abono 10 a abono 24 | Los 3 dispensers activos del ítem 10 pasaron al ítem 24; ambos a $36.000 al verificar el cambio. |

Los casos pendientes sin dispenser activo o con un abono activo distinto se conservan en [actualizacion-abonos-2026-10.md](actualizacion-abonos-2026-10.md).

## Lectura principal

La variación no surge sólo de una suba general de precios: la mezcla prevista para noviembre se concentra en 748 dispensers a $38.000, mientras que octubre tuvo 610 unidades a $36.000. Las diferencias entre 833 unidades facturadas y 820 dispensers proyectados también reflejan altas, bajas, lugares sin dispenser activo y cantidades múltiples por factura.

