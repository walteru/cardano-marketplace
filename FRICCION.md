# Registro de fricción · cardano-marketplace

Qué fue fácil y qué costó, con cómo se resolvió.

## Fácil

- **Arrancar con `cardano-starter`:** proyecto generado, dependencias instaladas
  y tests de la plantilla en verde en medio minuto.
- **Reusar patrones:** "una sola UTxO del script por tx" y los tests offline de
  `cardano-escrow`, y la elección de colateral de `cardano-vesting`. El contrato
  compiló al primer intento.
- **`Address` completa en el datum:** el pago se compara con la dirección exacta
  del vendedor, incluido el stake, sin código extra en Aiken.

## Fricción

| # | Dónde | Qué pasó | Cómo lo resolví |
|---|---|---|---|
| 1 | Lace | Con la publicación ya confirmada, Lace seguía informando el NFT en la cuenta: aparecía a la vez en la wallet y en venta. | Antes de firmar, la app verifica en Koios que las entradas no estén gastadas. Después se agregó un aviso de «wallet atrasada». |
| 2 | UX | Al recargar, la app perdía la conexión con la wallet y mostraba «Comprar» en gris sin explicar por qué. Pasó dos veces durante la prueba. | Reconexión automática si la wallet ya autorizó el sitio (`isEnabled`, sin abrir ventanas) y el texto «Conectá la wallet para operar». |
| 3 | Lace | Para probar con dos cuentas hay que cambiar de cuenta en Lace, quitar el sitio de «DApps autorizadas» y reconectar. | Documentado. La app compara la dirección antes de cada operación. |
| 4 | Diseño | El ledger exige ADA junto al NFT. Si el contrato solo mira el precio, el vendedor pierde ese depósito al vender. | El contrato exige precio + depósito. |
| 5 | Mesh | `@meshsdk/core` no exporta su `package.json`: leer la versión con `require` falla con `ERR_PACKAGE_PATH_NOT_EXPORTED`. | Fijar a mano la misma versión de `@meshsdk/core-cst` (`^1.9.2`). |
