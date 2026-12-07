//// Marketplace simple de NFT.
////
//// Cada publicación es una UTxO en la dirección del script: lleva el NFT, un
//// depósito en ADA (el mínimo que exige el ledger) y el datum
//// `{ vendedor, precio }`.
////
//// - `Comprar`: cualquiera, si la tx le paga al vendedor `precio` + el depósito
////   en una salida a su dirección exacta. El NFT queda para quien arma la tx.
//// - `Cancelar`: solo el vendedor (firma).
////
//// La transacción puede gastar **una sola** UTxO de este script. Así un mismo
//// pago no puede "satisfacer" dos publicaciones a la vez (double satisfaction);
//// a cambio, no se pueden comprar varios NFT en una tx.
////
//// Publicar no ejecuta el validador: la app debe revisar cada publicación
//// (datum, precio y que haya exactamente un token) antes de mostrarla.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/fuzz
use cardano/address.{Address, Credential, VerificationKey}
use cardano/assets.{Lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

pub type Publicacion {
  vendedor: Address,
  precio: Lovelace,
}

pub type Accion {
  Comprar
  Cancelar
}

validator marketplace {
  spend(
    datum: Option<Publicacion>,
    redeemer: Accion,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(publicacion) = datum
    expect Some(own_input) = transaction.find_input(self.inputs, own_ref)
    let deposito = assets.lovelace_of(own_input.output.value)
    and {
      una_sola_publicacion(self, own_input.output.address.payment_credential),
      when redeemer is {
        Comprar ->
          cobra(self, publicacion.vendedor, publicacion.precio + deposito)
        Cancelar -> firma(self, publicacion.vendedor)
      },
    }
  }

  else(_) {
    fail @"solo se admite el propósito spend"
  }
}

/// Exactamente una entrada de la tx pertenece a este script.
fn una_sola_publicacion(tx: Transaction, credential: Credential) -> Bool {
  list.count(
    tx.inputs,
    fn(input: Input) { input.output.address.payment_credential == credential },
  ) == 1
}

/// Una salida a la dirección exacta del vendedor (incluido el stake) lleva al
/// menos `monto` lovelace.
fn cobra(tx: Transaction, vendedor: Address, monto: Lovelace) -> Bool {
  list.any(
    tx.outputs,
    fn(output: Output) {
      and {
        output.address == vendedor,
        assets.lovelace_of(output.value) >= monto,
      }
    },
  )
}

fn firma(tx: Transaction, vendedor: Address) -> Bool {
  when vendedor.payment_credential is {
    VerificationKey(pkh) -> list.has(tx.extra_signatories, pkh)
    _ -> False
  }
}

// ---------------------------------------------------------------- Tests ----

const script_hash = #"0000000000000000000000000000000000000000000000000000a4e7"

const vendedor_pkh: VerificationKeyHash =
  #"0000000000000000000000000000000000000000000000000000000a"

const comprador_pkh: VerificationKeyHash =
  #"0000000000000000000000000000000000000000000000000000000b"

const stake_pkh: VerificationKeyHash =
  #"000000000000000000000000000000000000000000000000000000aa"

const politica = #"00000000000000000000000000000000000000000000000000000f7a"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000001"

const precio = 10_000_000

const deposito = 2_000_000

const ref_1 = OutputReference { transaction_id: tx_id, output_index: 0 }

const ref_2 = OutputReference { transaction_id: tx_id, output_index: 1 }

fn vendedor() -> Address {
  address.from_verification_key(vendedor_pkh)
    |> address.with_delegation_key(stake_pkh)
}

fn comprador() -> Address {
  address.from_verification_key(comprador_pkh)
}

fn publicacion() -> Publicacion {
  Publicacion { vendedor: vendedor(), precio }
}

fn entrada(ref: OutputReference, nombre: ByteArray) -> Input {
  let d: Data = publicacion()
  Input {
    output_reference: ref,
    output: Output {
      address: address.from_script(script_hash),
      value: assets.from_lovelace(deposito) |> assets.add(politica, nombre, 1),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

fn entrada_comprador() -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 9 },
    output: pago(comprador(), 100_000_000),
  }
}

fn pago(a: Address, lovelace: Lovelace) -> Output {
  Output {
    address: a,
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn nft_a(a: Address, nombre: ByteArray) -> Output {
  Output {
    address: a,
    value: assets.from_lovelace(deposito) |> assets.add(politica, nombre, 1),
    datum: NoDatum,
    reference_script: None,
  }
}

fn tx(
  inputs: List<Input>,
  outputs: List<Output>,
  firmantes: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs,
    outputs,
    extra_signatories: firmantes,
  }
}

/// Compra con las salidas de pago indicadas, sin la firma del vendedor.
fn comprar(pagos: List<Output>) -> Bool {
  marketplace.spend(
    Some(publicacion()),
    Comprar,
    ref_1,
    tx(
      [entrada(ref_1, "uno"), entrada_comprador()],
      [nft_a(comprador(), "uno"), ..pagos],
      [comprador_pkh],
    ),
  )
}

fn cancelar(firmantes: List<VerificationKeyHash>) -> Bool {
  marketplace.spend(
    Some(publicacion()),
    Cancelar,
    ref_1,
    tx([entrada(ref_1, "uno")], [nft_a(vendedor(), "uno")], firmantes),
  )
}

test comprar_pagando_precio_mas_deposito() {
  comprar([pago(vendedor(), precio + deposito)])
}

test comprar_pagando_de_mas() {
  comprar([pago(vendedor(), precio + deposito + 1)])
}

test comprar_un_lovelace_de_menos() {
  !comprar([pago(vendedor(), precio + deposito - 1)])
}

test comprar_sin_devolver_el_deposito() {
  !comprar([pago(vendedor(), precio)])
}

test comprar_sin_pagar() {
  !comprar([])
}

test comprar_pagando_a_otro() {
  !comprar([pago(comprador(), precio + deposito)])
}

test comprar_pagando_a_la_clave_con_otro_stake() {
  !comprar(
    [pago(address.from_verification_key(vendedor_pkh), precio + deposito)],
  )
}

test comprar_con_el_pago_partido_en_dos_salidas() {
  !comprar([pago(vendedor(), precio), pago(vendedor(), deposito)])
}

/// El vendedor firma su propia compra sin pagarse: `Comprar` no mira firmas.
test comprar_con_firma_del_vendedor_pero_sin_pago() {
  !marketplace.spend(
    Some(publicacion()),
    Comprar,
    ref_1,
    tx([entrada(ref_1, "uno")], [], [vendedor_pkh]),
  )
}

/// Un solo pago para llevarse dos NFT: se rechaza desde las dos entradas.
fn dos_con_un_pago(ref: OutputReference) -> Bool {
  marketplace.spend(
    Some(publicacion()),
    Comprar,
    ref,
    tx(
      [entrada(ref_1, "uno"), entrada(ref_2, "dos"), entrada_comprador()],
      [
        nft_a(comprador(), "uno"),
        nft_a(comprador(), "dos"),
        pago(vendedor(), precio + deposito),
      ],
      [comprador_pkh],
    ),
  )
}

test comprar_dos_con_un_solo_pago() {
  !dos_con_un_pago(ref_1) && !dos_con_un_pago(ref_2)
}

test cancelar_con_firma_del_vendedor() {
  cancelar([vendedor_pkh])
}

test cancelar_con_firma_de_otro() {
  !cancelar([comprador_pkh])
}

test cancelar_sin_firmas() {
  !cancelar([])
}

test cancelar_con_la_clave_de_stake() {
  !cancelar([stake_pkh])
}

test sin_datum_falla() fail {
  marketplace.spend(
    None,
    Cancelar,
    ref_1,
    tx([entrada(ref_1, "uno")], [], [vendedor_pkh]),
  )
}

/// Property test: se aprueba si y solo si el pago cubre precio + depósito.
test prop_umbral_de_pago(monto via fuzz.int_between(0, 30_000_000)) {
  comprar([pago(vendedor(), monto)]) == ( monto >= precio + deposito )
}
