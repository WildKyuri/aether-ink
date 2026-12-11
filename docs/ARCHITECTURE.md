# Arquitectura

## Capas

| Capa | Ubicación | Responsabilidad |
| --- | --- | --- |
| Dominio | `src/core/` | Geometría, trazos, selección, formato de archivo, segmentación y ensamblado de Markdown. Sin Electron ni red. |
| Motor | `src/core/drawing-engine.ts`, `stroke-manager.ts` | Dos canvas (estático/activo), contornos de Precisión y Clásico, transformación de vista, DPR, guías de página. |
| Entrada | `src/renderer/editor.ts`, `src/core/pointer-samples.ts` | Captura de puntero/presión, dueño del trazo, borrador por segmento, paneo, zoom, pinza, undo/redo. |
| Main | `src/main/` | Ventana, biblioteca, cola de escritura, recuperación, conflictos, ajustes, HTTP de Ollama, exportación. |
| Preload | `src/preload/index.ts` | `contextBridge` con un contrato tipado; nada de `ipcRenderer` en el renderer. |
| Renderer | `src/renderer/` | UI (barra, panel, modales), pegamento entre editor y API. |
| OCR | `src/ocr/` | Rasterizado PNG (tinta oscura sobre blanco) y SVG por región. |
| Contrato | `src/shared/api.ts` | Tipos y canales IPC. |

`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. El renderer
no tiene `require`, `fs` ni `fetch` habilitado por CSP (`connect-src 'none'`).

## Flujo de dibujo

1. `Editor` recibe `pointerdown/move/up/cancel` en captura a nivel de documento.
2. La superficie decide si el evento es suyo: por `target` o por hit-test de
   coordenadas si el destino es `body`/`html`. `touch` navega; `pen`, `mouse` y
   tipos vacíos dibujan con contacto.
3. Al empezar trazo, la superficie captura el puntero y recuerda su `pointerId`:
   solo ese puntero lo extiende, y lo cierra al levantar, cancelar, perder la
   captura o perder foco. Se acepta botón primario y lápiz en contacto con
   `button=-1`.
4. Cada muestra se convierte con `screenToDrawing` y se añade al trazo activo;
   `src/core/pointer-samples.ts` decide las muestras: eventos coalescidos cuando
   existen (con respaldo si vienen vacíos o lanzan) y descarte de muestras
   sin contacto. Precisión conserva presión real incluso si el lápiz marca
   `0` o `0.5` durante el contacto.
5. El canvas activo dibuja el trazo en curso; el estático conserva lo ya
   confirmado. `Space` y la rueda se resuelven antes que la herramienta.
6. Al soltar, Precisión registra la posición con la última presión de
   contacto. `endStroke` confirma el perfil del trazo y su geometría:
   contorno incremental para [Precisión](WRITING.md) y `perfect-freehand`
   para Clásico o archivos previos sin perfil.
7. `Editor.buildFile()` serializa trazos, guía y límites; el renderer lo envía
   a main con un debounce de 400 ms.

`AETHER_INPUT_DEBUG=1` (o `Ctrl+Shift+D`) añade un panel con los eventos y los
motivos de descarte; ver [INPUT-PEN.md](INPUT-PEN.md).

## Interfaz de escritorio (Fase 1.1)

- El botón de mano reutiliza el paneo de `SpacePan`; elegir una herramienta
  desactiva ese modo. El porcentaje se actualiza desde la escala del motor,
  también cuando cambia con rueda, pinza o ajuste, sin sondear cada fotograma.
- El panel lateral se contrae sin desmontar el editor. Cada fila usa un
  `popover` nativo con ancla explícita al botón de tres puntos; Chromium 130
  abre el menú con el disparador dinámico, pero no lo colocaba junto a la
  fila con el ancla implícita. El diálogo de renombrado usa el mismo modelo
  modal HTML que los demás diálogos.
- Los SVG se sirven junto con el HTML. El diseño usa fondos sólidos y
  estados de foco y herramienta activa por CSS, sin animaciones.

## Identidad y distribución de controles (Fase 1.2)

- La copia local de [Aether](https://github.com/WildKyuri/aether) sirvió de
  referencia: `src/index.css` define Inter, Plus Jakarta Sans, el acento
  `#f2b596` y las superficies oscuras; `Header.jsx` y `Dock.jsx` aportan las
  agrupaciones, los iconos Lucide, los separadores y los estados activos.
  Ink empaqueta las fuentes y conserva paneles sólidos, bordes redondeados
  y sombras estáticas.
- La cabecera conserva a la vista el documento, el guardado y las acciones
  OCR, exportación y limpieza. La barra inferior agrupa zoom, ajuste y
  plantilla. La biblioteca plegable señala el documento actual con un
  borde cálido y conserva los menús por fila.
- `src/renderer/floating-toolbar.ts` adapta el agarre y la posición relativa
  de `src/presentation/global-toolbar.ts` de Caelestia-Ink. La barra empieza
  centrada arriba. Restringe el arrastre al puntero dueño del gesto, admite
  lápiz en contacto y restaura la posición previa cuando el gesto se cancela.
  `ResizeObserver` reaplica la posición al redimensionar el lienzo, abrir la
  biblioteca o plegar la barra; el rango vertical reserva la barra inferior.
- La posición y el plegado se guardan en `localStorage` del renderer por
  perfil. Las barras son hermanas de `#surface`; sus fondos y separadores
  dejan pasar el puntero y solo los controles reciben eventos. No se
  introduce otro canal de persistencia de documentos ni se cambia el motor.

## Interacción de escritura (Fase 1.3)

- Al pulsar un botón de las barras con lápiz, se deja que el clic siga el
  hit-test hasta soltar y se libera cualquier captura implícita. Después de
  un clic de puntero, el lienzo recibe el foco. La activación por teclado
  conserva el foco en el botón; `aria-pressed` sigue representando la
  herramienta activa. Solo el agarre inicia el arrastre de la toolbar.
- `SpacePan` toma el gesto antes de la selección. Espacio activa la mano y
  cambia el cursor sin conmutar la herramienta de dibujo. El paneo cambia
  solo la vista: los identificadores seleccionados y sus puntos se
  conservan. Si se suelta Espacio antes que la punta, ese gesto se detiene
  hasta levantarla y no se convierte en dibujo o transformación. Los
  campos, botones enfocados y diálogos conservan su uso de Espacio.
- `SelectionController` mantiene el dueño de cada gesto y revierte
  movimientos o escalados provisionales si pierde la captura o recibe una
  cancelación. `Esc` descarta el gesto y limpia la selección; perder el
  foco finaliza la tinta en curso y revierte transformaciones no confirmadas.

## Persistencia

- **Identidad**: `library/index.json` v2 guarda carpetas, pizarras y cuadernos.
  Renombrar una pizarra mueve su archivo y conserva el id; el nombre de una
  página solo cambia en su manifiesto. Un `.blackboard` independiente sin
  entrada se adopta sin reescribirlo.
- **Sesión**: al abrir se crea un `token` aleatorio. Cada `save` debe llevarlo;
  un guardado tardío de otra sesión se rechaza.
- **Transporte**: el renderer envía el documento confirmado como JSON
  compacto. Main valida el JSON y aplica el flujo de escritura habitual.
- **Cola**: `DocumentStore` agrupa commits por ruta, mantiene una revisión y
  escribe en serie. Al navegar se espera la revisión de la ruta original;
  un guardado rechazado o en conflicto impide el cambio normal de documento.
  El estado «Guardado» corresponde a la última revisión escrita y verificada.
- **Escritura atómica**: `atomicWrite` escribe en un temporal, hace `fsync` y
  renombra. Un fallo deja los bytes anteriores o los nuevos, nunca un archivo
  truncado.
- **Anti-sobrescritura**: antes de renombrar se compara el contenido en disco
  con el último contenido verificado. Si cambió, `DrawingConflictError` y el
  documento queda en conflicto; la copia externa no se pisa.
- **Recuperación**: `FsRecoveryStore` guarda dos ranuras alternas por documento
  fuera de la carpeta de dibujos. Si el archivo está vacío o ilegible y hay una
  instantánea válida, se carga en solo lectura y se pide confirmación.
- **Cierre inesperado**: al reabrir se aplica el mismo camino de recuperación;
  nunca se escribe hasta confirmar.
- **Archivos inválidos**: `deserialize` devuelve `readonly` ante JSON roto,
  estructura inválida o versión futura. En ese estado `commit` es un no-op.

## Cuadernos (Fase 2.1)

- `NotebookService` administra un manifiesto v1 con el orden y metadatos de las
  páginas. Cada página reutiliza `.blackboard` v3, `DocumentStore` y las
  ranuras de recuperación de su propia ruta. Dibujar no modifica el manifiesto.
- El proceso principal serializa las operaciones estructurales de IPC. El
  renderer conserva vista e historial de páginas visitadas en memoria y
  descarta el historial si los trazos leídos difieren después de reabrir.
- El OCR de cuaderno lee el manifiesto y los archivos bajo esa misma cola,
  antes de llamar a Ollama. Cada captura contiene el hash de los bytes, la
  plantilla y los trazos de cada página, y un perfil temporal de OCR mantenido
  en main. Las páginas se convierten en serie con el pipeline existente.
- [Formato, papelera, migración y exportación](NOTEBOOKS.md).

## OCR y exportación

1. El renderer captura el archivo completo o solo los trazos seleccionados.
2. `createRecognitionSnapshot` calcula huella SHA-256, límites y regiones
   Cornell si hay plantilla.
3. `CanvasReferenceRenderer` rasteriza a PNG (fondo blanco, tinta oscura).
4. El PNG viaja por IPC a main; `OcrService` valida URL local, puerto, modelo y
   timeout, y llama a `/api/chat` de Ollama con reintentos acotados.
5. `ConvertBlackboardUseCase` segmenta (o usa la página completa), ensambla
   Markdown/LaTeX, y genera SVG solo para regiones gráficas o pendientes.
6. La vista previa es editable. Exportar escribe primero los SVG y al final la
   nota, con nombre libre (`Nombre 2.md` si ya existe). Nunca sobrescribe.

## IPC

Canales expuestos por `window.aether`:

- `app.info`
- `documents.list/create/open/save/flush/import/rename/moveToTrash/reveal/confirmRecovery`
- eventos `documents:save-state`, `documents:external-change`
- `settings.get/update`
- `ocr.status/run`
- `export.pickFolder/markdown`

Cada handler comprueba que el remitente sea la ventana principal.

## Reutilizado de Caelestia-Ink

`entities`, `geometry`, `page-guide`, `cornell-geometry`, `stroke-manager`,
`tool-manager`, `drawing-engine` (antes `canvas-renderer`), `selection-controller`,
`selection-geometry`, `space-pan`, `scrubby-zoom`, `eraser-service`,
`file-format`, `export-service`, `vector-clipboard`, `recognition` y todo el
subárbol `recognition/` (snapshot, segmentación, ensambladores, Cornell),
`document-store`, y el diseño de `recovery-store`.

## Escrito para Electron

`src/main/index.ts`, `library.ts`, `fs-repository.ts`, `fs-recovery-store.ts`,
`settings-service.ts`, `ocr-service.ts`, `export-service.ts`, `names.ts`;
`src/preload/index.ts`; `src/renderer/editor.ts`, `main.ts`, `conversion.ts`,
`input-diagnostics.ts`, HTML y CSS; `src/ocr/*`; `src/core/pointer-samples.ts`;
`scripts/build.mjs`, `scripts/launch.mjs`; pruebas.

`scripts/launch.mjs` pasa la opción Ozone antes de que Chromium arranque cuando
se elige un backend explícito (`--ozone-platform` se lee antes de que exista
el `app` de JavaScript).

## Futuro (no implementado)

Cornell nativo ya tiene geometría y ensamblador; faltan cuadernos multipágina,
plantillas A4/Carta completas en UI, anotación de PDF, exportación directa al
vault y tarjetas Aether. La capa `core` no depende de Electron, así que esos
flujos pueden añadirse sin tocar el motor.
