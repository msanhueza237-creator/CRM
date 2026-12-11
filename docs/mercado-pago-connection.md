# Mercado Pago: verificacion de acceso, fase 1

Estado: fase de verificacion de acceso; no importa movimientos automaticamente.
Las pruebas locales no sustituyen la comprobacion con la cuenta autorizada tras
la publicacion.

## Alcance

- Reutiliza `accounting-center`, autenticacion CRM y permiso `config` (administrador).
- `GET accounting-center/mercado-pago/connection?entityId=<UUID>` comprueba la
  empresa activa, la identidad de la cuenta de produccion chilena y acceso a la
  configuracion de reportes. No crea ni modifica reportes.
- La interfaz en Finanzas > Bancos se muestra solo a administradores. No contiene
  campo de claves, valores secretos ni almacenamiento local de credenciales.
- No hay nuevas tablas, migraciones, workers, cron, webhooks, cobros, reintegros,
  transferencias, importaciones o asientos. WooCommerce no cambia.
- Una respuesta `verified` NO acredita integridad de movimientos, saldo bancario,
  conciliacion ni importacion. Solo acredita identidad y lectura de la configuracion
  de reportes, no la generacion ni descarga de un reporte real.

## Configuracion propuesta del backend

Variables nuevas, exclusivamente del servicio existente de Edge Functions:

| Variable | Contenido |
| --- | --- |
| `MERCADOPAGO_ACCESS_TOKEN` | Access Token de produccion de la app independiente del CRM |
| `MERCADOPAGO_USER_ID` | User ID de la cuenta empresarial, verificado en Mercado Pago |
| `MERCADOPAGO_ENTITY_ID` | UUID de la empresa contable correspondiente en CRM |

No usar `VITE_`, repositorios, chats, documentos, logs ni variables del frontend
para guardar la clave. La activacion de la aplicacion no configura estas variables.
La credencial puede tener facultades mas amplias que lectura; el adaptador limita
sus peticiones a dos endpoints GET fijos y no sigue redirecciones.

Inspeccion de solo lectura del 11-12-2026: VPS 1762778 en ejecucion, 169 GB libres;
servicio Compose `functions`, contenedor
`crm-climactiva-supabase-duewf7-supabase-edge-functions`. No hay variables
`MERCADOPAGO_*` entre los nombres de su entorno. El Compose utiliza un mapeo
explicito `environment` (no `env_file`), por lo que guardar variables en Dokploy
no basta: deben mapearse tambien solo en `functions`. Conservar el mecanismo de
publicacion vigente y no editar un archivo generado como unica fuente persistente.

Antes de publicar: verificar revision y capacidad del VPS, despliegues en curso,
servicio y mecanismo de secretos vigentes; obtener autorizacion para publicar
frontend/backend, incorporar estas variables y recrear solo Edge Functions si es
necesario. El operador debe introducir el secreto directamente en el mecanismo
privado confirmado, nunca en una herramienta que lo imprima.

Guardar respaldo acotado y referencia de imagen previa solo con autorizacion de
publicacion. Rollback exclusivo del codigo/configuracion de esta conexion: no
restaurar bases ni tocar otras variables o integraciones.

La rama de produccion verificada en Dokploy es `fix/historical-import-cloud`, con
autodeploy desactivado. Publicar el frontend desde su aplicacion existente; un
push no publica las funciones. El Compose es de tipo Raw. Conservar las tres
referencias privadas en su configuracion persistente y recrear exclusivamente
`functions` con el nombre de proyecto `crm-climactiva-supabase-duewf7`,
`--no-deps --no-build --pull never`. No usar Deploy de toda la pila ni ejecutar
`functions-sync`, que puede sustituir funciones por una revision anterior.
Validar con `--dry-run` y comparar configuracion resuelta y redes antes de actuar.

Ante fallo de arranque, autenticacion o comprobacion de la cuenta, recuperar solo
los tres archivos de esta funcion y sus tres variables nuevas, conservando los
demas valores. El frontend se recupera con la imagen exacta retenida antes del
despliegue. No restaurar bases de datos ni reiniciar workers para esta operacion.

## Verificacion

- `node --experimental-strip-types --test scripts/test-mercado-pago-connection.mjs`
- `npm run test:accounting`
- `npm run build`
- Lint enfocado en los archivos modificados. No se usa una cuenta real en tests.

Resultado local 11-12-2026: 14 pruebas del adaptador aprobadas, suite contable
aprobada, typecheck del adaptador y build frontend correctos. Lint enfocado: cero
errores, una advertencia preexistente de dependencia `selectedReality` en
`AccountingCenterPage.tsx`. Build conserva la advertencia de bundles grandes.
Interfaz probada en Chrome con transporte simulado: pendiente, verificada y error;
sin desbordamiento en escritorio ni en 390 px. Vista local opcional:
`node scripts/preview-mercado-pago-connection.mjs`, URL impresa en consola.
No equivale a una prueba de acceso real a Mercado Pago.

Despues del guardado seguro y publicacion autorizada: comprobar acceso desde un
administrador, comparar User ID con la cuenta empresarial y confirmar que siguen
intactos los movimientos, saldos y app WooCommerce. No renovar claves existentes.

## Fase pendiente: movimientos

Comparar primero una muestra de reportes reales con la cartola y sus ID de
operacion. El lector Excel existente espera `RELEASE_DATE`, `TRANSACTION_ID` y
`TRANSACTION_NET_AMOUNT`; el reporte de dinero en cuenta puede entregar
`SETTLEMENT_DATE`, `SOURCE_ID` y `SETTLEMENT_NET_AMOUNT`. No son intercambiables
sin validar semantica, comisiones, retiros, devoluciones, moneda y fechas.

La futura carga debe pasar por previsualizacion y confirmacion, conservar original
y trazabilidad y verificar duplicados contra archivos anteriores. No deduplicar
por fecha/importe solamente. No clasificar transferencias entre cuentas propias
como gastos ni aplicar conciliaciones automaticamente.

## Referencias oficiales consultadas

- https://www.mercadopago.cl/developers/es/docs/reports/account-money/api
- https://www.mercadopago.cl/developers/es/docs/smartapps/resources/credentials
- https://developers.mercadolibre.cl/es_cl/producto-consulta-usuarios
- https://supabase.com/changelog.md

Endpoints consultados: `GET https://api.mercadolibre.com/users/me` y
`GET https://api.mercadopago.com/v1/account/settlement_report/config`.
