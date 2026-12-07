import { deserializeAddress, resolveScriptHash } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import blueprint from "../plutus.json";
import onchainBlueprint from "../../../onchain/plutus.json";
import { VALIDATOR_TITLE, script, scriptAddress, scriptHash } from "./contrato";

describe("contrato", () => {
  it("la copia de la app del blueprint es igual a la de onchain (sync-contract)", () => {
    expect(blueprint).toEqual(onchainBlueprint);
  });

  it("el hash del blueprint coincide con el del script compilado", () => {
    expect(resolveScriptHash(script.code, "V3")).toBe(scriptHash);
    expect(blueprint.validators.find((v) => v.title === VALIDATOR_TITLE)?.hash).toBe(scriptHash);
  });

  it("la dirección es de testnet y corresponde al script", () => {
    expect(scriptAddress.startsWith("addr_test1")).toBe(true);
    expect(deserializeAddress(scriptAddress).scriptHash).toBe(scriptHash);
  });
});
