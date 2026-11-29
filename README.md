# Corralón — sistema de gestión

Reemplazo a medida de Ábaco para un corralón de materiales de Tandil. Ver `CLAUDE.md` y la carpeta `docs/`.

## Facturación ARCA

La demo factura contra un **simulador de ARCA** (`ARCA_MODE=mock`, el valor por defecto): da CAE falsos (empiezan con 7) y no se conecta con ARCA. Con `ARCA_MOCK_FAIL` se simulan caídas y rechazos.

Para conectarla con ARCA de verdad (primero homologación) ver [`docs/ARCA.md`](docs/ARCA.md): pasos para pedir el certificado, variables de entorno, prueba desde la terminal y la lista de lo que **no se pudo verificar sin certificado** y hay que confirmar en la primera prueba.
