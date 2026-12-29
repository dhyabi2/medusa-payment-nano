import {
  AbstractPaymentProvider,
  MathBN,
  MedusaError,
  PaymentActions,
  PaymentSessionStatus,
} from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusInput,
  GetPaymentStatusOutput,
  InitiatePaymentInput,
  InitiatePaymentOutput,
  ProviderWebhookPayload,
  RefundPaymentInput,
  RefundPaymentOutput,
  RetrievePaymentInput,
  RetrievePaymentOutput,
  UpdatePaymentInput,
  UpdatePaymentOutput,
  WebhookActionResult,
} from "@medusajs/framework/types"
import { canonicalAccount, formatXno, paymentLink, rawFromXno, withReference } from "./nano"
import { coingeckoRate, rawForAmount, type RateSource } from "./rates"
import { findPayment, NodeUnavailable } from "./watch"

export type NanoOptions = {
  /** The shop's Nano account (nano_...), where customers pay. Its key never leaves your wallet. */
  account: string
  /** RPC URL of a Nano node, used read-only: receivable, account_history and block_info. */
  nodeUrl: string
  /** Extra headers for the node, for one that wants a key. */
  nodeHeaders?: Record<string, string>
  /** Price of 1 XNO in a store currency. Defaults to CoinGecko. Not used for a region priced in XNO. */
  getRate?: RateSource
  /** How long a quoted amount stays payable, in minutes. Default 30. */
  expiresInMinutes?: number
  /** Shown by the customer's wallet as who is asking. */
  label?: string
  /** For tests: the fetch used for the node and for the default rate source. */
  fetch?: typeof fetch
}

/** What the provider keeps on a payment session; `uri` and `amount_xno` are for the storefront. */
export type NanoSessionData = {
  account: string
  amount_raw: string
  amount_xno: string
  uri: string
  currency_code: string
  rate?: string
  created_at: number
  expires_at: number
  block_hash?: string
  payer?: string
  paid_at?: number
  refunds?: { amount: string; recorded_at: number }[]
}

const XNO_CODES = new Set(["xno", "nano"])

class NanoPaymentProviderService extends AbstractPaymentProvider<NanoOptions> {
  static identifier = "nano"

  protected readonly options_: NanoOptions
  protected readonly account_: string
  protected readonly getRate_: RateSource

  static validateOptions(options: Record<string, unknown>): void {
    if (!canonicalAccount(options.account)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nano payment provider: `account` must be a valid nano_ account")
    }
    if (typeof options.nodeUrl !== "string" || !/^https?:\/\//.test(options.nodeUrl)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nano payment provider: `nodeUrl` must be an http(s) URL of a Nano node")
    }
    if (options.expiresInMinutes !== undefined && !(Number(options.expiresInMinutes) > 0)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nano payment provider: `expiresInMinutes` must be positive")
    }
  }

  constructor(container: Record<string, unknown>, options: NanoOptions) {
    super(container, options)
    NanoPaymentProviderService.validateOptions(options as unknown as Record<string, unknown>)
    this.options_ = options
    this.account_ = canonicalAccount(options.account) as string
    this.getRate_ = options.getRate ?? coingeckoRate(options.fetch ?? fetch)
  }

  /** Quotes the amount in XNO, with a unique reference in the last raw digits so the payment can be told apart. */
  protected async quote(amount: unknown, currencyCode: string): Promise<NanoSessionData> {
    const currency = currencyCode.toLowerCase()
    const amountText = MathBN.convert(amount as any).toFixed()
    let base: bigint
    let rate: string | undefined
    if (XNO_CODES.has(currency)) {
      const raw = rawFromXno(amountText)
      if (raw === null) throw new MedusaError(MedusaError.Types.INVALID_DATA, `Not an XNO amount: ${amountText}`)
      base = raw
    } else {
      let price: string | number
      try {
        price = await this.getRate_(currency)
      } catch (e) {
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `No XNO price for ${currency}: ${(e as Error).message}`)
      }
      rate = String(price)
      base = rawForAmount(amountText, price)
    }
    if (base <= 0n) throw new MedusaError(MedusaError.Types.INVALID_DATA, "A Nano payment needs an amount above zero")
    const raw = withReference(base)
    const now = Date.now()
    return {
      account: this.account_,
      amount_raw: raw.toString(),
      amount_xno: formatXno(raw),
      uri: paymentLink(this.account_, raw, { label: this.options_.label }),
      currency_code: currency,
      rate,
      created_at: now,
      expires_at: now + (this.options_.expiresInMinutes ?? 30) * 60_000,
    }
  }

  protected session(data: Record<string, unknown> | undefined): NanoSessionData {
    const d = (data ?? {}) as Partial<NanoSessionData>
    if (typeof d.amount_raw !== "string" || !/^\d+$/.test(d.amount_raw) || typeof d.created_at !== "number") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Not a Nano payment session")
    }
    return d as NanoSessionData
  }

  /** Looks the payment up on the ledger: a confirmed send of exactly the quoted raw to the shop, after the quote. */
  protected async check(data: NanoSessionData): Promise<{ status: PaymentSessionStatus; data: NanoSessionData }> {
    if (data.block_hash) return { status: PaymentSessionStatus.AUTHORIZED, data }
    let found
    try {
      found = await findPayment({
        nodeUrl: this.options_.nodeUrl,
        headers: this.options_.nodeHeaders,
        fetch: this.options_.fetch,
        account: data.account,
        raw: BigInt(data.amount_raw),
        since: data.created_at,
      })
    } catch (e) {
      if (e instanceof NodeUnavailable) {
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `Nano node could not be asked, try again: ${e.message}`)
      }
      throw e
    }
    if (found) {
      return {
        status: PaymentSessionStatus.AUTHORIZED,
        data: { ...data, block_hash: found.hash, payer: found.from, paid_at: found.at },
      }
    }
    if (Date.now() > data.expires_at) return { status: PaymentSessionStatus.ERROR, data }
    return { status: PaymentSessionStatus.PENDING, data }
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const data = await this.quote(input.amount, input.currency_code)
    return { id: `nano_${data.amount_raw}_${data.created_at}`, status: PaymentSessionStatus.PENDING, data }
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const old = this.session(input.data)
    if (old.block_hash) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This Nano payment is already paid; its amount cannot change")
    }
    const data = await this.quote(input.amount, input.currency_code)
    return { status: PaymentSessionStatus.PENDING, data }
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    return this.check(this.session(input.data))
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    return this.check(this.session(input.data))
  }

  /** A Nano send is final once confirmed, so capturing only checks that it was received. */
  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    const { status, data } = await this.check(this.session(input.data))
    if (status !== PaymentSessionStatus.AUTHORIZED) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "No confirmed Nano payment for this session yet")
    }
    return { data }
  }

  /**
   * The provider holds no key, so it cannot send XNO back. A refund is recorded
   * here and must be sent from the shop's wallet.
   */
  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const data = this.session(input.data)
    const refunds = [...(data.refunds ?? []), { amount: MathBN.convert(input.amount as any).toFixed(), recorded_at: Date.now() }]
    return { data: { ...data, refunds } }
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    return { data: input.data }
  }

  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    return { data: input.data }
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    return { data: input.data }
  }

  /** Nano has no webhooks; the storefront asks again (authorize) once the customer has paid. */
  async getWebhookActionAndData(_payload: ProviderWebhookPayload["payload"]): Promise<WebhookActionResult> {
    return { action: PaymentActions.NOT_SUPPORTED }
  }
}

export default NanoPaymentProviderService
