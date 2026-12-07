// Controles contra Koios alrededor de una tx: entradas antes de firmar y
// confirmación después de enviar.

import { deserializeTx } from "@meshsdk/core-cst";
import { scriptAddress } from "./contrato";
import { ChainReadError } from "./koios";

async function post(url: string, body: unknown, fetchImpl: typeof fetch): Promise<unknown[]> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new ChainReadError(`Sin conexión con Koios (${(e as Error).message})`);
  }
  if (!res.ok) throw new ChainReadError(`Koios respondió ${res.status}`);
  const data: unknown = await res.json().catch(() => null);
  if (!Array.isArray(data)) throw new ChainReadError("Respuesta inesperada de Koios");
  return data;
}

type Fetch = typeof fetch;
const porDefecto: Fetch = (...a) => fetch(...a);

/**
 * Verifica que las entradas y el colateral sigan disponibles. Lace puede ir
 * atrasada respecto de la cadena y entregar UTxOs ya gastadas: al firmar falla
 * con un error confuso (fricción #8 de cardano-escrow).
 */
export async function revisarEntradas(baseUrl: string, txHex: string, fetchImpl: Fetch = porDefecto): Promise<void> {
  const body = deserializeTx(txHex).body().toCore();
  const refs = [...new Set([...body.inputs, ...(body.collaterals ?? [])].map((i) => `${i.txId}#${i.index}`))];
  const info = (await post(`${baseUrl}/utxo_info`, { _utxo_refs: refs, _extended: false }, fetchImpl)) as {
    tx_hash: string;
    tx_index: number;
    address: string;
    is_spent: boolean;
  }[];
  for (const ref of refs) {
    const u = info.find((x) => `${x.tx_hash}#${x.tx_index}` === ref);
    if (u && !u.is_spent) continue;
    throw new Error(
      u?.address === scriptAddress
        ? "Esa publicación ya se vendió o se canceló: actualizá la lista"
        : "La wallet todavía no sincronizó la última transacción: esperá un minuto y reintentá",
    );
  }
}

/** Hashes con al menos una confirmación. */
export async function confirmadas(baseUrl: string, hashes: string[], fetchImpl: Fetch = porDefecto): Promise<string[]> {
  if (!hashes.length) return [];
  const data = (await post(`${baseUrl}/tx_status`, { _tx_hashes: hashes }, fetchImpl)) as {
    tx_hash: string;
    num_confirmations: number | null;
  }[];
  return data.filter((t) => (t.num_confirmations ?? 0) > 0).map((t) => t.tx_hash);
}
