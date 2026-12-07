// El contrato (onchain/validators/marketplace.ak), leído del blueprint
// CIP-57 que copia `npm run sync-contract`. Lógica pura: se prueba en Node.

import {
  applyCborEncoding,
  serializePlutusScript,
  type PlutusScript,
} from "@meshsdk/core";
import blueprint from "../plutus.json";

export const NETWORK = "preprod" as const;
export const NETWORK_ID = 0; // 0 = testnets, 1 = mainnet

/** `<archivo>.<validador>.<propósito>`: cambialo si renombrás el validador. */
export const VALIDATOR_TITLE = "marketplace.marketplace.spend";

const validator = blueprint.validators.find((v) => v.title === VALIDATOR_TITLE);
if (!validator) throw new Error(`${VALIDATOR_TITLE} no está en plutus.json: corré npm run sync-contract`);

export const script: PlutusScript = {
  code: applyCborEncoding(validator.compiledCode),
  version: "V3",
};
export const scriptHash: string = validator.hash;
export const scriptAddress: string = serializePlutusScript(script, undefined, NETWORK_ID).address;
