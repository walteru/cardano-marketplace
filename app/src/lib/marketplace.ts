// Off-chain del marketplace: leer publicaciones y armar (sin firmar) las txs de
// publicar, comprar y cancelar. Lógica pura: se prueba en Node.

import {
  MeshTxBuilder,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  serializeAddressObj,
  type Asset,
  type Data,
  type IFetcher,
  type UTxO,
} from "@meshsdk/core";
import { NETWORK, NETWORK_ID, script, scriptAddress } from "./contrato";

/** ADA que acompaña al NFT en el contrato (supera el mínimo del ledger). Vuelve al vendedor. */
export const DEPOSITO = 2_000_000n;
/** Regla de la app, no del contrato. */
export const PRECIO_MINIMO = 2_000_000n;
const COLATERAL_MINIMO = 5_000_000n;

// ------------------------------------------------------ Datum/redeemer ----

export type Publicacion = {
  utxo: UTxO;
  /** Dirección donde cobra el vendedor. */
  vendedor: string;
  vendedorPkh: string;
  precio: bigint;
  deposito: bigint;
  /** policyId + nombre en hex. */
  unit: string;
};

/** Redeemers: mismo orden de constructores que `Accion` en Aiken. */
export const COMPRAR: Data = mConStr0([]);
export const CANCELAR: Data = mConStr1([]);

/** `Publicacion { vendedor: Address, precio }` con la codificación de Plutus. */
export function datumPublicacion(vendedor: string, precio: bigint): Data {
  const { pubKeyHash, stakeCredentialHash } = deserializeAddress(vendedor);
  if (!pubKeyHash) throw new Error("El vendedor tiene que ser una wallet, no un contrato");
  const stake = stakeCredentialHash
    ? mConStr0([mConStr0([mConStr0([stakeCredentialHash])])])
    : mConStr1([]);
  return mConStr0([mConStr0([mConStr0([pubKeyHash]), stake]), precio]);
}

type Json = { constructor: number | bigint; fields: unknown[] };

/** Campos de un constructor, o error si no es el esperado. */
function campos(d: unknown, constructor: number, cantidad: number): unknown[] {
  const j = d as Json | null;
  if (!j || !Array.isArray(j.fields) || Number(j.constructor) !== constructor || j.fields.length !== cantidad)
    throw new Error("Datum inesperado");
  return j.fields;
}

function hash28(d: unknown): string {
  const b = (d as { bytes?: unknown } | null)?.bytes;
  if (typeof b !== "string" || !/^[0-9a-f]{56}$/.test(b)) throw new Error("Datum inesperado");
  return b;
}

function leerDatum(cbor: string): { vendedor: string; vendedorPkh: string; precio: bigint } {
  const [direccion, precioJson] = campos(deserializeDatum<Json>(cbor), 0, 2);
  const [pago, stake] = campos(direccion, 0, 2);
  const vendedorPkh = hash28(campos(pago, 0, 1)[0]);
  const stakeHash =
    Number((stake as Json).constructor) === 1
      ? (campos(stake, 1, 0), undefined)
      : hash28(campos(campos(campos(stake, 0, 1)[0], 0, 1)[0], 0, 1)[0]);
  const entero = (precioJson as { int?: number | bigint }).int;
  if (entero === undefined) throw new Error("Datum inesperado");
  return {
    vendedor: serializeAddressObj(pubKeyAddress(vendedorPkh, stakeHash), NETWORK_ID),
    vendedorPkh,
    precio: BigInt(entero),
  };
}

/**
 * Publicaciones válidas entre las UTxOs del contrato. Publicar no ejecuta el
 * validador, así que cualquiera puede dejar ahí una UTxO rota o engañosa: se
 * ignoran las que no tienen datum correcto, precio positivo y exactamente una
 * unidad de un solo token.
 */
export function leerPublicaciones(utxos: UTxO[]): Publicacion[] {
  return utxos.flatMap((utxo) => {
    if (utxo.output.address !== scriptAddress || !utxo.output.plutusData) return [];
    const tokens = utxo.output.amount.filter((a) => a.unit !== "lovelace");
    if (tokens.length !== 1 || tokens[0].quantity !== "1") return [];
    try {
      const d = leerDatum(utxo.output.plutusData);
      if (d.precio <= 0n) return [];
      return [{ utxo, ...d, deposito: lovelaceDe(utxo), unit: tokens[0].unit }];
    } catch {
      return [];
    }
  });
}

// ------------------------------------------------------------ Wallet ------

/** Subconjunto de CIP-30 que necesitamos: lo cumplen BrowserWallet y MeshWallet. */
export interface WalletLike {
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<UTxO[]>;
  getCollateral(): Promise<UTxO[]>;
}

export const pkhDe = (address: string): string => deserializeAddress(address).pubKeyHash;

const lovelaceDe = (u: UTxO): bigint =>
  BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
const lovelace = (n: bigint): Asset => ({ unit: "lovelace", quantity: n.toString() });
const mismaRef = (a: UTxO, b: UTxO): boolean =>
  a.input.txHash === b.input.txHash && a.input.outputIndex === b.input.outputIndex;

/** Tokens de los que la wallet tiene exactamente una unidad (candidatos a NFT). */
export function nftsDe(utxos: UTxO[]): string[] {
  const total = new Map<string, bigint>();
  for (const a of utxos.flatMap((u) => u.output.amount))
    if (a.unit !== "lovelace") total.set(a.unit, (total.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return [...total].filter(([, n]) => n === 1n).map(([unit]) => unit);
}

/**
 * Fondos y colateral. Nunca se gastan UTxOs que llevan un reference script, y
 * el colateral se reserva. Lace a veces informa `[]` como colateral: en ese
 * caso se elige la UTxO solo-ADA más chica de 5 ADA o más.
 */
async function fondosYColateral(wallet: WalletLike): Promise<{ fondos: UTxO[]; colateral?: UTxO }> {
  const gastables = (us: UTxO[]): UTxO[] => us.filter((u) => !u.output.scriptRef && !u.output.scriptHash);
  const utxos = gastables(await wallet.getUtxos());
  const informado = gastables(await wallet.getCollateral().catch((): UTxO[] => []));
  const colateral =
    informado[0] ??
    utxos
      .filter((u) => u.output.amount.every((a) => a.unit === "lovelace") && lovelaceDe(u) >= COLATERAL_MINIMO)
      .sort((a, b) => Number(lovelaceDe(a) - lovelaceDe(b)))[0];
  return { fondos: utxos.filter((u) => !colateral || !mismaRef(u, colateral)), colateral };
}

// --------------------------------------------------------------- Txs ------

export const nuevoBuilder = (fetcher: IFetcher): MeshTxBuilder =>
  new MeshTxBuilder({ fetcher, network: NETWORK });

/** El vendedor (la wallet) deja el NFT y el depósito en el contrato. */
export async function buildPublicarTx(
  fetcher: IFetcher,
  wallet: WalletLike,
  unit: string,
  precio: bigint,
): Promise<string> {
  if (precio < PRECIO_MINIMO) throw new Error("El precio mínimo es 2 tADA");
  const vendedor = await wallet.getChangeAddress();
  const { fondos } = await fondosYColateral(wallet);
  if (!nftsDe(fondos).includes(unit)) throw new Error("La wallet no tiene ese NFT");
  return nuevoBuilder(fetcher)
    .txOut(scriptAddress, [lovelace(DEPOSITO), { unit, quantity: "1" }])
    .txOutInlineDatumValue(datumPublicacion(vendedor, precio), "Mesh")
    .changeAddress(vendedor)
    .selectUtxosFrom(fondos)
    .complete();
}

/** Comienza una tx que gasta la publicación con `redeemer`. */
export function gastar(fetcher: IFetcher, p: Publicacion, redeemer: Data): MeshTxBuilder {
  const { input, output } = p.utxo;
  return nuevoBuilder(fetcher)
    .spendingPlutusScriptV3()
    .txIn(input.txHash, input.outputIndex, output.amount, output.address)
    .txInInlineDatumPresent()
    .txInRedeemerValue(redeemer, "Mesh")
    .txInScript(script.code);
}

async function completar(b: MeshTxBuilder, wallet: WalletLike, cambio: string): Promise<string> {
  const { fondos, colateral: c } = await fondosYColateral(wallet);
  if (!c) throw new Error("No hay colateral: hace falta una UTxO de al menos 5 tADA sin tokens");
  if (!fondos.length) throw new Error("No hay fondos además del colateral");
  return b
    .txInCollateral(c.input.txHash, c.input.outputIndex, c.output.amount, c.output.address)
    .changeAddress(cambio)
    .selectUtxosFrom(fondos)
    .complete();
}

/** El comprador paga precio + depósito al vendedor y se lleva el NFT. */
export async function buildComprarTx(fetcher: IFetcher, wallet: WalletLike, p: Publicacion): Promise<string> {
  const comprador = await wallet.getChangeAddress();
  if (pkhDe(comprador) === p.vendedorPkh) throw new Error("Es tu propia publicación: cancelala");
  const b = gastar(fetcher, p, COMPRAR)
    .txOut(comprador, [{ unit: p.unit, quantity: "1" }])
    .txOut(p.vendedor, [lovelace(p.precio + p.deposito)]);
  return completar(b, wallet, comprador);
}

/** El vendedor recupera el NFT y el depósito. */
export async function buildCancelarTx(fetcher: IFetcher, wallet: WalletLike, p: Publicacion): Promise<string> {
  const direccion = await wallet.getChangeAddress();
  if (pkhDe(direccion) !== p.vendedorPkh) throw new Error("Solo el vendedor puede cancelar");
  const b = gastar(fetcher, p, CANCELAR)
    .txOut(p.vendedor, [lovelace(p.deposito), { unit: p.unit, quantity: "1" }])
    .requiredSignerHash(p.vendedorPkh);
  return completar(b, wallet, direccion);
}

// ------------------------------------------------------------- Texto ------

/** "10", "10,5" o "10.5" → lovelace; `null` si no es un monto válido. */
export function leerAda(texto: string): bigint | null {
  const m = /^(\d{1,11})(?:[.,](\d{1,6}))?$/.exec(texto.trim());
  return m ? BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0")) : null;
}

/** Política y nombre legible (en hex si no es texto imprimible). */
export function partesDe(unit: string): { politica: string; nombre: string } {
  const hex = unit.slice(56);
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
  let nombre = hex;
  try {
    const t = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/^[\p{L}\p{N}\p{P}\p{S} ]+$/u.test(t)) nombre = t;
  } catch {
    // no es UTF-8: queda en hex
  }
  return { politica: unit.slice(0, 56), nombre: nombre || "(sin nombre)" };
}
