import { describe, expect, it } from "vitest";
import { ChainReadError, formatAda, koiosUtxoFetcher, totalLovelace } from "./koios";

const URL = "https://preprod.koios.rest/api/v1";
const ADDR = "addr_test1vz0000000000000000000000000000000000000000000000000000";
const A = "ab".repeat(32);
const POLICY = "cd".repeat(28);

type Call = { url: string; init?: RequestInit };
function fakeFetch(body: unknown, status = 200, calls: Call[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

describe("koiosUtxoFetcher", () => {
  it("pide address_utxos de la dirección y mapea lovelace, tokens y datum", async () => {
    const calls: Call[] = [];
    const utxos = await koiosUtxoFetcher(
      URL,
      fakeFetch(
        [
          {
            tx_hash: A,
            tx_index: 1,
            address: ADDR,
            value: "2500000",
            datum_hash: "ee",
            inline_datum: { bytes: "d8799f41ff" },
            asset_list: [{ policy_id: POLICY, asset_name: "4e4654", quantity: "1" }],
          },
        ],
        200,
        calls,
      ),
    )(ADDR);

    expect(calls[0].url).toBe(`${URL}/address_utxos`);
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ _addresses: [ADDR], _extended: true });
    expect(utxos).toEqual([
      {
        input: { txHash: A, outputIndex: 1 },
        output: {
          address: ADDR,
          amount: [
            { unit: "lovelace", quantity: "2500000" },
            { unit: `${POLICY}4e4654`, quantity: "1" },
          ],
          dataHash: "ee",
          plutusData: "d8799f41ff",
        },
      },
    ]);
  });

  it("dirección sin UTxOs: lista vacía (no es un error)", async () => {
    expect(await koiosUtxoFetcher(URL, fakeFetch([]))(ADDR)).toEqual([]);
  });

  it("propaga errores HTTP con pista para el 429", async () => {
    await expect(koiosUtxoFetcher(URL, fakeFetch({}, 429))(ADDR)).rejects.toThrow(/429.*límite/);
    await expect(koiosUtxoFetcher(URL, fakeFetch({}, 502))(ADDR)).rejects.toThrow(/Koios respondió 502$/);
  });

  it("propaga fallos de red y respuestas inesperadas como ChainReadError", async () => {
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    await expect(koiosUtxoFetcher(URL, offline)(ADDR)).rejects.toBeInstanceOf(ChainReadError);
    await expect(koiosUtxoFetcher(URL, offline)(ADDR)).rejects.toThrow(/Sin conexión.*Failed to fetch/);
    await expect(koiosUtxoFetcher(URL, fakeFetch({ no: "array" }))(ADDR)).rejects.toThrow(/inesperada/);
    const notJson = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    await expect(koiosUtxoFetcher(URL, notJson)(ADDR)).rejects.toThrow(/inesperada/);
  });
});

describe("koiosUtxoFetcher con datos rotos (HTTP 200)", () => {
  const ok = {
    tx_hash: A,
    tx_index: 0,
    address: ADDR,
    value: "2000000",
    datum_hash: null,
    inline_datum: null,
    asset_list: [],
  };
  const casos: [string, Record<string, unknown>][] = [
    ["value no numérico", { value: "bad" }],
    ["value numérico como number", { value: 2000000 }],
    ["value negativo", { value: "-1" }],
    ["tx_hash corto", { tx_hash: "ab" }],
    ["tx_index negativo", { tx_index: -1 }],
    ["sin address", { address: "" }],
    ["cantidad de token inválida", { asset_list: [{ policy_id: POLICY, asset_name: "", quantity: "1.5" }] }],
    ["policy inválida", { asset_list: [{ policy_id: "zz", asset_name: "", quantity: "1" }] }],
  ];

  it.each(casos)("%s → ChainReadError, no un dato", async (_nombre, cambio) => {
    await expect(koiosUtxoFetcher(URL, fakeFetch([ok, { ...ok, ...cambio }]))(ADDR)).rejects.toThrow(
      /UTxO inválida/,
    );
  });

  it("acepta asset_list null y asset_name null", async () => {
    const utxos = await koiosUtxoFetcher(
      URL,
      fakeFetch([{ ...ok, asset_list: null }, { ...ok, tx_index: 1, asset_list: [{ policy_id: POLICY, asset_name: null, quantity: "3" }] }]),
    )(ADDR);
    expect(utxos.map((u) => u.output.amount.length)).toEqual([1, 2]);
    expect(utxos[1].output.amount[1]).toEqual({ unit: POLICY, quantity: "3" });
  });
});

describe("totalLovelace y formatAda", () => {
  const utxo = (lovelace: string) => ({
    input: { txHash: A, outputIndex: 0 },
    output: { address: ADDR, amount: [{ unit: "lovelace", quantity: lovelace }] },
  });

  it("suma lovelace sin perder precisión", () => {
    expect(totalLovelace([])).toBe(0n);
    expect(totalLovelace([utxo("1500000"), utxo("9007199254740993")])).toBe(9007199256240993n);
  });

  it("formatea en ADA sin redondear", () => {
    expect(formatAda(0n)).toBe("0 ADA");
    expect(formatAda("1000000")).toBe("1 ADA");
    expect(formatAda(1_500_000n)).toBe("1.5 ADA");
    expect(formatAda("1")).toBe("0.000001 ADA");
    expect(formatAda(-2_000_001n)).toBe("-2.000001 ADA");
  });
});
