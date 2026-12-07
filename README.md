# cardano-marketplace

Marketplace simple de NFT en Cardano (**Preprod**): el vendedor deja el NFT en
un contrato con un precio, y el contrato lo entrega solo si el vendedor cobra.
Contrato en Aiken (Plutus V3) y app React + Vite + Mesh con una wallet CIP-30.

Simulacro para el Developer Experience Hackathon (10/12/2026), hecho con la
plantilla `cardano-starter`. Tiempos por etapa en [`TIEMPOS.md`](TIEMPOS.md).

## Cómo funciona

Cada publicación es una UTxO en la dirección del contrato, con el NFT, 2 ADA de
depósito y el datum `{ vendedor, precio }`.

| Acción | Quién | Qué exige el contrato |
|---|---|---|
| *Publicar* | el vendedor | Nada: es un envío al contrato, no lo ejecuta. |
| `Comprar` | cualquiera | Una salida a la dirección exacta del vendedor con al menos `precio` + depósito. |
| `Cancelar` | el vendedor | Su firma. |

- La tx puede gastar **una sola** publicación: así un mismo pago no sirve para
  llevarse dos NFT (*double satisfaction*).
- El depósito vuelve siempre al vendedor: el precio publicado es lo que gana él
  y lo que paga el comprador, aparte de las comisiones de red.
- Como publicar no ejecuta el contrato, la app ignora las UTxOs con datum
  inválido, precio no positivo o que no tengan exactamente 1 unidad de un solo
  token. Muestra la política completa: el nombre lo puede copiar cualquiera.
- Antes de pedir la firma, la app verifica en Koios que las entradas sigan
  disponibles, porque la wallet puede estar atrasada.

Fuera de alcance: imágenes y metadatos, colecciones, ofertas, regalías,
comisión del marketplace y cambiar el precio (hay que cancelar y republicar).

## Probado en Preprod

7 de diciembre de 2026, con dos cuentas de Lace y el NFT `Mercado01`. Datos
verificados en Koios.

| # | Acción | Cuenta | Transacción | Ejecución | Fee (tADA) |
|---|---|---|---|---|---|
| 1 | Publicar a 10 tADA | A | [`9e8a7348…`](https://preprod.cardanoscan.io/transaction/9e8a7348793bcc89f1e5f58bffb11230c59199698f9f9b7d50fa0f44d8628947) | no ejecuta | 0,174917 |
| 2 | Comprar | B | [`db8d72b5…`](https://preprod.cardanoscan.io/transaction/db8d72b5fc7f30db31aca0bca8a5058cf7ea5556752cf351b4b185a7adfe534e) | 92.912 mem / 38,3 M CPU | 0,224005 |
| 3 | Publicar a 10 tADA | B | [`dcf5d3b0…`](https://preprod.cardanoscan.io/transaction/dcf5d3b03ee7c2b027b5a9569ecc73ee78ff8a3936ea24a980b9d71aaa80949f) | no ejecuta | 0,174741 |
| 4 | Cancelar | B | [`4eb99c8f…`](https://preprod.cardanoscan.io/transaction/4eb99c8f3c9410b313a98fe19cf003187e0f7cc8bdcd581605f85c529fc6b152) | 57.047 mem / 23,0 M CPU | 0,219420 |

- Contrato: `d6d86b6061f4f0f0b0d987024b1c5aa54609980e2a8c8b0cc45d1bb4` (mismo hash que `plutus.json`).
- En la compra, A recibió 12 tADA (10 + 2 de depósito) y B gastó 10 más la comisión.

## Requisitos

- Node 22 (`nvm use`).
- Una wallet CIP-30 (Lace) en **Preprod** con tADA del
  [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

## Arranque

```bash
cd onchain && npm i && npm run check      # tests del contrato
cd ../app && npm i && npm test            # tests off-chain
npm run dev                               # http://localhost:5180
```

## Estructura

| Ruta | Qué es |
|---|---|
| `onchain/validators/marketplace.ak` | Contrato y sus 16 tests (validados quitando cada regla). |
| `onchain/plutus.json` | Blueprint CIP-57 generado por `aiken build`. |
| `app/src/lib/contrato.ts` | Lee el blueprint: script, hash y dirección. |
| `app/src/lib/marketplace.ts` | Lee publicaciones y arma publicar, comprar y cancelar. |
| `app/src/lib/tx.ts` | Controla las entradas antes de firmar y las confirmaciones. |
| `app/src/lib/koios.ts` | Lectura de UTxOs vía Koios que propaga errores. |
| `app/src/App.tsx` | Pantalla: wallet, publicar, en venta y transacciones. |
| `app/vite.config.ts` | Polyfills de Node para Mesh y proxy `/koios` → Koios Preprod. |
| `.github/workflows/ci.yml` | CI: `onchain` (fmt, check, build, blueprint al día) y `app` (blueprint igual, lint, test, build). |

## Comandos

| Dónde | Comando | Qué hace |
|---|---|---|
| `onchain` | `npm run check` | `aiken check`: tests del contrato. |
| `onchain` | `npm run build` | `aiken build`: regenera `plutus.json`. |
| `onchain` | `npm run fmt` | `aiken fmt`. |
| `app` | `npm run sync-contract` | `aiken build` y copia `plutus.json` a `app/src/`. |
| `app` | `npm test` / `npm run lint` / `npm run build` | Vitest / oxlint / `tsc -b && vite build`. |
| `app` | `npm run dev` | Servidor local con el proxy `/koios`. |

Si cambiás el contrato, corré `npm run sync-contract` y commiteá los dos
`plutus.json`: el CI verifica que estén al día y que sean iguales. Si renombrás
el validador, actualizá `VALIDATOR_TITLE` en `app/src/lib/contrato.ts`.

## Despliegue

`npm run build` genera `app/dist/`, un sitio estático. En el servidor hace falta
el mismo proxy que da Vite en desarrollo, por ejemplo con nginx:

```nginx
location /koios/ {
    proxy_pass https://preprod.koios.rest/api/v1/;
    proxy_set_header Host preprod.koios.rest;
    proxy_ssl_server_name on;
    proxy_set_header Authorization "";
}
```

O compilá con `VITE_KOIOS_URL=https://preprod.koios.rest/api/v1` si el navegador
recibe bien los headers CORS de Koios.

## Fricción

Cada traba se anota en [`FRICCION.md`](FRICCION.md).
