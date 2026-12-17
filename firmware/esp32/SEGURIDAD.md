# Seguridad del equipo (ESP32-S3)

El equipo guarda el token del dispositivo y la clave del Wi-Fi, y se actualiza solo por Wi-Fi.
Esta guía cubre tres capas, de la más simple a la más fuerte. Las dos primeras se pueden
deshacer grabando por cable; la tercera quema eFuses y **no tiene vuelta atrás**.

| Capa | Protege de | Se puede deshacer |
|---|---|---|
| 1. Portal con contraseña | Alguien cerca que mira la red mientras configurás | Sí |
| 2. Actualizaciones firmadas | Alguien que controla el servidor del manifiesto o la descarga | Sí, grabando por cable |
| 3. Cifrado de flash y NVS | Alguien que se lleva el equipo y lee la memoria | **No** |

Nada de esto se probó todavía en un equipo real: la CI compila las dos primeras capas, pero
la prueba en el hardware queda en la lista de [Qué falta probar](README.md#qué-falta-probar-en-el-hardware).

## 1. Portal con contraseña

Por defecto la red `SocialPilot-XXXX` del portal es abierta: el token y la clave del Wi-Fi viajan
sin cifrar mientras configurás. Para cerrarla, en `idf.py menuconfig` → **Social Pilot: hardware**
cargá **Contraseña de la red del portal** (`SP_PORTAL_PASSWORD`, 8 caracteres o más). Con menos de
8 la red queda abierta y el registro lo avisa.

La contraseña queda dentro del firmware: sirve contra quien pasa cerca, no contra quien tiene el
binario. Usá una distinta de tus otras claves.

## 2. Actualizaciones firmadas

Con `sdkconfig.signed`, el equipo solo instala por OTA una imagen firmada con la misma clave que
la versión que corre. Si alguien cambia el manifiesto o el `.bin`, la actualización falla con
"La imagen no está firmada con la clave de este equipo" y el equipo sigue con la versión anterior.
Esto no activa Secure Boot ni quema eFuses.

### Crear la clave (una sola vez)

```bash
cd firmware/esp32
mkdir -p secure
espsecure.py generate_signing_key --version 2 --scheme rsa3072 secure/firma_ota.pem
```

- `secure/` y los `*.pem` están en `.gitignore`: la clave **nunca** va al repo ni a la CI.
- Guardá una copia fuera de la computadora (un gestor de contraseñas o un pendrive guardado).
  Si la perdés, el equipo ya no acepta actualizaciones por Wi-Fi y hay que grabarlo por cable
  con una clave nueva.

### Compilar, grabar y publicar

```bash
idf.py -B build-firmado -DSDKCONFIG=build-firmado/sdkconfig \
  -DSDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.signed" build
idf.py -B build-firmado -p /dev/ttyUSB0 flash      # la primera vez, por cable
espsecure.py verify_signature --version 2 --keyfile secure/firma_ota.pem \
  build-firmado/social_pilot_voice.bin            # comprueba la firma antes de publicar
```

La primera grabación tiene que ser por cable con la versión firmada: el equipo compara la firma
de cada actualización con la de la app que está corriendo. Después, subí
`build-firmado/social_pilot_voice.bin` y el manifiesto como explica
[Actualización por Wi-Fi](README.md#actualización-por-wi-fi), con una versión mayor en `CMakeLists.txt`.

Sin Secure Boot, alguien con el equipo en la mano todavía puede grabar otro firmware por cable.
La firma cierra el camino remoto, que es el que se puede atacar desde lejos.

## 3. Cifrado de flash y NVS (irreversible)

El cifrado de flash hace que lo grabado en la memoria no se pueda leer con un lector externo, y el
cifrado de NVS protege el token y la clave del Wi-Fi. En el ESP32-S3 la clave de NVS se deriva de
un eFuse con HMAC, así que no hace falta una partición extra.

> **Antes de empezar:** activar el cifrado quema eFuses del chip. En modo *release* ya no se puede
> volver a grabar en claro por cable ni leer la memoria. Probalo primero en modo *development* y
> en un equipo de repuesto.

### Paso a paso

1. Agregá estas líneas a un archivo `sdkconfig.secure` (fuera del repo si querés) y compilá como
   en la capa 2, sumándolo a `SDKCONFIG_DEFAULTS`:

   ```
   CONFIG_SECURE_FLASH_ENC_ENABLED=y
   CONFIG_SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT=y
   CONFIG_NVS_ENCRYPTION=y
   CONFIG_NVS_SEC_KEY_PROTECT_USING_HMAC=y
   CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID=0
   ```

2. Grabá por cable. En el primer arranque el bootloader genera la clave, cifra la flash y
   reinicia; tarda unos segundos más de lo normal. `nvs_flash_init()` usa la clave HMAC del
   eFuse sola, sin cambios en el código.
3. Configurá el equipo de nuevo desde el portal (la NVS se crea cifrada) y probá todo: voz,
   aprobación con el botón y una actualización por Wi-Fi firmada.
4. Si `idf.py build` avisa que el bootloader no entra, subí `CONFIG_PARTITION_TABLE_OFFSET` a
   `0x10000` y corré las particiones de `partitions.csv` en la misma medida.
5. Cuando todo funcione, cambiá `MODE_DEVELOPMENT` por `CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE=y`
   y grabá. Desde ahí las actualizaciones solo llegan por OTA firmada.

Para cerrar también la grabación por cable hace falta Secure Boot V2 (`CONFIG_SECURE_BOOT=y`), que
usa la misma clave de la capa 2 y también es irreversible. Conviene activarlo recién cuando el
equipo esté estable, siguiendo la
[guía oficial de Espressif](https://docs.espressif.com/projects/esp-idf/en/v5.3.2/esp32s3/security/secure-boot-v2.html).
