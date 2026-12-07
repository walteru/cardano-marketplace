// Tests offline: arman txs reales sobre UTxOs simuladas. Sin evaluator, Mesh
// evalúa el script localmente en `complete()`; después se decodifica el CBOR.

import {
  OfflineFetcher,
  mConStr0,
  pubKeyAddress,
  serializeAddressObj,
  type Data,
  type IFetcher,
  type UTxO,
} from "@meshsdk/core";
import { deserializeTx, fromBuilderToPlutusData } from "@meshsdk/core-cst";
import { describe, expect, it } from "vitest";
import { script, scriptAddress } from "./contrato";
import {
  COMPRAR,
  DEPOSITO,
  buildCancelarTx,
  buildComprarTx,
  buildPublicarTx,
  datumPublicacion,
  gastar,
  leerAda,
  leerPublicaciones,
  nftsDe,
  partesDe,
  pkhDe,
  type Publicacion,
  type WalletLike,
} from "./marketplace";
import { confirmadas, revisarEntradas } from "./tx";

const ADA = 1_000_000n;
const PRECIO = 10n * ADA;
const RECHAZO = /script evaluation failed/;
const A = serializeAddressObj(pubKeyAddress("0a".repeat(28), "aa".repeat(28)), 0);
const B = serializeAddressObj(pubKeyAddress("0b".repeat(28), "bb".repeat(28)), 0);
const NFT = "0f".repeat(28) + Buffer.from("Prueba01").toString("hex");
const NFT2 = "0f".repeat(28) + Buffer.from("Prueba02").toString("hex");

const offline = new OfflineFetcher("preprod");
const fetcher = offline as unknown as IFetcher;
let n = 0;

function utxo(address: string, ada: bigint, units: string[] = [], extra: Partial<UTxO["output"]> = {}): UTxO {
  const u: UTxO = {
    input: { txHash: (++n).toString(16).padStart(64, "0"), outputIndex: 0 },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: ada.toString() }, ...units.map((unit) => ({ unit, quantity: "1" }))],
      ...extra,
    },
  };
  offline.addUTxOs([u]);
  return u;
}

function wallet(address: string, extra: UTxO[] = []): WalletLike {
  const us = [utxo(address, 100n * ADA), utxo(address, 5n * ADA), ...extra];
  return { getChangeAddress: async () => address, getUtxos: async () => us, getCollateral: async () => [us[1]] };
}

const cbor = (d: Data): string => fromBuilderToPlutusData({ type: "Mesh", content: d }).toCbor();

function publicada(unit = NFT, precio = PRECIO, vendedor = A): Publicacion {
  const u = utxo(scriptAddress, DEPOSITO, [unit], { plutusData: cbor(datumPublicacion(vendedor, precio)) });
  return leerPublicaciones([u])[0];
}

const cuerpo = (hex: string) => deserializeTx(hex).body().toCore();
const salidas = (hex: string) =>
  cuerpo(hex).outputs.map((o) => ({
    address: String(o.address),
    coins: BigInt(o.value.coins),
    tokens: [...(o.value.assets ?? new Map())].map(([id, q]) => `${id}:${q}`),
  }));

describe("publicar", () => {
  it("deja el NFT, el depósito y un datum que se vuelve a leer igual", async () => {
    const hex = await buildPublicarTx(fetcher, wallet(A, [utxo(A, 2n * ADA, [NFT])]), NFT, PRECIO);
    const o = cuerpo(hex).outputs[0];
    expect(salidas(hex)[0]).toEqual({ address: scriptAddress, coins: DEPOSITO, tokens: [`${NFT}:1`] });
    const datum = deserializeTx(hex).body().outputs()[0].datum()!.asInlineData()!.toCbor();
    expect(o.datum).toBeDefined();
    const [p] = leerPublicaciones([utxo(scriptAddress, DEPOSITO, [NFT], { plutusData: datum })]);
    expect(p).toMatchObject({ vendedor: A, vendedorPkh: pkhDe(A), precio: PRECIO, deposito: DEPOSITO, unit: NFT });
  });

  it("rechaza un precio menor al mínimo o un NFT que la wallet no tiene", async () => {
    await expect(buildPublicarTx(fetcher, wallet(A, [utxo(A, 2n * ADA, [NFT])]), NFT, 1n)).rejects.toThrow(/mínimo/);
    await expect(buildPublicarTx(fetcher, wallet(A), NFT, PRECIO)).rejects.toThrow(/no tiene ese NFT/);
  });

  it("no gasta la UTxO que lleva un reference script", async () => {
    const ref = utxo(A, 50n * ADA, [], { scriptHash: "cc".repeat(28) });
    const hex = await buildPublicarTx(fetcher, wallet(A, [ref, utxo(A, 2n * ADA, [NFT])]), NFT, PRECIO);
    expect(cuerpo(hex).inputs.map((i) => String(i.txId))).not.toContain(ref.input.txHash);
  });
});

describe("comprar", () => {
  it("el script aprueba: NFT al comprador, precio + depósito al vendedor", async () => {
    const hex = await buildComprarTx(fetcher, wallet(B), publicada());
    const s = salidas(hex);
    expect(s[0]).toMatchObject({ address: B, tokens: [`${NFT}:1`] });
    expect(s[1]).toEqual({ address: A, coins: PRECIO + DEPOSITO, tokens: [] });
  });

  it("funciona con un vendedor sin stake", async () => {
    const sinStake = serializeAddressObj(pubKeyAddress("0a".repeat(28)), 0);
    const p = publicada(NFT, PRECIO, sinStake);
    expect(p.vendedor).toBe(sinStake);
    expect(salidas(await buildComprarTx(fetcher, wallet(B), p))[1].address).toBe(sinStake);
  });

  it("el vendedor no se compra a sí mismo", async () => {
    await expect(buildComprarTx(fetcher, wallet(A), publicada())).rejects.toThrow(/propia publicación/);
  });

  it("el script rechaza pagar 1 lovelace de menos o pagarle a otro", async () => {
    const menos = { ...publicada(), precio: PRECIO - 1n };
    await expect(buildComprarTx(fetcher, wallet(B), menos)).rejects.toThrow(RECHAZO);
    const aOtro = { ...publicada(), vendedor: B };
    await expect(buildComprarTx(fetcher, wallet(B), aOtro)).rejects.toThrow(RECHAZO);
  });

  it("el script rechaza llevarse dos NFT con un solo pago", async () => {
    const [p, q] = [publicada(NFT), publicada(NFT2)];
    const w = wallet(B);
    const [fondos, c] = await w.getUtxos();
    const tx = gastar(fetcher, p, COMPRAR)
      .spendingPlutusScriptV3()
      .txIn(q.utxo.input.txHash, q.utxo.input.outputIndex, q.utxo.output.amount, q.utxo.output.address)
      .txInInlineDatumPresent()
      .txInRedeemerValue(COMPRAR, "Mesh")
      .txInScript(script.code)
      .txOut(B, [{ unit: NFT, quantity: "1" }, { unit: NFT2, quantity: "1" }])
      .txOut(A, [{ unit: "lovelace", quantity: (PRECIO + DEPOSITO).toString() }])
      .txInCollateral(c.input.txHash, c.input.outputIndex, c.output.amount, c.output.address)
      .changeAddress(B)
      .selectUtxosFrom([fondos]);
    await expect(tx.complete()).rejects.toThrow(RECHAZO);
  });
});

describe("cancelar", () => {
  it("el script aprueba con la firma del vendedor, que recupera NFT y depósito", async () => {
    const hex = await buildCancelarTx(fetcher, wallet(A), publicada());
    expect(salidas(hex)[0]).toEqual({ address: A, coins: DEPOSITO, tokens: [`${NFT}:1`] });
    expect([...(cuerpo(hex).requiredExtraSignatures ?? [])].map(String)).toEqual([pkhDe(A)]);
  });

  it("la app y el script rechazan a quien no es el vendedor", async () => {
    await expect(buildCancelarTx(fetcher, wallet(B), publicada())).rejects.toThrow(/Solo el vendedor/);
    const trucada = { ...publicada(), vendedorPkh: pkhDe(B), vendedor: B };
    await expect(buildCancelarTx(fetcher, wallet(B), trucada)).rejects.toThrow(RECHAZO);
  });
});

describe("leer publicaciones", () => {
  const ok = cbor(datumPublicacion(A, PRECIO));
  it.each<[string, () => UTxO]>([
    ["sin datum", () => utxo(scriptAddress, DEPOSITO, [NFT])],
    ["con otro datum", () => utxo(scriptAddress, DEPOSITO, [NFT], { plutusData: cbor(mConStr0(["0a".repeat(28)])) })],
    ["con datum que no es CBOR", () => utxo(scriptAddress, DEPOSITO, [NFT], { plutusData: "ff" })],
    ["sin token", () => utxo(scriptAddress, DEPOSITO, [], { plutusData: ok })],
    ["con dos tokens", () => utxo(scriptAddress, DEPOSITO, [NFT, NFT2], { plutusData: ok })],
    ["con precio 0", () => utxo(scriptAddress, DEPOSITO, [NFT], { plutusData: cbor(datumPublicacion(A, 0n)) })],
    ["en otra dirección", () => utxo(A, DEPOSITO, [NFT], { plutusData: ok })],
  ])("ignora una UTxO %s", (_, u) => {
    expect(leerPublicaciones([u()])).toEqual([]);
  });

  it("ignora varias unidades del mismo token", () => {
    const u = utxo(scriptAddress, DEPOSITO, [NFT], { plutusData: ok });
    u.output.amount[1].quantity = "2";
    expect(leerPublicaciones([u])).toEqual([]);
  });
});

describe("utilidades", () => {
  it("leerAda", () => {
    expect(["10", "10,5", "0.000001"].map(leerAda)).toEqual([PRECIO, 10_500_000n, 1n]);
    expect(["", "-1", "1e3", "1.0000001", "1.000,5"].map(leerAda)).toEqual([null, null, null, null, null]);
  });

  it("nftsDe solo devuelve tokens con una unidad en total", () => {
    expect(nftsDe([utxo(A, ADA, [NFT, NFT2]), utxo(A, ADA, [NFT2])])).toEqual([NFT]);
  });

  it("partesDe muestra texto o hex", () => {
    expect(partesDe(NFT)).toEqual({ politica: "0f".repeat(28), nombre: "Prueba01" });
    expect(partesDe("0f".repeat(28) + "ff00").nombre).toBe("ff00");
  });
});

describe("controles contra Koios", () => {
  const responde = (f: (body: { _utxo_refs: string[] }) => unknown): typeof fetch =>
    (async (_u: unknown, init?: RequestInit) =>
      new Response(JSON.stringify(f(JSON.parse(String(init?.body)))))) as unknown as typeof fetch;
  const info = (gastada: (ref: string) => boolean, address = B) =>
    responde((b) =>
      b._utxo_refs.map((r) => ({
        tx_hash: r.split("#")[0],
        tx_index: Number(r.split("#")[1]),
        address,
        is_spent: gastada(r),
      })),
    );

  it("acepta entradas disponibles y distingue publicación vendida de wallet atrasada", async () => {
    const hex = await buildComprarTx(fetcher, wallet(B), publicada());
    await expect(revisarEntradas("/k", hex, info(() => false))).resolves.toBeUndefined();
    await expect(revisarEntradas("/k", hex, info(() => true, scriptAddress))).rejects.toThrow(/ya se vendió/);
    await expect(revisarEntradas("/k", hex, info(() => true))).rejects.toThrow(/no sincronizó/);
    await expect(revisarEntradas("/k", hex, responde(() => []))).rejects.toThrow(/no sincronizó/);
  });

  it("confirmadas exige al menos una confirmación", async () => {
    const f = responde(() => [
      { tx_hash: "a", num_confirmations: 1 },
      { tx_hash: "b", num_confirmations: null },
    ]);
    expect(await confirmadas("/k", ["a", "b"], f)).toEqual(["a"]);
  });
});
