# Configuración de producción temporal de Origami

El 4 diciembre 2026 el propietario eligió promover la versión autenticada a `main` y usar temporalmente la URL HTTPS existente de Azure:

https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net

## GitHub y despliegues

`main` es la rama promovida; `beta` continúa para desarrollo. El antiguo `.github/workflows/origami-storage.yml` ya no tiene trigger de push, credenciales Azure ni comandos de publicación. Solo contiene un aviso manual. No volver a activar el deployment estático ni usar `ORIGAMI_DEPLOY_ENABLED=true` como método de producción: esa variable ya no autoriza ninguna publicación en este código.

La aplicación autenticada y la Function se empaquetan separadamente desde un commit limpio mediante `.github/scripts/prepare_auth_release.py`. `release.json` conserva commit, inventario y SHA256. Los despliegues siguen siendo guiados por el propietario en Azure Cloud Shell; no se crean secretos de GitHub, publish profiles, SAS ni roles nuevos. La promoción de rama no obliga a desplegar otra vez si el inventario runtime y los hashes de los ZIP coinciden con los ya comprobados en Azure.

La configuración histórica GitHub OIDC del entorno `beta` se conserva para reversión, sin usarla ni ampliar sus permisos. No tocar el repositorio legado `soyroberto/shiftingtiles` ni sus workflows de producción como parte de esta promoción.

## Recursos que se mantienen

Suscripción Gomitos `ff8e65ab-9922-40f7-a46c-610fd088a25c`, grupo `RGblobfotos`, Web App `origami-auth-beta`, Function `func-shiftingtiles-beta-onedrive` y Storage `saauxfotos`. App Service permanece Linux F1 en Melbourne, Node22-lts, HTTPS Only, `npm start`, una instancia y Always On false. No renombrar ni recrear recursos para quitar la palabra beta.

`ORIGAMI_ORIGIN` sigue siendo la URL exacta HTTPS de Azure, sin slash final. Mantener los valores actuales `ORIGAMI_MODE=app-service`, `ORIGAMI_STORAGE_ACCOUNT`, Supabase y `ORIGAMI_AUTHORIZED_UUIDS`. No copiar settings del sincronizador a la Web App. La autorización es por UUID verificado, no por email.

Editar bibliotecas únicamente en `ONEDRIVE_LIBRARIES` de Function. `ORIGAMI_LIBRARIES` ya no existe en la Web App; el índice generado y su caché son derivados, no configuraciones adicionales. Horarios y sincronización se conservan. Detalles y límites: [arquitectura Azure](azure-auth-beta.md).

## Corte de privacidad

La URL App Service exige sesión autorizada, pero las fotos seguirán públicas por el endpoint Static Website hasta cerrar ese acceso y comprobarlo. El cierre se realiza en Cloud Shell después de verificar Google, fotos reales y las bibliotecas configuradas. Desactivar Static Website, conservando el contenedor `$web`, no borrar ni mover fotografías, manifiestos, checkpoints o el estado privado `onedrive-state`.

Antes y después, inspeccionar únicamente las propiedades necesarias para acceso anónimo de Storage y `$web`, y comprobar las URLs web, Blob y cualquier dominio/proxy antiguo. Mantener lectura Managed Identity de Web App y escritura Function. No desactivar toda la red pública de la cuenta ni revocar identidades: eso podría cortar la aplicación o el host Function. No afirmar privacidad completa por un único HTTP404 o por la protección de App Service solamente.

Tras el cierre, volver a comprobar sesión real, fotos, índice y una ejecución normal de sincronización mediante los logs existentes. Las copias ya descargadas y cachés ajenas no se pueden retirar. La prueba con cuenta real no autorizada sigue pendiente si no se dispone de ella; no confundirla con los tests offline de UUID y revocación.

## Dominio y funciones pendientes

`fx.rober.to` queda aplazado por decisión del propietario. F1 no permite asociarlo directamente y no se aprobó plan de pago. No cambiar DNS, certificado, callback Supabase ni origen canónico hasta aprobar la solución. Microsoft, administrador y Terraform no forman parte de esta promoción.

## Reversión

Conservar paquetes y metadatos previos. Restaurar el ZIP anterior de Web App si falla la versión, sin tocar fotos ni sincronización. Si se vuelve al paquete anterior a la unificación, restaurar también la lista antigua de `ORIGAMI_LIBRARIES` desde el respaldo privado de Cloud Shell. No reabrir Static Website ni reactivar el workflow estático como reversión rutinaria: volvería a exponer las fotos. Cualquier reapertura requiere una decisión explícita del propietario sobre esa pérdida de privacidad.
