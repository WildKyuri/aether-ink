# Cuadernos — Fase 2.1.1

## Uso

1. Abre **Nueva → Nuevo cuaderno**. El primer acceso a un cuaderno vacío crea una página.
2. Navega desde las miniaturas, los botones anterior/siguiente o `Ctrl+RePág` / `Ctrl+AvPág`. Cada cuaderno recuerda su última página. El zoom y el paneo se guardan por página en el perfil; el historial vive en la sesión y se invalida si otro proceso cambia los trazos.
3. Usa el menú de cada página para renombrar, insertar antes o después, duplicar, cambiar posición, copiar o mover a otro cuaderno. También se puede reordenar arrastrando. Deja el nombre en blanco para mostrar un nombre basado en su posición.
4. **Recuperar página…** lista las páginas eliminadas de ese cuaderno, incluso tras reiniciar. La confirmación de eliminación no modifica las demás páginas.
5. Usa **Copiar a cuaderno…** o **Mover a cuaderno…** desde una pizarra o una página. Elige carpeta, cuaderno y posición: principio, final o después de una página. Copiar crea otra identidad; mover conserva el id. Al mover una pizarra, su archivo independiente va a la papelera después de publicar la página.
6. Ajusta tamaño y rayado de cada página. Rayado, cuadrícula y punteado se dibujan como guías de hoja; no se incluyen en el OCR. Cambiar de plantilla no desplaza ni recorta trazos.

### Orden y creación dentro de carpetas

- Con ratón o lápiz, arrastra una fila hacia el borde superior o inferior de otra: la línea marca la inserción. El centro de una carpeta introduce el elemento en ella; el centro de un cuaderno admite una pizarra como copia. Soltar en el espacio sobrante mueve al final de la lista (o a la raíz de la biblioteca).
- `Esc` o la pérdida de foco cancela el arrastre. El menú de tres puntos también abre con clic derecho y permanece hasta una acción, una pulsación exterior o `Esc`.
- En el menú de una carpeta, **Nueva subcarpeta**, **Nuevo cuaderno** y **Nueva pizarra** crean el elemento directamente dentro de ella.

## Formato y persistencia

| Ruta relativa al perfil | Contenido |
| --- | --- |
| `library/index.json` | Índice v2: carpetas, pizarras, cuadernos y su orden manual por id. Un v2 anterior sin orden conserva su orden inicial al abrir. |
| `library/notebooks/<id>/notebook.json` | Manifiesto v1: id de cuaderno, metadatos, orden e ids de página. |
| `library/notebooks/<id>/pages/<pageId>.blackboard` | Una página v3 con trazos, plantilla y fondo; el nombre no se usa en la ruta. |
| `library/trash/pages/` | Archivo recuperable y metadatos de posición e identidad. |
| `recovery/` | Instantáneas del `DocumentStore`; aisladas por ruta. |

Se reutiliza `.blackboard` para conservar presión, perfiles, colores, geometría y grupos. Un archivo monolítico habría obligado a volver a escribir todas las páginas al guardar una sola. La cola, el token de apertura y la revisión de `DocumentStore` separan los guardados por página; las miniaturas y el OCR no escriben en el lienzo.

Las altas publican el archivo antes de incluirlo en el manifiesto. La eliminación deja una copia y una ficha antes de retirar la entrada; la recuperación reinserta el mismo id. El traslado entre cuadernos escribe una operación pendiente y publica primero el destino. En la reapertura se completa utilizando los mismos ids y bytes. Si se detectan dos versiones distintas, se conservan ambas. Una interrupción en un alta puede dejar un archivo sin entrada.

## Migración y reversión

1. Cierra la aplicación. Para probar o volver a la versión anterior, usa una copia completa del perfil, incluida `recovery/`, mediante `AETHER_USER_DATA`.
2. La primera apertura reconoce el índice v1, guarda `library/index.json.v1.bak` y escribe el índice v2 de forma atómica. Conserva los ids y los archivos de pizarra; no convierte pizarras automáticamente.
3. Para volver a 0.2.0, abre la copia del perfil anterior a la migración. La copia del índice v1 permite consultar la organización original, pero no describe los cambios posteriores ni los cuadernos.

La migración se comprobó con datos temporales. Un índice ilegible o de versión desconocida se conserva y bloquea la apertura de la biblioteca.

## OCR y Markdown

- **Selección** y **Página completa** reutilizan la conversión anterior. Una selección y una página libre exportan sin frontmatter. Una página Cornell completa genera únicamente `cssclasses: [cornell-note]` como propiedad, en formato YAML de lista.
- **Cuaderno completo** congela el orden, los ids, el hash de revisión, las guías, los trazos, el perfil de Ollama y el modo Automático/Separado. La cola procesa una página a la vez; cancelar conserva las completadas. Una página vacía tiene una entrada de salida y no llama al modelo.
- **Exportar** muestra Markdown de la selección, de la página o del cuaderno y separa el **SVG vectorial**. Si falta un borrador, ofrece iniciar OCR. Los borradores recientes se mantienen en memoria durante la sesión, con su alcance e identidad; las ediciones del borrador conjunto y de cada página son independientes.
- Elige **Cuaderno, una nota por página** para obtener notas numeradas en el orden capturado, o **Página actual** para guardar una sola. **Elegir carpeta…** y **Guardar** son pasos separados. El diálogo muestra cuántos archivos se esperan, sus nombres reales y los errores. Tras una salida confirmada puedes abrir la carpeta explícitamente.
- Una conversión completa y homogénea puede exportarse como una nota con títulos y rutas SVG relativas. Un cuaderno Cornell lleva un único frontmatter. Si hay mezcla de formatos o páginas pendientes, quedan disponibles los borradores individuales.
- Cada exportación crea un archivo nuevo; si el nombre existe, añade un sufijo. Si falla una exportación por lotes, los archivos que ya terminaron permanecen. No hay sincronización con un vault.
- El SVG de página o selección conserva la tinta vectorial y el fondo transparente. Se escribe por bloques en un archivo temporal y se publica cuando está completo. El diálogo indica el tamaño y el límite si se supera el presupuesto de exportación; se puede exportar una selección más pequeña.

## Verificación y límites

- [Pruebas gráficas y de interrupción](TESTING.md#fase-211-correcciones-de-cuadernos) y [mediciones de cuadernos](TESTING.md#fase-21-biblioteca-y-cuadernos).
- Se conserva una página editable por ventana. La captura de OCR multipágina carga todos sus archivos en memoria antes de empezar; no está pensada para cuadernos arbitrariamente grandes.
- El usuario confirmó el arrastre, los menús y los demás flujos de cuadernos con la XP-Pen Star 06: 26 de 27 comprobaciones. El único caso parcial fue la exportación SVG densa, corregida y verificada con [páginas sintéticas](TESTING.md#svg-de-páginas-densas). Las interrupciones verificadas fueron de proceso (`SIGKILL`); no simulan pérdida de alimentación.
