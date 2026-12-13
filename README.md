# Aether Ink

Aether Ink es un editor de escritura manuscrita para Linux. Guarda la tinta
como trazos vectoriales editables y, cuando hace falta compartir o reutilizar
los apuntes, permite convertirlos a Markdown con OCR opcional. Las ecuaciones
se conservan en LaTeX y los gráficos pueden acompañar la nota como SVG.
La edición funciona sin Ollama, sin Obsidian y sin conexión.

**[AppImage estable](https://github.com/WildKyuri/aether-ink/releases/tag/v0.2.0) ·
[Código en desarrollo](https://github.com/WildKyuri/aether-ink/tree/fase-2.1.1-validacion-manual-pendiente) ·
[Capturas y pruebas](https://github.com/WildKyuri/aether-ink/blob/fase-2.1.1-validacion-manual-pendiente/docs/TESTING.md#fase-211-correcciones-de-cuadernos)**

## Estado del proyecto

| Versión | Disponible |
| --- | --- |
| **0.2.0 estable** | AppImage para Linux x86_64. Pizarras `.blackboard`, lápiz sensible a la presión, selección rectangular y lazo, plantillas Cornell y OCR de la página o selección con vista previa editable. |
| **Fase 2.1.1, en desarrollo** | Carpetas y cuadernos multipágina, recuperación por página, reordenamiento con ratón y lápiz, OCR de cuaderno y exportación Markdown o SVG. **190 pruebas automatizadas aprobadas** y flujos gráficos comprobados en un perfil temporal. Queda pendiente la validación manual del usuario con la XP-Pen Star 06; todavía no hay un AppImage de esta rama. |

![Biblioteca de Aether Ink con un cuaderno multipágina y el menú de una carpeta abierto](https://raw.githubusercontent.com/WildKyuri/aether-ink/fase-2.1.1-validacion-manual-pendiente/docs/captures/phase-2.1.1/aether-211-menu-carpeta.png)

*Fase 2.1.1: biblioteca, lienzo y panel de páginas, con datos de prueba.*

## Probar Aether Ink

### AppImage estable

Descarga `Aether-Ink-0.2.0-linux-x86_64.AppImage` y `SHA256SUMS.txt` de
[GitHub Releases](https://github.com/WildKyuri/aether-ink/releases/tag/v0.2.0).
En el directorio de descarga:

```bash
sha256sum -c SHA256SUMS.txt
chmod +x Aether-Ink-0.2.0-linux-x86_64.AppImage
./Aether-Ink-0.2.0-linux-x86_64.AppImage
```

Si FUSE no está disponible, ejecuta el mismo archivo con
`APPIMAGE_EXTRACT_AND_RUN=1`.

### Rama de desarrollo

Requiere Linux con X11 o Wayland, Node.js 22.12 o posterior y npm.
`AETHER_USER_DATA` aísla la biblioteca de la versión instalada:

```bash
git clone --branch fase-2.1.1-validacion-manual-pendiente \
  https://github.com/WildKyuri/aether-ink.git
cd "$PWD/aether-ink"
npm ci
AETHER_USER_DATA="$(mktemp -d)" npm run dev
```

Para habilitar OCR, inicia Ollama en `http://127.0.0.1:11434` y descarga
`glm-ocr:q8_0`. Omite `ollama serve` si el servicio ya está en ejecución.

```bash
# En una terminal
ollama serve
# En otra terminal
ollama pull glm-ocr:q8_0
```

| Comando | Resultado |
| --- | --- |
| `npm run dev` | Compila y abre la aplicación con el backend automático de Electron. |
| `npm run dev:wayland` / `npm run dev:x11` | Prueba Wayland nativo o XWayland. |
| `npm run check` | Ejecuta la comprobación de tipos, las pruebas de Vitest y la compilación. |
| `npm run build` | Genera `dist/`. |
| `npm run appimage` | Empaqueta para Linux x86_64 con [appimagetool](https://github.com/AppImage/appimagetool/releases). |

Para empaquetar, descarga primero el binario de Electron con
`node node_modules/electron/cli.js --version`. Si `appimagetool` no está en el
`PATH`, indica su ruta con `APPIMAGETOOL`. El script escribe en
`release/<versión>/` y se detiene si el archivo de salida ya existe.

## Arquitectura y datos

- **Interfaz aislada.** Electron 43.8.9 y TypeScript. La interfaz usa
  `contextIsolation`, sandbox y `nodeIntegration: false`; el preload expone
  un contrato IPC tipado. El proceso principal valida las solicitudes y
  controla las operaciones de disco y red.
- **Persistencia con identidad estable.** Cada página tiene su propio
  `.blackboard`, separado del manifiesto que ordena el cuaderno. La cola de
  escritura por archivo, las revisiones verificadas y las copias de
  recuperación aíslan los guardados al cambiar de página.
- **OCR bajo demanda.** El destino predeterminado es Ollama local. HTTP solo
  se admite en loopback; un origen remoto configurado requiere HTTPS. El OCR
  por cuaderno captura las páginas y las procesa en serie. La vista previa
  se puede corregir antes de exportar.
- **Exportación controlada.** El usuario elige el destino. Si hay un archivo
  con el mismo nombre, la aplicación genera otro con sufijo. No hay
  sincronización automática con un vault.

El perfil de Electron contiene `library/drawings/` para pizarras,
`library/notebooks/` para cuadernos en desarrollo y `recovery/` para las copias
de recuperación.

## Documentación

- [Capas y persistencia](https://github.com/WildKyuri/aether-ink/blob/fase-2.1.1-validacion-manual-pendiente/docs/ARCHITECTURE.md)
- [Cuadernos, migración y exportación](https://github.com/WildKyuri/aether-ink/blob/fase-2.1.1-validacion-manual-pendiente/docs/NOTEBOOKS.md)
- [OCR, Cornell y LaTeX](https://github.com/WildKyuri/aether-ink/blob/fase-2.1.1-validacion-manual-pendiente/docs/OCR.md)
- [Diagnóstico de lápiz](docs/INPUT-PEN.md), [rendimiento](docs/PERFORMANCE.md) y [selección vectorial](docs/SELECTION.md)

## Flujo de desarrollo

Se utilizó OpenCode como herramienta de asistencia en la implementación,
las pruebas y la documentación. El
[registro de pruebas](https://github.com/WildKyuri/aether-ink/blob/fase-2.1.1-validacion-manual-pendiente/docs/TESTING.md)
distingue las comprobaciones automatizadas y gráficas de la validación
física pendiente.

Licencia [MIT](LICENSE). Consulta los [avisos de terceros](THIRD-PARTY-NOTICES.md).
