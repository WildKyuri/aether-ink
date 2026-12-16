# Pruebas

## Fase 2.1.1: correcciones de cuadernos

**Validación física reportada por el usuario: 26 de 27 comprobaciones satisfactorias.**
Con la XP-Pen Star 06 pasaron biblioteca, arrastre, menús, páginas,
transferencias y selección de tinta. También confirmó navegación, OCR,
persistencia, Markdown y el SVG sencillo. El único resultado parcial fue
el SVG de una página con más manuscrito; el arreglo se verificó con tinta sintética.

### Causas verificadas

| Problema | Hallazgo |
| --- | --- |
| Orden y lápiz | La biblioteca volvía a ordenar por nombre o actividad, y las filas usaban arrastre HTML. El panel de páginas solo insertaba antes del destino o al final. |
| Clic derecho | En Electron, el `contextmenu` abría el `popover` automático al pulsar; Chromium lo cerraba al recibir la liberación exterior del mismo gesto. Se registraron las transiciones `open` y `closed`. |
| Trazos separados | Un gesto iniciado sobre tinta ajena dentro del marco de selección movía los trazos ya seleccionados. La regresión reproduce sus coordenadas y verifica también el archivo de otra página. |
| Exportar y guardar | El selector nativo y la escritura funcionaron con un borrador individual y un perfil temporal. La confirmación vivía en la ventana OCR y cancelar no mostraba estado. Exportar desde la cabecera podía utilizar un borrador de otro documento. Un destino cuyo nombre acaba en un espacio también se resolvía mal por un `trim()`. No se reprodujo un fallo nativo de escritura en el recorrido original con un destino válido. |

### Automatizadas

- `TMPDIR=/tmp/opencode npm --prefix /mnt/LinuxData/Dev/aether-ink run check`: **190 pruebas**, incluidos los casos previos. La expectativa que antes preservaba `Q = \text{calor recibido}` se amplió: el nuevo fixture se normaliza y se comprueba por separado que unidades, matrices y condiciones legítimas no cambian.
- Arrastre con ratón y lápiz simulado, umbral, inserción no consecutiva, cancelación con `Esc` y al perder foco. Menú con liberación, clic exterior, Escape y restitución de foco.
- Orden de biblioteca persistido; creaciones con carpeta padre y transferencias con posición e identidad. La selección mueve solo la tinta prevista; las pruebas de espacio, grupos, lazo y rectángulo anteriores permanecen.
- Cinco subprocesos terminaron con `SIGKILL`: antes de publicar el destino de un traslado, entre los manifiestos, tras retirar la entrada de origen, y antes/después de publicar una eliminación. En los dos últimos se interrumpió también el primer intento de restauración. Se reabrieron las bibliotecas y se comprobaron ids, orden, bytes, copia de recuperación y archivos vecinos.
- Exportación validada en el servicio y el diálogo: cancelación, fallo parcial, rutas generadas, nombre duplicado con sufijo y SVG vectorial.

### Gráficas aisladas

Electron 43.8.9 en XWayland, `opencode-gui`, perfiles y destinos temporales.
Las entradas de lápiz y ratón se inyectaron en la ventana de prueba, sin
eventos de puntero globales.

- Menú persistente al soltar ratón y lápiz, cierre por Escape, creación directa
  de una subcarpeta, inserción antes/después y entrada en carpeta. Tras cerrar y
  reabrir Electron se conservaron el orden, la última página de dos cuadernos
  y el zoom del 156 % de la página Energía.
- El selector nativo se operó mediante accesibilidad GTK sobre el diálogo del
  perfil temporal. Se canceló y se confirmó el destino. Se guardó la nota
  editada dos veces (`Energía.md`, `Energía 2.md`), cuatro notas en orden,
  una nota conjunta y un SVG vectorial. El OCR controlado hizo solo dos
  peticiones para las dos páginas con tinta; guardar no volvió a reconocer.
  Un destino temporal sin permiso de escritura mostró `EACCES`.
- Desde los menús se copió una pizarra al principio de un cuaderno y se
  movió esa página después de la primera de otro cuaderno. Se verificó que
  la copia tenía id nuevo, el movimiento lo conservó y la pizarra seguía.
- El humo de pizarra con Ollama real y `glm-ocr:q8_0` dio `ok:true` y
  `ocrOk:true`. Conservó también los controles de la barra, selección y paneo.
- Capturas: [menú de carpeta](captures/phase-2.1.1/aether-211-menu-carpeta.png),
  [línea de inserción](captures/phase-2.1.1/aether-211-insercion.png),
  [selector de cuaderno](captures/phase-2.1.1/aether-211-transferencia.png),
  [exportación](captures/phase-2.1.1/aether-211-exportacion.png).

SIGKILL comprueba caída de proceso, no un corte de alimentación. La
revisión de las notas nuevas en Aether y Obsidian se apoya en la estructura
Markdown/SVG y regresiones previas; no se abrieron los vaults reales.

### SVG de páginas densas

El proceso principal reutilizaba el límite `MAX_ASSET` de los adjuntos
SVG regionales de Markdown: `svg.length > 5_000_000` en `exportVector`.
Contaba unidades UTF-16 después de construir todo el texto; con los
SVG ASCII medidos equivalía a 5.000.000 bytes UTF-8. El tope independiente
de entrada IPC era `json.length > 64_000_000`; la reproducción con 1.000
trazos recibió 2.509.853 bytes de JSON, generó 13.702.895 bytes de SVG y
falló antes de publicar. El área de la hoja no multiplica el trabajo:
`viewBox` usa el alcance de la tinta, y las coordenadas grandes pueden
sumar dígitos. La presión y densidad de muestras aumentan el contenido de
los contornos: la tinta de precisión genera dos arcos por muestra y un
cuadrilátero entre muestras cuando sus radios y distancia lo requieren.

Se reutilizan los generadores de geometría de ambos motores. La salida
de página elimina separadores y comandos repetidos de la tinta de
precisión, sin redondear coordenadas ni cambiar el color, la opacidad
o el orden. Se descartó el redondeo a cuatro decimales al encontrar
diferencias en la cobertura de bordes. Fusionar trazos o repartir un
trazo translúcido entre varios elementos podría cambiar la composición;
deduplicar contornos de escritura libre tampoco aporta a estas muestras.

La salida se genera en bloques de 512 puntos para tinta de precisión y
se agrupa para escritura en lotes de unos 64 KiB (un bloque o contorno
clásico puede superar ese tamaño). El límite independiente de salida es
128.000.000 bytes UTF-8: deja margen sobre los ~80 MB del caso de 6.000
trazos y acota la escritura temporal a ~122 MiB por exportación. Se
conserva el presupuesto de entrada de 64.000.000, ahora en bytes, y se
limita el trabajo a 24.000 trazos, 1.000.000 puntos por dibujo y 100.000 por
trazo clásico, cuyo contorno se construye completo en memoria. Los topes
de trazos y puntos dejan aproximadamente cuatro veces el volumen de entrada
del fixture de 6.000 trazos; no sustituyen el tope de salida. La captura
se serializa al pulsar **Guardar** y sigue viajando como un JSON por IPC;
el SVG se escribe en el proceso principal y no cruza IPC. Una exportación
activa a la vez, publicación con enlace sin sobrescritura y limpieza de
temporales ante errores manejados. Una terminación forzada puede dejar un
directorio oculto de preparación; no publica un `.svg` incompleto.
Los topes de adjuntos OCR siguen siendo 5.000.000 caracteres por recurso
y 30.000.000 en conjunto.

Medición en Node 22.23.5, procesos separados, con `test/fixtures/svg-drawing.ts`
y destinos temporales. Se midieron deserialización, generación y escritura
con `flush` y publicación. La referencia escribe el SVG antiguo omitiendo
solo el rechazo de 5 MB para poder medir y comparar los dibujos grandes.
RSS es el máximo de todo el proceso, incluidos los datos de entrada; no
incluye el renderer de Electron. Una muestra por caso, sin umbrales de tiempo.

| Caso | Trazos / puntos / `<path>` | JSON (bytes) | SVG antes → después (bytes) | Tiempo (ms) | Pico RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Vacía | 0 / 0 / 0 | 220 | Sin archivo en ambos | 0 → 0 | 87,1 → 86,9 |
| Pocos | 8 / 320 / 8 | 20.768 | 108.450 → 105.972 | 6 → 8 | 89,4 → 95,5 |
| 100 | 100 / 4.000 / 100 | 254.980 | 1.398.024 → 1.364.783 | 27 → 27 | 108,8 → 103,3 |
| 1.000 | 1.000 / 40.000 / 1.000 | 2.509.853 | 13.702.895 → 13.370.211 | 192 → 193 | 208,6 → 151,9 |
| 3.000 | 3.000 / 120.000 / 3.000 | 7.490.566 | 40.835.040 → 39.836.963 | 508 → 506 | 331,8 → 207,7 |
| 6.000 | 6.000 / 240.000 / 6.000 | 14.986.908 | 81.737.999 → 79.741.461 | 985 → 948 | 591,0 → 274,4 |
| Dos trazos densos | 2 / 80.000 / 2 | 4.674.956 | 14.550.772 → 14.190.778 | 273 → 218 | 272,9 → 181,6 |
| Tinta dispersa | 100 / 4.000 / 100 | 252.070 | 1.388.810 → 1.355.569 | 26 → 29 | 108,8 → 102,8 |
| Selección movida y escalada | 100 / 4.000 / 100 | 254.689 | 1.394.825 → 1.361.584 | 30 → 29 | 110,8 → 106,1 |

- Librsvg 2.63.4 renderizó los casos de 8 a 6.000 trazos y el
  transformado, con igualdad píxel a píxel de RGBA. La tinta dispersa
  también coincidió en un recorte ampliado a 8×. Los fixtures incluyen
  marcadores superpuestos, varios colores, presión variable y ambos motores.
- En el caso de 80.000 puntos, Firefox 161.0.1 abrió los dos SVG y sus
  capturas coincidieron píxel a píxel. Librsvg rechazó ambas versiones
  por su límite XML de un solo atributo `d` largo; `xmllint --huge`
  validó la estructura. Es una limitación de algunos visores.
- Repetir 6.000 trazos produjo `6000.svg` y `6000 2.svg`, iguales byte a
  byte. Con 12.000 trazos se alcanzaron al menos 128.003.559 bytes:
  se mostró el tamaño y tope en castellano y no quedó salida ni temporal.
- En Electron 43.8.9 se abrió un cuaderno temporal y se usó
  **Exportar → SVG vectorial · Página actual** dos veces sobre una página
  de 3.000 trazos. El selector se sustituyó por un destino temporal en
  esa ejecución. Se generaron dos archivos idénticos de 39.837.244 bytes
  con nombres distintos; el SHA-256 del `.blackboard` no cambió. El
  primer intento pulsó **Exportar** antes de cargar la página; se repitió
  esperando el título del cuaderno.
- `TMPDIR=/tmp/opencode npm --prefix /mnt/LinuxData/Dev/aether-ink run check`:
  **194 pruebas en 20 archivos**, tipos y build correctos. Incluye las 190
  anteriores y regresiones de geometría, limpieza tras escritura parcial,
  tamaño UTF-8 y error/reintento en el diálogo.

### AppImage de desarrollo

- `release/fase-2.1.1/Aether-Ink-fase-2.1.1-linux-x86_64.AppImage`,
  119.601.656 bytes. Empaquetado en un árbol temporal desde el código
  `511dcab` con Electron 43.8.9 y `appimagetool` build 370. SHA-256:
  `7076e82f65ee0ffba39c8d538dab2222026c10e3a2c69c507e3d3e0c81b5c6c2`.
- Se comprobó el arranque con `APPIMAGE_EXTRACT_AND_RUN=1` y un
  `AETHER_USER_DATA` temporal. Se cotejaron con el build los tres JS
  extraídos del paquete (`main`, `preload`, `renderer`). El compositor
  reasignó la ventana del AppImage a su workspace habitual; se cerró
  mediante el registro de `opencode-gui`. El AppImage estable conserva su
  SHA-256 previo.

## Fase 2.1: biblioteca y cuadernos

`TMPDIR=/tmp/opencode npm --prefix /mnt/LinuxData/Dev/aether-ink run check`
pasó con **168 pruebas en 18 archivos**, tipos y build correctos. Incluye
las 143 pruebas de Fase 2.0.1. Los casos nuevos cubren migración v1, manifiestos inválidos,
carpetas, aislamiento de archivos, inserción, duplicación, recuperación,
traslado, captura congelada, cancelación, orden y salidas Markdown con SVG.

| Prueba sintética | Resultado observado |
| --- | --- |
| 10 páginas, 3.000 trazos | 29 ms al crear; 18 ms al cargar archivos y manifiesto. |
| 30 páginas, 6.000 trazos | 70 ms al crear; 30 ms al cargar; diferencia de heap +3,2 MiB. |
| 30 miniaturas SVG, 3.000 trazos | 176 ms, generación y lectura en Node. |
| Cola de OCR simulada, 30 páginas | Una conversión de página simultánea. |
| Electron 43.8.9, XWayland, 12 páginas de 150 trazos | Cambio de página en 63 ms con un guardado pendiente; 12 miniaturas listas, zoom e historial restaurados; 150 → 151 → 150 trazos en origen, vecino intacto. |

Los tiempos son muestras, no umbrales de UX. La diferencia de heap no mide
memoria del proceso de Chromium. La Fase 2.0.1 no tenía cuadernos: se comparó
la conservación de sus 143 pruebas y el humo de pizarra, no latencias
equivalentes de apertura multipágina.

Prueba gráfica con `opencode-gui` y `AETHER_USER_DATA` temporal. Los primeros
lanzamientos con rutas relativas registraron cero ventanas porque el
lanzador del compositor no hereda el directorio de trabajo. Con rutas
absolutas la ventana quedó aislada en el workspace 21. `opencode-gui shot`
capturó el monitor activo en vez de la ventana oculta; las imágenes de
entrega se tomaron de la superficie de Chromium en esa misma ventana.

- Cuaderno: `/tmp/opencode/aether-fase-2.1-biblioteca.png`. Desde la interfaz
  se insertó una página al principio, se renombró, eliminó y restauró con el
  mismo id y posición. Al cerrar la ventana justo después de un trazo,
  el archivo de su página quedó con 151 trazos y la ventana se cerró.
- OCR: `/tmp/opencode/aether-fase-2.1-ocr.png`. Un servidor Ollama simulado
  recibió dos solicitudes `glm-ocr:q8_0`. Durante la primera se reordenaron
  las páginas y se cambió el modelo configurado; la salida conservó el orden
  original, las dos expresiones y el modelo capturado. El humo de pizarra
  devolvió `ok:true` y `ocrOk:true` con Ollama real y la imagen sintética previa.
- Pendiente: tableta física, OCR multipágina de manuscritos y validación
  manual del selector nativo para exportar un cuaderno. Los archivos de
  exportación por página y el no sobrescribir están cubiertos por pruebas.

## Historial de comprobaciones

| Prueba | Comando | Resultado |
| --- | --- | --- |
| TypeScript estricto | `npm run typecheck` | Sin errores |
| Unidades Fase 1.5 | `npm test` | 47 pruebas en 9 archivos, incluidas las regresiones del borrador indexado y de escritura |
| Build | `npm run build` | `dist/main`, `dist/preload`, `dist/renderer` generados |
| Humo en Electron | `AETHER_SMOKE=1` con binario del proyecto y binario local de Obsidian | `ok:true`, `strokesDrawn:2`, código 0 en Electron 33 y 43, en ambos backends |
| Electron fijado a 43.8.9 | `dev:wayland`, `dev:x11` con `AETHER_SMOKE=1` | Ambos humos pasan con el binario npm; también pasa `smoke:reopen` |
| XP-Pen Star 06 física | Aether Ink en Electron 43.8.9 y Wayland nativo | Éxito confirmado por el usuario antes del rediseño de Fase 1.2 |
| Reapertura en otro proceso | `npm run smoke:reopen` | `docs:2, withStrokes:1, empty:1`, código 0 |
| Backend efectivo | `AETHER_OZONE_PLATFORM=wayland` y `x11`, cada uno con `npm run smoke` | Argumentos recibidos; `hyprctl -j clients`: `xwayland:false` y `true`, respectivamente |
| Traza Wayland | `WAYLAND_DEBUG=1` en la sonda | Chromium 130 no se suscribe en la conexión de la ventana; Chromium 150 registra contacto, liberación y presión |
| Sonda aislada | `AETHER_PROBE_SMOKE=1` con `--input-probe` o el punto de entrada `.cjs` | Electron 33 y 43, ambos backends: un clic inyectado y transiciones conservadas tras 100 movimientos DOM |
| Diagnóstico de entrada | `AETHER_INPUT_DEBUG=1 npm run smoke` | `debugOk:true`, `penOk:true` en los dos backends |
| Interfaz Fase 1.1 | `npm run smoke` con `AETHER_OZONE_PLATFORM=wayland` y `x11` | Panel lateral, menú anclado, clic derecho, renombrado, zoom, ajuste, paneo y vuelta al lápiz comprobados |
| Toolbar Fase 1.2 | Humo en Wayland y XWayland | Centro inicial, arrastre y cancelación, plegado, botones alcanzables y dibujo desde un hueco de la barra; `smoke:reopen` restaura posición y plegado |
| Tamaño y escala Fase 1.2 | Emulación de Chromium en Electron 43 | 1280×800 a DPR 1, 900×600 a 1.25 y 600×400 a 1.5; ambas fuentes cargadas y barras dentro del área de dibujo |
| Eventos de puntero Fase 1.2 | Inyección de ratón y lápiz por DevTools | El agarre captura ambos tipos. Un trazo iniciado en el borde transparente conserva los dos valores de presión inyectados (`0.27`, `0.65`). Se comprobó `Ctrl+Shift+O` y se guardó `letter-cornell` desde el selector |
| Interacción Fase 1.3 | Electron 43.8.9, humo e inyección vía DevTools en Wayland y XWayland | Toque y escritura inmediata con presión `0.27` y `0.63`, activación con teclado, selección/movimiento/escalado de dos trazos, paneo sin cambiar coordenadas, vuelta a la herramienta anterior, Escape en gestos y menús, y pérdida de foco |
| AppImage 0.1.0 x86_64 | `npm run appimage`: AppImage montado por FUSE en Wayland automático y extraído en XWayland con renderizado por software | Humo y reapertura en ambos modos, con perfiles temporales y sin `--no-sandbox`. Se validó el archivo `.desktop` |
| Icono 0.1.1 | Humo y reapertura en Wayland y XWayland por software | El PNG carga en la cabecera. La comparación de repintado usa la guía libre para aislar tinta y marcatextos; en ventanas estrechas una línea Cornell podía cruzar el recorte y alterar los píxeles comparados |
| Unidades Fase 2.0 | `npm run typecheck` y `npm test` | Sin errores de tipos; 75 pruebas en 13 archivos, incluidas vista previa MathML, origen de Ollama, cancelación, respuestas vacías/truncadas, copia congelada de selección y exportación sin sobrescritura |
| Humo OCR Fase 2.0 | `AETHER_SMOKE=1` bajo `opencode-gui`, Wayland, Ollama local | `ok:true`; `ocrAvailable:true`, `ocrOk:true` con `glm-ocr:q8_0`; `export.markdown` creó la nota en la carpeta temporal. La página rasterizada sintética no valida calidad manuscrita |
| Vista previa Fase 2.0 | CDP sobre Electron 43.8.9 en Wayland | Panel no modal (`:modal=false`), MathML sin estilos inline, copiar habilitado y lienzo visible; captura guardada en `/tmp/opencode/aether-ocr-panel.png` |
| Reapertura Fase 2.0 | `AETHER_SMOKE=1 AETHER_SMOKE_REOPEN=1` bajo `opencode-gui`, Wayland | `docs:2, withStrokes:1, empty:1, canvas:true, toolbarRestored:true` en un proceso nuevo |
| Correcciones tras validación física | `npm run check` | Sin errores de tipos; 84 pruebas en 14 archivos. Nuevas regresiones: sin `aether_*` en pizarra libre/selección, frontmatter Cornell mínimo, bloque YAML del modelo descartado, frontmatter oculto en la vista previa y definiciones inline (`$Q=$ calor recibido`) sin dañar matrices, `\text{}`, unidades ni errores matemáticos originales |
| Segunda revisión Fase 2.0 | `npm run check` | 91 pruebas en 14 archivos, tipos y build correctos. Cubre selección en Cornell, gráfico con texto, YAML antes del emparejamiento, matrices y determinantes en MathML, cancelación por ID y exportación concurrente con propiedades editadas |
| Humo Fase 2.0, segunda revisión | `AETHER_SMOKE=1` con `opencode-gui`, perfiles temporales independientes, Electron 43.8.9, Wayland y XWayland (`--disable-gpu` en XWayland) | `ok:true`, `ocrAvailable:true`, `ocrOk:true`, 9 caracteres en ambos, exportación temporal y `previewNotSaved:true`. Reapertura en Wayland: 2 documentos, uno con tinta y otro vacío |
| Vista previa y concurrencia, segunda revisión | CDP en Wayland con `opencode-gui`, imagen tipográfica contra Ollama real y respuestas OCR controladas para las carreras | La captura muestra YAML oculto en la vista renderizada y conservado en el editor. Con portapapeles y selector de carpeta simulados se verificaron la copia literal, la respuesta ligada al origen, el descarte de la respuesta tras reabrir y la exportación del borrador inicial aunque se cree otro durante la espera |
| Corrección LaTeX, 2026-12-10 | `npm run check` | 109 pruebas en 14 archivos, tipos y build correctos. Los fixtures de la validación física reproducen las definiciones y ecuaciones en Markdown y MathML para pizarra libre, selección y Cornell. La regresión de delimitador sin cierre sigue protegida |
| Vista previa LaTeX, 2026-12-10 | Electron en Wayland con `opencode-gui`, perfil temporal y respuesta OCR controlada | El panel real mostró cuatro ecuaciones en bloque y tres expresiones inline, incluidas las dos definiciones con prosa fuera de MathML, sin errores de KaTeX. No se volvió a pasar el manuscrito físico por el modelo |
| AppImage 0.2.0 x86_64 | `npm run appimage` con `appimagetool` (build 370) | Build y empaquetado correctos con Electron 43.8.9. La publicación usa el AppImage y `SHA256SUMS.txt` como adjuntos; no se ejecutaron pruebas adicionales ni se abrió el paquete |
| Ensamblador Fase 2.0.1 | `npm run check` | 135 pruebas en 15 archivos, incluidas las 109 previas. Casos de despeje, integración, derivación, fórmula general, sustitución, expresiones incorrectas, límites geométricos y Cornell. Comprueba contenido y orden de las filas, MathML, idempotencia y modo Separado |
| Vista previa Fase 2.0.1 | Electron en Wayland con `opencode-gui`, perfil temporal y respuesta OCR controlada | Automático mostró cinco filas en `aligned` con los signos `=` en la misma coordenada horizontal; Separado mostró cinco bloques. La edición manual siguió renderizándose |
| Compatibilidad Fase 2.0.1 | Aether y Obsidian abiertos con `opencode-gui`, perfiles independientes y un vault temporal | Ambos renderizaron las cinco filas de la nota generada por Aether Ink, sin configurar plugins ni modificar las aplicaciones. La sonda de Aether cuenta las filas de la salida HTML de KaTeX; esa versión no expone `mtr` en el DOM |
| Ollama real Fase 2.0.1 | Humo en Wayland y segunda imagen tipográfica con cinco ecuaciones, perfil temporal y `glm-ocr:q8_0` | Humo `ok:true`, `ocrOk:true`. En la segunda imagen Ollama devolvió los cinco renglones dentro de `array`; la regresión comprueba que el ensamblador conserva el entorno. No se midió la agrupación con tinta manuscrita |
| Agrupación parcial Fase 2.0.1 | `npm run check`, OCR simulado y fixtures de la validación manuscrita | 143 pruebas. Comprueba una selección mixta con bandas de más, dos procedimientos en una selección, varios tramos en página completa y la evaluación de dos pasos tras prosa en Cornell. Verifica Markdown, filas MathML, modo Separado y permanencia de los límites ante ambigüedad |

La validación física del usuario confirmó la agrupación del despeje aislado
y las definiciones inline. Los dos fallos registrados (selección mixta y
evaluación Cornell de dos pasos) se cubren con las transcripciones aportadas
y geometría sintética; la repetición con los trazos originales sigue pendiente.

Chromium centraba las celdas MathML de `aligned` aunque KaTeX emitiera
`columnalign`. La vista previa ahora aplica esa alineación con su CSS.
La primera captura de Obsidian precedió a los estilos de MathJax; tras
cargar, las cinco filas ocuparon alturas distintas y se vieron alineadas.

El lanzador de usuario `~/.local/share/applications/aether-ink.desktop`
apunta a 0.2.0 en `Exec` y `TryExec`. Para volver al binario anterior,
restaura ambas rutas a `release/0.1.1/verificado/Aether-Ink-0.1.1-linux-x86_64.AppImage`
dentro del repositorio local; el binario anterior se conserva.

Un intento anterior de humo omitió `AETHER_USER_DATA`: usó el perfil habitual
de Aether Ink, creó `Humo export 2.md` y reportó `toolbar.centered:false`.
La repetición con un perfil temporal limpio devolvió `ok:true`. En la sonda de
concurrencia, el primer intento esperaba títulos distintos al abrir dos
pizarras homónimas; se corrigió el guion renombrando la pizarra de origen.

En la Fase 1.3, la reproducción inicial mediante DevTools mostró el botón
enfocado después del toque de lápiz, con `:active` ya liberado. El arrastre
con Espacio desde Selección cambiaba las coordenadas de los trazos. No se
observó captura retenida en el botón en esa reproducción sintética.

La prueba de humo abre Electron con `AETHER_USER_DATA` temporal y verifica:

- el preload expone `window.aether`;
- los cuatro botones de herramienta y los dos canvas existen;
- un clic en la lista abre el documento, un trazo sintético se guarda y se
  recupera al reabrir (1 trazo);
- un trazo de lápiz enviado a `document.body` guarda dos puntos a presión
  `0.42`: un puntero ajeno no lo interrumpe, el hover no añade puntos,
  la cancelación por ID lo cierra y el botón de barril no inicia otro;
- un segundo documento permanece vacío (sin sobrescritura cruzada);
- el botón de mano desplaza la vista sin añadir otro trazo; el ajuste
  restaura la escala de partida, incluida la de una plantilla Cornell;
- el fondo de la toolbar deja pasar el puntero al lienzo, sus controles
  siguen siendo alcanzables y la posición se restaura en un proceso nuevo;
- un clic de lápiz devuelve el foco al lienzo; Espacio cambia el cursor y
  el estado de la mano hasta soltar la tecla, cuando vuelve el lápiz activo;
- el panel de escritura guarda un ajuste, alterna a Clásico y restaura
  los valores de fábrica; los dos trazos guardados siguen iguales;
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
- paneo temporal con lápiz, espacio reservado a campos y botones, y
  liberación del paneo al perder el foco;
- tamaños A4/Carta y modo libre;
- cola de escritura, solo lectura, conflicto externo y recuperación con
  confirmación de un trazo con perfil de Precisión (con dobles en memoria);
- [escritura de Precisión](WRITING.md): lotes de entrada, fin de gesto,
  contacto puntual, lazo pequeño, rampa y pico de presión, historial,
  SVG y persistencia de ajustes concurrentes;
- pipeline de conversión con motor simulado: Markdown plano con LaTeX, SVG
  solo para regiones gráficas, estructura Cornell, ausencia de frontmatter
  automático y normalización conservadora de definiciones inline.

El humo no dibuja texto legible: un trazo suelto produce una imagen casi vacía y
Ollama puede devolver una respuesta vacía, que la aplicación muestra como error.
Por eso el humo valida el transporte OCR con una imagen de texto, no la
conversión completa desde una página real.

## Pendiente de prueba manual

La prueba física de entrada básica en Wayland nativo está confirmada. Las
pruebas detalladas de regresión que siguen aún no se han completado:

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
   SVG. Validado físicamente antes de las correcciones de frontmatter,
   definiciones inline y saltos; repetir tras ellas.
10. Cornell: clasificación de encabezado, pistas, notas y resumen; qué pasa con
    trazos que cruzan divisorias. Validado físicamente antes de las
    correcciones; repetir tras ellas.
11. Repetir con la XP-Pen física: tocar un botón y escribir de inmediato,
    seleccionar dos trazos con `V`, mantener Espacio y arrastrar sobre los
    trazos, soltar Espacio y mover la misma selección. Comprobar presión
    variable y que `Esc` cancela un gesto y quita la selección sin borrar
    trazos. Comparar con XWayland y con una salida a 125 % o 150 %.
12. Rendimiento en otros equipos y con lápiz físico; ver la comparación
    automatizada de documentos extensos en [Rendimiento](PERFORMANCE.md).
13. Mostrar el archivo en el explorador y mover a la papelera desde el menú;
    revisar la presentación en el tamaño mínimo de ventana y en HiDPI.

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
- La interfaz se verifica con interacciones sintéticas en el smoke. El zoom
  se compara con la escala inicial porque el ajuste de Cornell puede comenzar
  por debajo de 100 %.
