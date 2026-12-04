# Dashboard: lectura financiera intermitente

## Diagnostico, 4 de diciembre de 2026

- Reproducido el aviso de Finanzas en la sesion autenticada del CRM.
- Logs del runtime: limites de CPU alcanzados durante consultas financieras; no se
  reiniciaron servicios ni se aumentaron limites para ocultar el problema.
- Consulta agregada de solo lectura: 899 documentos, 57.929.903 bytes de JSON.
  Excluir los cuatro caminos conocidos de `electronic_document` deja 2.364.619
  bytes, una reduccion del 95,9%. Estos valores no incluyen el resto del resumen.
- La implementacion anterior descargaba archivos electronicos y los descartaba
  despues de deserializarlos. Cada actualizacion fallida tambien borraba del
  estado visual la lectura financiera correcta anterior.
- PostgreSQL 15.8 confirmado. Hash del lector backend publicado y del padre local:
  `4def6f28e69e3255b07f9257760b5f7edd313cff91d134e8a693dba05635bde5`.
- Rama local aislada: `codex/dashboard-finance-resilience-20261204`, sobre
  `8f3a5959fed80e7682fa2e68377eabc30ac8f0a3`. No incluye cambios del workspace principal.

## Cambios

1. Vista `accounting_source_document_summaries` con `security_invoker=true`.
   Conserva todas las columnas existentes y el JSON financiero; excluye archivos
   electronicos conocidos antes de serializar. No actualiza la tabla original.
   Solo `service_role` tiene SELECT; ni usuarios anonimos ni autenticados tienen
   acceso directo. El backend mantiene su autenticacion y permisos existentes.
2. El lector compartido usa la vista con paginas de 100 documentos. No retorna
   totales parciales ante un fallo ni vuelve a descargar el JSON pesado como fallback.
   Afecta las lecturas del resumen/bootstrap, rentabilidad y previews que ya usan
   este lector; no cambia reglas de contabilizacion ni escrituras.
3. Solo el GET del resumen financiero reintenta una vez errores transitorios.
   Limite de 25 segundos por intento, cancelacion al desmontar la pantalla.
   No se reintentan escrituras, errores de permisos ni validaciones.
4. Una lectura anterior del mismo usuario/rol puede mostrarse durante menos de
   cinco minutos ante un fallo transitorio, identificada con su fecha original y
   aviso. Se descarta al vencer, al salir/cambiar usuario o ante 401/403.
   No se persiste en localStorage ni se reemplazan saldos por cero.

## Validacion local

- 86 pruebas de dashboard, lectura, permisos, importaciones y costos: PASS.
- `npm run test:accounting`: PASS, usando PGlite local, sin conexion a produccion.
- `scripts/test-dashboard-ui.mjs`: PASS, administrador/finanzas/vendedor,
  escritorio y movil, fallos 503/403, recuperacion, primera carga fallida, saldos
  suprimidos, ausencia de escrituras y screenshots inspeccionados.
- ESLint de archivos afectados: PASS, sin advertencias.
- `npm run build`: PASS (TypeScript + Vite); aviso preexistente de bundles grandes.
- `git diff --check`: PASS.
- Las pruebas UI y el build local usaron configuracion ficticia aislada, no
  credenciales reales. No publicar `dist`, `outputs`, `.env.local` ni `supabase/.temp`.

## Publicacion autorizada

Destino: crm.latinchile.cl y accounting-center, VPS Hostinger 1762778.
El usuario autorizo expresamente este alcance y su recuperacion acotada.

1. Revalidar rama remota/Dokploy, despliegues en curso, capacidad y cambios
   concurrentes. La rama publicada observada es `fix/historical-import-cloud`,
   no asumir main ni activar autodeploy.
2. Preparar respaldo acotado de la imagen/configuracion frontend y del archivo
   backend vigente, con hash y forma de recuperacion verificados. No exportar
   documentos, credenciales ni datos contables.
3. Aplicar solo `20261204150221_accounting_source_document_summaries.sql`.
   Si ya existe la vista, detenerse para comparar su definicion, sin reemplazarla.
   Verificar cantidad, identidades y todos los campos respecto del original,
   exceptuando exclusivamente los archivos electronicos. Verificar permisos.
4. Publicar solo el lector modificado en accounting-center y reiniciar brevemente
   el servicio EXISTENTE de funciones. Ese reinicio puede afectar brevemente a
   otras Edge Functions; no cambiar sus archivos, workers ni la base de datos.
5. Probar varias lecturas autenticadas del resumen y sus tiempos, sin escritos
   contables, importar archivos ni ejecutar reglas. Revisar logs correlacionados.
6. Commit/push solo rutas explicitas del alcance y desplegar el frontend una vez
   mediante Dokploy. Construir con la configuracion vigente del servicio, no con
   archivos de prueba locales. Verificar revision, assets y dashboard movil/desktop.

Falla si cambia un importe/identidad por la proyeccion, se amplian permisos, faltan
documentos, reaparecen cortes de CPU durante las comprobaciones, falla la lectura
autenticada repetida, la UI pierde los controles probados o el despliegue no queda
sano. No considerar el aviso de lectura anterior como solucion del backend.

Recuperacion autorizada: restaurar
exclusivamente el lector backend respaldado y la imagen/configuracion frontend
previas. Solo despues de comprobar que ningun consumidor usa la vista nueva,
retirar esa vista con DROP VIEW sin CASCADE y recargar el esquema REST. No tocar
tablas, saldos, documentos, otros servicios ni workers. No ejecutar restauraciones
de datos ni rollback de otras migraciones. Detenerse si los respaldos o la
reversion acotada no pueden verificarse antes del reemplazo.

### Verificacion del backend antes de publicar el frontend

- Respaldo acotado e imagen de recuperacion verificados antes del reemplazo.
- Vista aplicada: 899 originales, 899 resumenes, cero diferencias en los campos
  conservados; SELECT exclusivo del backend, sin UPDATE/DELETE ni acceso web directo.
- Solo cambio el lector autorizado. Hashes del resto de funciones iguales;
  base de datos y workers conservaron su identidad y hora de inicio.
- Health HTTP 200 y varias lecturas autenticadas completas sin aviso de Finanzas.
  Dos actualizaciones medidas en navegador: 3.040 ms y 2.810 ms.
- Sin nuevos limites duros de CPU ni errores contables durante estas pruebas.
  El frontend se verifica por separado despues de su despliegue.

## Referencias tecnicas consultadas

- https://supabase.com/docs/guides/database/tables
- https://supabase.com/docs/reference/javascript/auth-getsession
- https://www.postgresql.org/docs/15/functions-json.html
- https://supabase.com/changelog.md
