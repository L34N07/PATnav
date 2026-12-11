# Validación del 09/12/2026

Comprobaciones realizadas desde Linux sobre el árbol de trabajo actual, incluyendo cambios previos de Abonos y Facultad. La entrega inmediatamente anterior añadió documentación y corrigió una descripción del README; no cambió código ejecutable.

## Resultados

| Comprobación | Resultado |
| --- | --- |
| `npm run build`, incluido `postbuild` | Correcto. Compila el frontend y copia recursos estáticos. No comprueba tipos ni genera un instalador. |
| `tests/abono-background.test.js` | 8 aprobadas. Incluye carga de un worker real; servicios externos simulados. |
| `tests/arca-api-provider.test.js` | 5 aprobadas. |
| `tests/facultad-batch-authorization.test.js` | 9 aprobadas. |
| `tests/facultad-billing.test.js` | 12 aprobadas. |
| `tests/fiscal-authorization.test.js` | 8 aprobadas; 1 de integración SQL omitida. |
| `tests/movement-deletion.test.js` | 6 aprobadas; 9 de integración SQL omitidas. |
| `npm run test:ocr` | 15 aprobadas sobre textos y combinación de resultados OCR; no es una ejecución del motor sobre todas las imágenes reales. |
| Sintaxis de `main.js`, `preload.js` y módulos nuevos de worker/cola de Abonos | Correcta con `node --check`. |
| Sintaxis de `script.py` y `comprobante_ocr.py` | Correcta, respetando la codificación UTF-8 con BOM donde corresponde. |
| `git diff --check` | Correcto. |
| `tsc --noEmit` | Falla: 10 diagnósticos ya presentes en HEAD. |

Total de casos individuales: **63 aprobados, 10 omitidos**, sin fallos en esos tests. La comprobación TypeScript falla por separado; no corresponde describir el proyecto como libre de errores.

Las suites JavaScript se ejecutaron con `PATNAV_TEST_FISCAL_SQL=0` y `PATNAV_TEST_DELETE_SQL=0`. Se comprobaron también por archivo, porque el lanzador agregado de este entorno resume archivos en vez de mostrar todos los casos individuales.

## Errores TypeScript existentes

Se comparó con una copia aislada de `src` y `tsconfig.json` del commit HEAD, usando las mismas dependencias. Coinciden los 10 diagnósticos por archivo, código y mensaje; la línea de Abonos difiere por cambios previos.

| Archivo en `src/components/admin/views/` | Diagnósticos actuales |
| --- | --- |
| `AbonosView.tsx:238` | TS2769: entradas de `Map` sin tipo de tupla. |
| `ClientOnboardingView.tsx:371` | TS2352: conversión entre tipos de resultados de búsqueda. |
| `FacultadView.tsx:300` | TS2739: faltan propiedades de paginación de `DataTable`. |
| `InvoiceEmailView.tsx:105` | TS2345: número de factura nullable frente al tipo del registro. |
| `MovimientosView.tsx:545,724,955,1008` | TS2345, TS2353, TS2769 y TS2367: tipos de comprobante, ítems, mensaje de error y rama de cobro. |
| `TransferenciasView.tsx:740,756` | Dos TS18048: sugerencias de factura posiblemente indefinidas. |

No se modificó el código para corregirlos durante esta comprobación.

## Alcance de Windows y limitaciones

Revisión estática: existen los recursos configurados para el paquete (`public/fonts`, `src/assets`, `release/script.exe`, `uploads`, `Tesseract`); `script.exe` tiene la cabecera inicial esperada de un ejecutable Windows. La configuración incluye `scripts/arca/**/*`, por lo que contempla los nuevos workers y módulos de esa carpeta, y declara NSIS x64.

Esto **no demuestra que el instalador funcione**, que el ejecutable Python corresponda al código actual, ni que las rutas, permisos y rendimiento sean correctos al ejecutarlo. No se construyó ni ejecutó un nuevo instalador Windows; este entorno es Linux y no tiene Wine disponible.

Tampoco se realizó una prueba manual completa de la interfaz Linux o una prueba end-to-end con SQL y ARCA reales. No se emitieron comprobantes ni se enviaron correos para validar. Falta comprobar en Windows real el inicio, selección de clientes, fechas, consultas de Movimientos y ejecución de un lote en un entorno controlado.
