# Cuadernos — Fase 2.1

## Uso

1. Abre **Nueva → Nuevo cuaderno**. El primer acceso a un cuaderno vacío crea una página.
2. Navega desde las miniaturas o con los botones anterior/siguiente. Al reabrir un cuaderno se recupera la última página visitada. El zoom, el paneo y el historial se conservan en la sesión; el historial se invalida si otro proceso cambia los trazos.
3. Usa el menú de cada página para renombrar, insertar antes o después, duplicar, cambiar posición, copiar o mover a otro cuaderno. También se puede reordenar arrastrando. Deja el nombre en blanco para mostrar un nombre basado en su posición.
4. **Recuperar página…** lista las páginas eliminadas de ese cuaderno, incluso tras reiniciar. La confirmación de eliminación no modifica las demás páginas.
5. Arrastra una pizarra al cuaderno para copiarla como página. **Convertir en página de cuaderno…** requiere confirmación y deja el original en la papelera de la biblioteca.
6. Ajusta tamaño y rayado de cada página. Rayado, cuadrícula y punteado se dibujan como guías de hoja; no se incluyen en el OCR. Cambiar de plantilla no desplaza ni recorta trazos.

## Formato y persistencia

| Ruta relativa al perfil | Contenido |
| --- | --- |
| `library/index.json` | Índice v2: carpetas, pizarras y cuadernos. |
| `library/notebooks/<id>/notebook.json` | Manifiesto v1: id de cuaderno, metadatos, orden e ids de página. |
| `library/notebooks/<id>/pages/<pageId>.blackboard` | Una página v3 con trazos, plantilla y fondo; el nombre no se usa en la ruta. |
| `library/trash/pages/` | Archivo recuperable y metadatos de posición e identidad. |
| `recovery/` | Instantáneas del `DocumentStore`; aisladas por ruta. |

Se reutiliza `.blackboard` para conservar presión, perfiles, colores, geometría y grupos. Un archivo monolítico habría obligado a volver a escribir todas las páginas al guardar una sola. La cola, el token de apertura y la revisión de `DocumentStore` separan los guardados por página; las miniaturas y el OCR no escriben en el lienzo.

Las altas publican el archivo antes de incluirlo en el manifiesto. La eliminación deja una copia y una ficha antes de retirar la entrada; la recuperación reinserta el mismo id en la posición original si sigue disponible. El traslado entre cuadernos publica primero el destino. Una interrupción entre ambos manifiestos puede dejar dos entradas; repetir el traslado con bytes idénticos completa la operación. Si los bytes ya difieren, ambas copias se conservan. Una interrupción en un alta puede dejar un archivo sin entrada.

## Migración y reversión

1. Cierra la aplicación. Para probar o volver a la versión anterior, usa una copia completa del perfil, incluida `recovery/`, mediante `AETHER_USER_DATA`.
2. La primera apertura reconoce el índice v1, guarda `library/index.json.v1.bak` y escribe el índice v2 de forma atómica. Conserva los ids y los archivos de pizarra; no convierte pizarras automáticamente.
3. Para volver a 0.2.0, abre la copia del perfil anterior a la migración. La copia del índice v1 permite consultar la organización original, pero no describe los cambios posteriores ni los cuadernos.

La migración se comprobó con datos temporales. Un índice ilegible o de versión desconocida se conserva y bloquea la apertura de la biblioteca.

## OCR y Markdown

- **Selección** y **Página completa** reutilizan la conversión anterior. Una selección y una página libre exportan sin frontmatter. Una página Cornell completa genera únicamente `cssclasses: [cornell-note]` como propiedad, en formato YAML de lista.
- **Cuaderno completo** congela el orden, los ids, el hash de revisión, las guías, los trazos, el perfil de Ollama y el modo Automático/Separado. La cola procesa una página a la vez; cancelar conserva las completadas. Una página vacía tiene una entrada de salida y no llama al modelo.
- La vista previa permite editar la nota de cuaderno o cada página. **Exportar por separado** escribe notas numeradas en el orden capturado. Los ajustes del borrador conjunto y los de cada página se editan de forma independiente.
- Una conversión completa y homogénea puede exportarse como una nota con títulos y rutas SVG relativas. Un cuaderno Cornell lleva un único frontmatter. Si hay mezcla de formatos o páginas pendientes, quedan disponibles los borradores individuales.
- Cada exportación crea un archivo nuevo; si el nombre existe, añade un sufijo. Si falla una exportación por lotes, los archivos que ya terminaron permanecen. No hay sincronización con un vault.

## Verificación y límites

- [Pruebas y mediciones](TESTING.md#fase-21-biblioteca-y-cuadernos).
- Se conserva una página editable por ventana. La captura de OCR multipágina carga todos sus archivos en memoria antes de empezar; no está pensada para cuadernos arbitrariamente grandes.
- Falta repetir la escritura y el OCR multipágina con la XP-Pen y tinta real. También falta ensayar cortes abruptos entre cada escritura de metadatos en distintos sistemas de archivos.
