# Instakeep — Media Local Gallery

Webapp local para extraer una galeria de imagenes/videos desde HTML, JSON, source o URLs directas que el usuario ya puede ver en su navegador.

Instakeep prioriza el flujo local y no necesita credenciales del usuario. La app tambien puede usar un Worker opcional en Cloudflare para descargas publicas.

## Estado

Proyecto activo y usable. Las pruebas se ejecutan con:

```bash
npm install
npm test
```

## Demo en GitHub Pages

GitHub Pages despliega solo `public/` como app estatica. Desde Pages puede:

1. Pegar HTML/JSON/source o URLs directas.
2. Auditar dimensiones reales cargando imagenes/videos en el navegador.
3. Probar variantes de mayor calidad que el navegador pueda cargar.
4. Descargar archivos directos si el CDN permite CORS; si no, abre el enlace directo en una pestana nueva.

Para usar captura local, proxy de descarga y ZIP masivo fiable, corre la app en tu equipo con `npm start`. GitHub Pages no puede leer cookies de otras paginas ni actuar como proxy.


## App en Cloudflare

La version publicada vive en:

https://instakeep.troghx.workers.dev

Es un Worker (`worker/index.mjs`) que sirve `public/` y expone dos rutas, solo para la propia app:

1. `GET /api/probe` valida media publica.
2. `GET /api/download` funciona como proxy seguro para URLs publicas HTTPS. De un HLS devuelve la lista de segmentos y el navegador los une.

Se publica con `npm run deploy`, que sube sola la version de la pagina (`package.json`); esa version aparece junto al nombre y es independiente de la version de la extension.

La captura pasa directo de la extension (0.3 o posterior) a la pestana: no se sube ni se recorta. El campo **App destino** acepta esta direccion o la app local.

El ZIP se arma en el navegador: baja cada archivo directo del CDN cuando este permite CORS y usa `/api/download` cuando no. Se divide en partes de 1 GB.

Despues de la primera visita, un service worker sirve la app desde el dispositivo. `npm run build` actualiza su version; corre ese comando antes de subir cambios en `public/`.

## Uso

```powershell
npm start
```

Abre `http://127.0.0.1:5177`.

Flujos soportados:

1. Pegar una URL directa a imagen/video y descargarla.
2. Pegar HTML/JSON/source de una publicacion y pulsar `Mostrar galeria`.
3. Usar la extension local en `extension/`, elegir `App destino` local o la publicada, abrir cualquier post social ya visible en tu navegador, pulsar `Capturar visible` o `Captura profunda con scroll`, volver a la app y pulsar `Usar captura`.
4. Pulsar `Mejorar calidad` para que la app pruebe variantes HD conocidas (`orig`, `originals`, `s1080x1080`, parametros de ancho/alto, etc.) y use solo las URLs que realmente respondan como imagen/video.
5. Pulsar `Descargar >500 ZIP` para bajar en un solo archivo imagenes de al menos `500 x 500` y videos detectados, excluyendo cualquier media con dimension `540`.
6. Instagram conserva un helper opcional que genera la consulta GraphQL para posts/reels, pero ya no es el flujo principal.
7. En historias privadas, la extension consulta desde la sesion abierta de Instagram las variantes estructuradas y conserva la de mayor resolucion disponible; no envia cookies ni credenciales a Instakeep.
8. Los videos con imagen de portada muestran una descarga separada y usan la variante de portada con mayor resolucion disponible.

La descarga y la prueba de calidad usan un proxy, local o en el Worker, que solo acepta URLs publicas `https` de imagen/video. El backend rechaza hosts locales o privados.

## Extensión entre dispositivos

En la app abre **Extensión → Actualizar extensión** y ejecuta el comando cuando quieras instalar o actualizar. El comando:

1. Guarda la extensión en una ruta estable.
2. Copia esa ruta al portapapeles para cargarla desde `brave://extensions` con **Developer mode → Load unpacked**.
3. Valida el hash SHA-256 y reemplaza los archivos una sola vez.
4. Elimina tareas programadas de versiones anteriores. No deja procesos ni actualizadores del sistema en segundo plano.

Al terminar, vuelve a la app y pulsa **Comprobar** para recargar la versión instalada.

La carga manual se hace sólo la primera vez por dispositivo. También hay un ZIP en la app como respaldo. Chrome/Edge pueden usar el mismo folder desde su propia página de extensiones. Los navegadores no permiten que una web sobrescriba una extensión unpacked por sí sola, por eso la app copia un comando de actualización puntual en vez de mantener un updater residente.

La extension captura HTML visible y URLs de recursos de la pestana solo cuando pulsas el boton. La captura profunda baja por la pagina para disparar lazy-loading antes de enviar los recursos vistos.

## Alcance

- No pide ni guarda credenciales.
- No lee cookies del navegador.
- En modo local no sube capturas a terceros; envia datos solo a `http://127.0.0.1:5177`. En la app publicada, la captura pasa de la extension a la pestana sin salir del navegador (extension 0.3 o posterior).
- No rompe DRM ni descarga streams protegidos. HLS cifrado se rechaza; YouTube y plataformas similares pueden exponer solo thumbnails/embeds, no archivos originales descargables.

## Open source

Instakeep se distribuye bajo la licencia MIT. Consulta `CONTRIBUTING.md` antes de abrir un pull request y `SECURITY.md` para reportar vulnerabilidades sin publicar datos sensibles.
