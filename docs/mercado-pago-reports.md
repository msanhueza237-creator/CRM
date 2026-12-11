# Mercado Pago: revision de Liberaciones

## Alcance

La conexion existente conserva sus credenciales backend. La nueva lectura usa
Liberaciones (dinero disponible), con retiros y saldos; no confunde el reporte
anterior de operaciones con una cartola completa de dinero disponible.

- GET `accounting-center/mercado-pago/reports?entityId=...`
- POST `accounting-center/mercado-pago/reports/review` con `entityId`, `reportId`
- POST `accounting-center/mercado-pago/reports/apply` con `entityId`, `reportId`,
  `reviewKey`, `confirmed:true`. Solo administracion e importacion autorizada.

Solo administracion, sesion activa y entidad autorizada. No se aceptan URLs,
tokens o nombres de archivo proporcionados por el cliente. Cada lectura verifica
identidad MLC, cuenta real, configuracion, paginacion y propietario del reporte.
Los originales quedan inmutables por SHA-256 en `accounting-evidence`; la tabla
existente `accounting_audit_events` registra la revision. Sin migraciones.

## Limites contables

La revision no aplica movimientos. La confirmacion explicita registra unicamente
movimientos nuevos verificables, sin asientos, gastos, ajustes de saldo ni
conciliaciones. No modifica los movimientos preexistentes ni sus estados.
No modifica Facto, WooCommerce, cuentas inactivas ni el reporte anterior.

Durante la transicion se protege todo el intervalo hasta la ultima fecha de los
movimientos historicos no importados por esta API. Reservas, conceptos no
admitidos, posibles coincidencias y periodos no abiertos quedan excluidos.
No se corrigen automaticamente comisiones ni equivalencias de IDs historicos.
La huella del archivo, cuenta, filas candidatas, periodos y estado previo integran
la clave de revision; cambios concurrentes exigen revisar nuevamente.

La escritura bancaria es un unico INSERT atomico con ignore-duplicates sobre
el indice existente (bank_account_id,fingerprint). La identidad estable usa
propietario, cuenta MP, instante, SOURCE_ID, concepto e importe; no depende de
metadata variable o del reporte. El original y hash mantienen trazabilidad.
Cada movimiento se relee y compara antes de informar exito. Los lotes quedan
partial, con seleccion confirmada y filas excluidas; nunca acreditan saldo final
de cartola. balance=NULL mantiene los saldos de control anteriores sin cambios.

Un lote validated indica aplicacion en curso o incierta y no se reinicia. Ante
un fallo posterior al INSERT se exige nueva revision; nunca se afirma que no
hubo escrituras ni se borran registros para simular rollback. La reconciliacion
automatica excluye manual_reconciliation_required; la conciliacion manual del
CRM sigue disponible para la revision posterior. Se bloquea confirmar cartolas
Excel MP adicionales tras iniciar este flujo API, para no mezclar identidades.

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
incompletas. Tras revisar, confirmar los candidatos con la casilla explicita y
Registrar movimientos. El registro no equivale a conciliacion ni contabilizacion.

Variables existentes: MERCADOPAGO_ACCESS_TOKEN, MERCADOPAGO_USER_ID,
MERCADOPAGO_ENTITY_ID. Ningun secreto adicional ni secreto en frontend.

## Verificacion

`node --experimental-strip-types --test scripts/test-mercado-pago-connection.mjs scripts/test-mercado-pago-reports.mjs`

`node --experimental-strip-types --test scripts/test-mercado-pago-import.mjs`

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
