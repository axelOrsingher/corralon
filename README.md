# Corralón — sistema de gestión

Sistema de gestión a medida para un corralón de materiales de Tandil, pensado para reemplazar a Ábaco Software en el uso diario: mostrador, depósito y administración.

**Estado: demo del MVP casi completa, todavía sin relevamiento con el cliente.** El detalle de qué está hecho y qué falta está en [`docs/ESTADO.md`](docs/ESTADO.md).

## Levantar la demo

Requisitos: Node 24, pnpm 11, Docker Desktop.

```bash
cp .env.example .env        # en Windows: copy .env.example .env
docker compose up -d        # Postgres 17 en localhost:5433
pnpm install
pnpm db:seed                # borra la base local, migra y carga los datos de demo
pnpm dev                    # http://localhost:3000
```

Usuarios (contraseña `demo1234`): `admin@corralon.test`, `mostrador@corralon.test`, `deposito@corralon.test`.

`pnpm db:seed` es el único comando que hace falta para dejar la base lista. Borra todo lo que haya en la base local, así que no lo corras sobre datos que quieras conservar.

## Comandos

| Comando | Qué hace |
|---|---|
| `pnpm dev` | Servidor de desarrollo |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm build` | Los cuatro checks que tienen que pasar antes de commitear |
| `pnpm db:seed` | Resetea la base local y carga la demo |
| `pnpm db:migrate` | Aplica migraciones pendientes sin borrar datos |
| `pnpm db:generate` | Genera una migración a partir de cambios en el schema |
| `pnpm db:reset` | Borra la base local y aplica migraciones, sin datos |

En Windows, correr `pnpm test` desde PowerShell.

## Cargar datos reales

Desde `/admin/importar` (usuario admin) se cargan por Excel o CSV: artículos, listas de precios de proveedor, clientes y saldos iniciales (cuenta corriente, stock y acopios). Cada tipo tiene su plantilla descargable. El asistente muestra las diferencias antes de confirmar y no aplica nada hasta entonces.

## Facturación ARCA

La demo factura contra un **simulador de ARCA** (`ARCA_MODE=mock`, el valor por defecto): da CAE falsos (empiezan con 7) y no se conecta con ARCA. Con `ARCA_MOCK_FAIL` se simulan caídas y rechazos.

Para conectarla con ARCA de verdad (primero homologación) ver [`docs/ARCA.md`](docs/ARCA.md): pasos para pedir el certificado, variables de entorno, prueba desde la terminal y la lista de lo que **no se pudo verificar sin certificado** y hay que confirmar en la primera prueba.

## Documentación

Empezar por [`CLAUDE.md`](CLAUDE.md) (qué es el producto, reglas de negocio y cómo trabajar en el repo) y [`docs/ESTADO.md`](docs/ESTADO.md) (dónde estamos). El resto de `docs/` está indexado al final de `ESTADO.md`.

Regla del repo: código en inglés, interfaz en español, y todo cambio de alcance, modelo o decisión se refleja en los `.md` en el mismo commit.
