# Pruebas

## Comprobado en esta sesión

| Prueba | Comando | Resultado |
| --- | --- | --- |
| TypeScript estricto | `npm run typecheck` | Sin errores |
| Unidades | `npm test` | 32 pruebas en 4 archivos, todas pasan |
| Build | `npm run build` | `dist/main`, `dist/preload`, `dist/renderer` generados |
| Humo real | `npm run smoke` | `ok:true`, `strokesDrawn:2`, código 0 |
| Reapertura en otro proceso | `npm run smoke:reopen` | `docs:2, withStrokes:1, empty:1`, código 0 |
| Backend efectivo | `npm start` | `[launch] XWayland…`, `[aether-ink] … "ozone":"ozone-platform=x11"` |
| Wayland nativo sin tableta | `WAYLAND_DEBUG=1 npm run dev:wayland` | Chromium no hace `bind` de `zwp_tablet_manager_v2` |
| Panel de diagnóstico | `AETHER_INPUT_DEBUG=1 npm run smoke` | Overlay con eventos y decisiones (captura revisada) |

La prueba de humo abre Electron con `AETHER_USER_DATA` temporal y verifica:

- el preload expone `window.aether`;
- los cuatro botones de herramienta y los dos canvas existen;
- un clic en la lista abre el documento, un trazo sintético se guarda y se
  recupera al reabrir (1 trazo);
- un trazo de lápiz enrutado a `document.body` (como hacen algunas rutas de
  tableta de Chromium) también se guarda, y un `pointerdown` con botón de barril
  no añade trazo (2 trazos en total);
- un segundo documento permanece vacío (sin sobrescritura cruzada);
- `ocr.status` detecta `glm-ocr:q8_0` y `ocr.run` devuelve Markdown no vacío
  para una imagen con `x = 2 + 3` (transporte real; el ensamblado desde trazos
  se prueba con motor simulado, no con una página manuscrita real);
- `export.markdown` crea la nota en la carpeta indicada.

La segunda ejecución (`smoke:reopen`) usa el mismo `AETHER_USER_DATA` y
comprueba, en un proceso nuevo, que el trazo dibujado sigue en disco y que el
segundo documento continúa vacío. Con `AETHER_SMOKE_SHOT=/ruta/foto.png` el
primer humo guarda además una captura de la ventana.

Unidades cubiertas:

- serialización/deserialización, JSON truncado, archivo vacío, versión futura,
  trazos inválidos;
- entrada de puntero: `pen`/`mouse`/tipo vacío dibujan y `touch` no, presión real
  conservada con respaldo a `0.5`, muestras coalescidas vacías o que lanzan,
  hover sin contacto descartado, orden de las muestras;
- borrador de goma con corte y conservación de extremos;
- mover/escalar selección y límites de trazo;
- tamaños A4/Carta y modo libre;
- cola de escritura, solo lectura, conflicto externo y recuperación con
  confirmación (con dobles en memoria);
- pipeline de conversión con motor simulado: Markdown plano con LaTeX, SVG
  solo para regiones gráficas y estructura Cornell.

El humo no dibuja texto legible: un trazo suelto produce una imagen casi vacía y
Ollama puede devolver una respuesta vacía, que la aplicación muestra como error.
Por eso el humo valida el transporte OCR con una imagen de texto, no la
conversión completa desde una página real.

## Pendiente de prueba manual

Sin verificar; no se afirma que funcionen:

1. Escritura real con la XP-Pen Star 06: trazos lentos y rápidos, puntos
   individuales, presión variable, contacto y levantamiento, hover sin contacto,
   borrador y selección. Guion y lectura del panel de diagnóstico en
   [INPUT-PEN.md](INPUT-PEN.md).
2. Borrado fino con el borrador de goma sobre trazos superpuestos.
3. Selección con lazo, mover, escalar, agrupar/desagrupar y portapapeles.
4. Paneo con `Space`, zoom con `Ctrl`+rueda y pinza en pantalla táctil.
5. Guardar, cerrar la ventana y reabrir dos documentos alternando entre ellos.
6. Cierre forzado (`SIGKILL`) durante una escritura y recuperación al reabrir.
7. Edición externa del `.blackboard` con la aplicación abierta: aviso de
   conflicto y conservación de la versión externa.
8. Importación de un `.blackboard` real del vault y comprobación de que el
   original no cambia.
9. OCR de una página manuscrita real, revisión de LaTeX y exportación de los
   SVG.
10. Cornell: clasificación de encabezado, pistas, notas y resumen; qué pasa con
    trazos que cruzan divisorias.
11. Wayland nativo frente a XWayland con la tableta conectada (el resto de la
    comparación ya está hecha: ver `INPUT-PEN.md`), y escalado HiDPI (125 %,
    150 %).
12. Rendimiento con muchas páginas/trazos y uso de memoria del renderer.

## Cómo repetir

```bash
npm install
npm run check
npm run smoke
npm run smoke:reopen      # tras el primer humo, mismo AETHER_USER_DATA
AETHER_USER_DATA=/tmp/aether-ink-dev npm run dev
```

`npm run smoke` necesita Ollama con `glm-ocr:q8_0`; si no está, el resultado es
`ocrAvailable:false` y el proceso sale con 1. En este equipo el binario de
Electron requiere `--no-sandbox` (ya incluido en el script).

## Limitaciones detectadas

- El smoke usa eventos de puntero sintéticos; no sustituye una tableta real.
- El smoke no cubre recuperación tras `SIGKILL` ni conflictos con la ventana
  abierta; esos caminos solo están cubiertos por unidades.
- La exportación no se probó contra un vault de Obsidian real, solo contra una
  carpeta temporal.
- No hay pruebas de interfaz automatizadas (solo consultas al DOM en el smoke).
