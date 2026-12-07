import { BrowserWallet, KoiosProvider, type UTxO, type Wallet } from "@meshsdk/core";
import { useCallback, useEffect, useState } from "react";
import { NETWORK, scriptAddress } from "./lib/contrato";
import { formatAda, koiosUtxoFetcher } from "./lib/koios";
import {
  DEPOSITO,
  PRECIO_MINIMO,
  buildCancelarTx,
  buildComprarTx,
  buildPublicarTx,
  leerAda,
  leerPublicaciones,
  nftsDe,
  partesDe,
  pkhDe,
  type Publicacion,
} from "./lib/marketplace";
import { confirmadas, revisarEntradas } from "./lib/tx";
import "./App.css";

// Koios público (sin API key) a través del proxy /koios: ver vite.config.ts.
const KOIOS_URL: string = import.meta.env.VITE_KOIOS_URL ?? `${window.location.origin}/koios`;
const fetchUtxos = koiosUtxoFetcher(KOIOS_URL);
const fetcher = new KoiosProvider(KOIOS_URL);
const SONDEO_MS = 15_000;
const CLAVE = "cardano-marketplace-txs";
const CLAVE_WALLET = "cardano-marketplace-wallet";

const explorer = (path: string): string => `https://${NETWORK}.cardanoscan.io/${path}`;
const short = (s: string, n = 8): string => (s.length > 2 * n ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
/** formatAda escribe "ADA"; en la red de prueba se muestra tADA. */
const tada = (l: bigint): string => formatAda(l).replace("ADA", "tADA");

/** Mensaje legible de un error de Mesh o de la wallet (CIP-30 rechaza con objetos). */
function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "info" in e) return String((e as { info: unknown }).info);
  return JSON.stringify(e);
}

type Enviada = { hash: string; texto: string; confirmada: boolean };

function cargarEnviadas(): Enviada[] {
  try {
    const d: unknown = JSON.parse(localStorage.getItem(CLAVE) ?? "[]");
    return Array.isArray(d) ? (d as Enviada[]) : [];
  } catch {
    return [];
  }
}

/** ¿La wallet ya autorizó este sitio? No abre ninguna ventana. */
async function autorizada(id: string): Promise<boolean> {
  const w = (window as { cardano?: Record<string, { isEnabled?: () => Promise<boolean> }> }).cardano?.[id];
  return (await w?.isEnabled?.().catch(() => false)) ?? false;
}

type Lista = { estado: "cargando" } | { estado: "ok"; items: Publicacion[] } | { estado: "error"; mensaje: string };
type Cuenta = { wallet: BrowserWallet; id: string; address: string; nfts: string[] };

function Nft({ unit }: { unit: string }) {
  const { politica, nombre } = partesDe(unit);
  return (
    <>
      <b>{nombre}</b>
      <span className="mono small break">
        política{" "}
        <a href={explorer(`tokenPolicy/${politica}`)} target="_blank" rel="noreferrer">
          {politica}
        </a>
      </span>
    </>
  );
}

export default function App() {
  const [instaladas, setInstaladas] = useState<Wallet[]>(() => BrowserWallet.getInstalledWallets());
  const [cuenta, setCuenta] = useState<Cuenta | null>(null);
  const [lista, setLista] = useState<Lista>({ estado: "cargando" });
  const [elegido, setElegido] = useState("");
  const [precio, setPrecio] = useState("10");
  const [ocupado, setOcupado] = useState("");
  const [error, setError] = useState("");
  const [enviadas, setEnviadas] = useState<Enviada[]>(cargarEnviadas);

  useEffect(() => localStorage.setItem(CLAVE, JSON.stringify(enviadas)), [enviadas]);

  const leerLista = useCallback(async (): Promise<void> => {
    try {
      const utxos: UTxO[] = await fetchUtxos(scriptAddress);
      setLista({ estado: "ok", items: leerPublicaciones(utxos) });
    } catch (e) {
      setLista({ estado: "error", mensaje: errorText(e) });
    }
  }, []);

  // La lista se relee sola: otra persona puede publicar, comprar o cancelar.
  useEffect(() => {
    const primera = setTimeout(leerLista, 0);
    const t = setInterval(leerLista, SONDEO_MS);
    return () => {
      clearTimeout(primera);
      clearInterval(t);
    };
  }, [leerLista]);

  const conectar = useCallback(async (id: string): Promise<void> => {
    setError("");
    try {
      const wallet = await BrowserWallet.enable(id);
      if ((await wallet.getNetworkId()) !== 0) throw new Error("la wallet está en mainnet, cambiala a Preprod");
      const address = await wallet.getChangeAddress();
      setCuenta({ wallet, id, address, nfts: nftsDe(await wallet.getUtxos()) });
      localStorage.setItem(CLAVE_WALLET, id);
    } catch (e) {
      setCuenta(null);
      setError(`No se pudo conectar: ${errorText(e)}`);
    }
  }, []);

  // Al recargar, se reconecta sola si la wallet ya autorizó el sitio. La
  // extensión puede inyectarse después de cargar la página: se espera un poco.
  useEffect(() => {
    const t = setTimeout(async () => {
      setInstaladas(BrowserWallet.getInstalledWallets());
      const id = localStorage.getItem(CLAVE_WALLET);
      if (id && (await autorizada(id))) await conectar(id);
    }, 500);
    return () => clearTimeout(t);
  }, [conectar]);

  const pendientes = enviadas
    .filter((t) => !t.confirmada)
    .map((t) => t.hash)
    .join(",");
  const walletId = cuenta?.id;
  useEffect(() => {
    if (!pendientes) return;
    const t = setInterval(async () => {
      try {
        const ok = await confirmadas(KOIOS_URL, pendientes.split(","));
        if (!ok.length) return;
        setEnviadas((prev) => prev.map((x) => (ok.includes(x.hash) ? { ...x, confirmada: true } : x)));
        await leerLista();
        if (walletId) await conectar(walletId); // relee los NFT de la wallet
      } catch {
        // Koios no respondió: se reintenta en el próximo ciclo.
      }
    }, SONDEO_MS);
    return () => clearInterval(t);
  }, [pendientes, walletId, leerLista, conectar]);

  async function operar(texto: string, armar: (c: Cuenta) => Promise<string>): Promise<void> {
    if (!cuenta || ocupado) return;
    setError("");
    setOcupado(`${texto}: armando la transacción…`);
    try {
      if ((await cuenta.wallet.getChangeAddress()) !== cuenta.address) {
        await conectar(cuenta.id);
        throw new Error("cambiaste de cuenta en la wallet; revisá la dirección y reintentá");
      }
      const tx = await armar(cuenta);
      await revisarEntradas(KOIOS_URL, tx);
      setOcupado(`${texto}: revisá y firmá en la wallet`);
      const hash = await cuenta.wallet.submitTx(await cuenta.wallet.signTx(tx, true));
      setEnviadas((prev) => [{ hash, texto, confirmada: false }, ...prev].slice(0, 20));
    } catch (e) {
      setError(`${texto}: ${errorText(e)}`);
    } finally {
      setOcupado("");
    }
  }

  const monto = leerAda(precio);
  const precioOk = monto !== null && monto >= PRECIO_MINIMO;
  const nft = cuenta?.nfts.includes(elegido) ? elegido : (cuenta?.nfts[0] ?? "");
  // Con una tx sin confirmar, la wallet puede entregar UTxOs ya gastadas.
  const bloqueado = !cuenta || !!ocupado || !!pendientes;
  const pkh = cuenta ? pkhDe(cuenta.address) : "";
  // Un NFT que esta cuenta tiene en venta no puede seguir en la wallet.
  const atrasada =
    lista.estado === "ok" && lista.items.some((p) => p.vendedorPkh === pkh && cuenta?.nfts.includes(p.unit));

  return (
    <main>
      <header>
        <h1>cardano-marketplace</h1>
        <p className="sub">
          Compra y venta de NFT sin intermediario · {NETWORK}. El contrato guarda el NFT y lo entrega solo si
          el vendedor cobra.
        </p>
      </header>

      <section className="card" aria-labelledby="wallet-h">
        <h2 id="wallet-h">Wallet</h2>
        {cuenta ? (
          <>
            <p className="mono small break">{cuenta.address}</p>
            <button onClick={() => conectar(cuenta.id)} disabled={!!ocupado}>
              Releer cuenta
            </button>
          </>
        ) : instaladas.length ? (
          <div className="row">
            {instaladas.map((w) => (
              <button key={w.id} onClick={() => conectar(w.id)}>
                <img src={w.icon} alt="" width={18} height={18} /> {w.name}
              </button>
            ))}
          </div>
        ) : (
          <p>
            No hay wallets CIP-30. Instalá <a href="https://www.lace.io/">Lace</a>, pasala a <b>Preprod</b> y
            recargá la página.
          </p>
        )}
        {error && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}
        {(ocupado || pendientes) && (
          <p className="small" role="status">
            {ocupado || "Esperando la confirmación de la última transacción…"}
          </p>
        )}
      </section>

      {atrasada && !pendientes && (
        <div className="alert" role="status">
          La wallet parece atrasada: informa un NFT que ya está en venta. Esperá a que sincronice y apretá
          «Releer cuenta».
        </div>
      )}

      {cuenta && (
        <section className="card" aria-labelledby="publicar-h">
          <h2 id="publicar-h">Publicar</h2>
          {cuenta.nfts.length === 0 ? (
            <p className="small">Esta cuenta no tiene NFT para vender.</p>
          ) : (
            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault();
                if (precioOk) void operar("Publicar", (c) => buildPublicarTx(fetcher, c.wallet, nft, monto));
              }}
            >
              <label>
                NFT
                <select value={nft} onChange={(e) => setElegido(e.target.value)}>
                  {cuenta.nfts.map((u) => (
                    <option key={u} value={u}>
                      {partesDe(u).nombre} ({short(partesDe(u).politica, 6)})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Precio en tADA (mínimo 2)
                <input inputMode="decimal" value={precio} onChange={(e) => setPrecio(e.target.value)} />
              </label>
              <p className="small">
                Además dejás {tada(DEPOSITO)} de depósito: los recuperás al vender o al cancelar.
              </p>
              <button type="submit" disabled={bloqueado || !precioOk}>
                Publicar
              </button>
            </form>
          )}
        </section>
      )}

      <section className="card" aria-labelledby="lista-h">
        <div className="head">
          <h2 id="lista-h">En venta</h2>
          <button onClick={leerLista}>Actualizar</button>
        </div>
        {lista.estado === "cargando" && (
          <p className="small" role="status">
            Leyendo publicaciones vía Koios…
          </p>
        )}
        {lista.estado === "error" && (
          <div className="alert" role="alert">
            No se pudieron leer las publicaciones: {lista.mensaje}
          </div>
        )}
        {lista.estado === "ok" && lista.items.length === 0 && <p className="small">No hay NFT en venta.</p>}
        {lista.estado === "ok" && (
          <ul className="list">
            {lista.items.map((p) => {
              const propia = p.vendedorPkh === pkh;
              const nombre = partesDe(p.unit).nombre;
              return (
                <li key={`${p.utxo.input.txHash}#${p.utxo.input.outputIndex}`}>
                  <div className="nft">
                    <Nft unit={p.unit} />
                    <span className="small">
                      <b>{tada(p.precio)}</b> · vende {propia ? "esta cuenta" : short(p.vendedor, 12)}
                    </span>
                  </div>
                  {!cuenta ? (
                    <span className="small">Conectá la wallet para operar</span>
                  ) : propia ? (
                    <button
                      disabled={bloqueado}
                      onClick={() => operar(`Cancelar ${nombre}`, (c) => buildCancelarTx(fetcher, c.wallet, p))}
                    >
                      Cancelar
                    </button>
                  ) : (
                    <button
                      disabled={bloqueado}
                      onClick={() => operar(`Comprar ${nombre}`, (c) => buildComprarTx(fetcher, c.wallet, p))}
                    >
                      Comprar
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {enviadas.length > 0 && (
        <section className="card" aria-labelledby="txs-h">
          <h2 id="txs-h">Transacciones desde este navegador</h2>
          <ul className="list">
            {enviadas.map((t) => (
              <li key={t.hash}>
                <span className="small">
                  {t.texto} · {t.confirmada ? "confirmada" : "enviada, esperando confirmación"}
                </span>
                <a className="mono small" href={explorer(`transaction/${t.hash}`)} target="_blank" rel="noreferrer">
                  {short(t.hash)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
