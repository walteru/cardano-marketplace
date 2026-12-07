// Lecturas de cadena vía Koios (Preprod) que SÍ propagan errores.
//
// KoiosProvider.fetchAddressUTxOs de Mesh 1.9 atrapa cualquier error y
// devuelve []: en una UI, un fallo de red se ve como "No hay fondos"
// (fricción #13 de cardano-vesting). Por eso la lectura de UTxOs es propia.

import type { Asset, UTxO } from "@meshsdk/core";

type KoiosUtxo = {
  tx_hash: string;
  tx_index: number;
  address: string;
  value: string;
  datum_hash: string | null;
  inline_datum: { bytes: string } | null;
  asset_list: { policy_id: string; asset_name: string | null; quantity: string }[] | null;
};

export class ChainReadError extends Error {
  name = "ChainReadError";
}

export type FetchAddressUtxos = (address: string) => Promise<UTxO[]>;

/** `baseUrl` sin barra final, por ejemplo `${location.origin}/koios`. */
export function koiosUtxoFetcher(
  baseUrl: string,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): FetchAddressUtxos {
  return async (address: string): Promise<UTxO[]> => {
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}/address_utxos`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ _addresses: [address], _extended: true }),
      });
    } catch (e) {
      throw new ChainReadError(`Sin conexión con Koios (${(e as Error).message})`);
    }
    if (!res.ok) {
      const hint = res.status === 429 ? " (límite de pedidos, probá en un rato)" : "";
      throw new ChainReadError(`Koios respondió ${res.status}${hint}`);
    }
    const data: unknown = await res.json().catch(() => null);
    if (!Array.isArray(data)) throw new ChainReadError("Respuesta inesperada de Koios");
    if (!data.every(esUtxoValida)) throw new ChainReadError("Respuesta inesperada de Koios (UTxO inválida)");
    return data.map(toUtxo);
  };
}

const ENTERO = /^\d+$/;
const HEX = /^([0-9a-f]{2})*$/;

/** Valida los campos que usa la app: una respuesta 200 con datos rotos es un error de lectura, no un dato. */
function esUtxoValida(u: unknown): u is KoiosUtxo {
  if (!u || typeof u !== "object") return false;
  const x = u as Record<string, unknown>;
  return (
    typeof x.tx_hash === "string" && /^[0-9a-f]{64}$/.test(x.tx_hash) &&
    Number.isInteger(x.tx_index) && (x.tx_index as number) >= 0 &&
    typeof x.address === "string" && x.address.length > 0 &&
    typeof x.value === "string" && ENTERO.test(x.value) &&
    (x.asset_list == null ||
      (Array.isArray(x.asset_list) &&
        x.asset_list.every(
          (a: unknown) =>
            !!a && typeof a === "object" &&
            typeof (a as Record<string, unknown>).policy_id === "string" &&
            /^[0-9a-f]{56}$/.test((a as { policy_id: string }).policy_id) &&
            ((a as Record<string, unknown>).asset_name == null ||
              (typeof (a as Record<string, unknown>).asset_name === "string" &&
                HEX.test((a as { asset_name: string }).asset_name))) &&
            typeof (a as Record<string, unknown>).quantity === "string" &&
            ENTERO.test((a as { quantity: string }).quantity),
        )))
  );
}

function toUtxo(u: KoiosUtxo): UTxO {
  const amount: Asset[] = [
    { unit: "lovelace", quantity: u.value },
    ...(u.asset_list ?? []).map((a) => ({
      unit: a.policy_id + (a.asset_name ?? ""),
      quantity: a.quantity,
    })),
  ];
  return {
    input: { txHash: u.tx_hash, outputIndex: u.tx_index },
    output: {
      address: u.address,
      amount,
      dataHash: u.datum_hash ?? undefined,
      plutusData: u.inline_datum?.bytes,
    },
  };
}

/** Suma de lovelace de un conjunto de UTxOs. */
export function totalLovelace(utxos: UTxO[]): bigint {
  return utxos.reduce(
    (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0n,
  );
}

/** Lovelace → texto en ADA con hasta 6 decimales, sin redondeo (1 ADA = 1.000.000 lovelace). */
export function formatAda(lovelace: bigint | string): string {
  const l = BigInt(lovelace);
  const sign = l < 0n ? "-" : "";
  const abs = l < 0n ? -l : l;
  const ada = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${ada.toString()}${frac ? `.${frac}` : ""} ADA`;
}
