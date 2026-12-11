# Mercado Pago: revision de Liberaciones

## Alcance

La conexion existente conserva sus credenciales backend. La nueva lectura usa
Liberaciones (dinero disponible), con retiros y saldos; no confunde el reporte
anterior de operaciones con una cartola completa de dinero disponible.

- GET `accounting-center/mercado-pago/reports?entityId=...`
- POST `accounting-center/mercado-pago/reports/review` con `entityId`, `reportId`

Solo administracion, sesion activa y entidad autorizada. No se aceptan URLs,
tokens o nombres de archivo proporcionados por el cliente. Cada lectura verifica
identidad MLC, cuenta real, configuracion, paginacion y propietario del reporte.
Los originales quedan inmutables por SHA-256 en `accounting-evidence`; la tabla
existente `accounting_audit_events` registra la revision. Sin migraciones.

## Limites contables

Esta fase es solo revision: no crea movimientos, asientos, gastos, ajustes de
saldo o conciliaciones. No modifica los 256 movimientos preexistentes ni sus
estados. No modifica Facto, WooCommerce, cuentas inactivas ni el reporte anterior.

Los renglones de saldo inicial/final y controles de retiro no son movimientos.
Las reservas y sus liberaciones son eventos de disponibilidad, no gastos. Los
netos no vuelven a descontar comisiones. Un retiro no demuestra su destino ni
justifica contabilizar un gasto. Transferencias entre cuentas propias requieren
contrapartida documentada; no son ingreso/gasto.

Se verifica el saldo de cada evento y apertura + creditos - debitos = cierre.
Un SOURCE_ID puede repetirse en varios eventos distintos. La clave usa cuenta,
instante, identificador, concepto, signo, importe y metadata. Los IDs historicos
de Excel no se equiparan automaticamente a SOURCE_ID: las coincidencias quedan
para revision. El conjunto de reportes puede solaparse; no se suman sus totales.

Las fechas mostradas son las efectivas devueltas por Mercado Pago, convertidas a
America/Santiago, no las solicitadas. En la prueba de diciembre de 2026 el
proveedor amplio algunos limites solicitados de invierno: se conservaron dichos
limites y los originales, sin fingir meses exactos ni eliminar filas para cuadrar.

## Operacion

Finanzas > Bancos > Mercado Pago > Liberaciones y retiros. Consultar reportes,
seleccionar periodo, revisar y descargar original. Los reportes se generan desde
Mercado Pago; esta fase no habilita programacion automatica ni genera duplicados
al refrescar. El receptor usa un maximo de 10 MiB y falla cerrado ante respuestas
incompletas. No hay un boton de aplicar hasta resolver la equivalencia historica
y revisar las reservas pendientes.

Variables existentes: MERCADOPAGO_ACCESS_TOKEN, MERCADOPAGO_USER_ID,
MERCADOPAGO_ENTITY_ID. Ningun secreto adicional ni secreto en frontend.

## Verificacion

`node --experimental-strip-types --test scripts/test-mercado-pago-connection.mjs scripts/test-mercado-pago-reports.mjs`

`node scripts/test-mercado-pago-reports-ui.mjs`

Tambien lint acotado, test:accounting, typecheck y build. Fixtures sinteticos,
sin movimientos ni credenciales reales en pruebas o repositorio.

Referencias oficiales consultadas 11-12-2026:

- https://www.mercadopago.cl/developers/es/docs/reports/released-money/api
- https://www.mercadopago.cl/developers/es/docs/reports/released-money/report-fields
- https://www.mercadopago.cl/developers/es/reference/releases-report/search-report/get

Publicacion frontend: rama verificada `fix/historical-import-cloud`, autodeploy
desactivado. Backend separado: solo accounting-center y su contrato compartido,
con respaldo de archivos afectados y reinicio exclusivo de functions existente.
