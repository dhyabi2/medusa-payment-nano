import { describe, expect, it, vi, afterEach } from "vitest"
import { MedusaError, PaymentActions } from "@medusajs/framework/utils"
import providerModule, { NanoPaymentProviderService, rawForAmount, coingeckoRate, RAW_PER_XNO } from "../src"
import { FakeNode, hash } from "./fake-node"

const SHOP = "nano_1natrium1o3z5519ifou7xii8crpxpk8y65qmkih8e8bpsjri651oza8imdd"
const NODE = "https://node.example/rpc"

function provider(node: FakeNode, extra: Record<string, unknown> = {}) {
  return new NanoPaymentProviderService({}, {
    account: SHOP,
    nodeUrl: NODE,
    fetch: node.fetch,
    getRate: async () => "0.8",
    ...extra,
  } as any)
}

function pay(node: FakeNode, raw: string, opts: Partial<{ at: number; received: boolean; confirmed: boolean; n: number }> = {}) {
  node.sends.push({
    hash: hash(opts.n ?? 1),
    to: SHOP,
    from: "nano_3payer",
    raw: BigInt(raw),
    at: opts.at ?? Math.ceil(Date.now() / 1000) + 1,
    received: opts.received,
    confirmed: opts.confirmed,
  })
}

afterEach(() => vi.useRealTimers())

describe("options", () => {
  it("refuses a mistyped account and a missing node", () => {
    expect(() => NanoPaymentProviderService.validateOptions({ account: SHOP.slice(0, -1) + "1", nodeUrl: NODE })).toThrow(MedusaError)
    expect(() => NanoPaymentProviderService.validateOptions({ account: SHOP })).toThrow(/nodeUrl/)
    expect(() => NanoPaymentProviderService.validateOptions({ account: SHOP, nodeUrl: NODE })).not.toThrow()
  })

  it("is exported as a Medusa payment module provider", () => {
    const services = (providerModule as any).services
    expect(services).toContain(NanoPaymentProviderService)
    expect(NanoPaymentProviderService.identifier).toBe("nano")
  })
})

describe("initiatePayment", () => {
  it("quotes a USD amount in XNO with a unique reference", async () => {
    const p = provider(new FakeNode())
    const a = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    const b = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    const raw = BigInt(a.data!.amount_raw as string)
    const base = 125n * RAW_PER_XNO / 10n // 10 USD at 0.8 USD per XNO
    expect(raw > base && raw < base + 10n ** 24n).toBe(true)
    expect(a.data!.amount_raw).not.toBe(b.data!.amount_raw)
    expect(a.status).toBe("pending")
    expect(a.data!.uri).toBe(`nano:${SHOP}?amount=${raw}`)
    expect(a.data!.amount_xno).toMatch(/^12\.5000000/)
    expect(a.data!.rate).toBe("0.8")
  })

  it("takes an XNO-priced region's amount as XNO", async () => {
    const p = provider(new FakeNode(), { getRate: async () => { throw new Error("must not be asked") } })
    const s = await p.initiatePayment({ amount: "2.5", currency_code: "XNO" })
    const raw = BigInt(s.data!.amount_raw as string)
    expect(raw > 25n * RAW_PER_XNO / 10n && raw < 25n * RAW_PER_XNO / 10n + 10n ** 24n).toBe(true)
  })

  it("puts the shop's label in the link", async () => {
    const s = await provider(new FakeNode(), { label: "My Shop" }).initiatePayment({ amount: 1, currency_code: "usd" })
    expect(s.data!.uri).toMatch(/&label=My%20Shop$/)
  })

  it("fails clearly when there is no price", async () => {
    const p = provider(new FakeNode(), { getRate: async () => { throw new Error("rate limited") } })
    await expect(p.initiatePayment({ amount: 1, currency_code: "usd" })).rejects.toThrow(/No XNO price for usd: rate limited/)
  })
})

describe("authorizePayment", () => {
  it("stays pending until the exact amount arrives, then authorizes", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    expect((await p.authorizePayment({ data: s.data })).status).toBe("pending")

    pay(node, s.data!.amount_raw as string)
    const r = await p.authorizePayment({ data: s.data })
    expect(r.status).toBe("authorized")
    expect(r.data!.block_hash).toBe(hash(1))
    expect(r.data!.payer).toBe("nano_3payer")
  })

  it("finds a payment the wallet already received", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 3, currency_code: "usd" })
    pay(node, s.data!.amount_raw as string, { received: true })
    expect((await p.authorizePayment({ data: s.data })).status).toBe("authorized")
  })

  it("ignores a wrong amount, an older send and an unconfirmed one", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    const raw = BigInt(s.data!.amount_raw as string)
    pay(node, (raw - 1n).toString(), { n: 1 })
    pay(node, raw.toString(), { n: 2, at: Math.floor(Date.now() / 1000) - 3600 })
    pay(node, raw.toString(), { n: 3, confirmed: false })
    expect((await p.authorizePayment({ data: s.data })).status).toBe("pending")
  })

  it("errors once the quote has expired unpaid", async () => {
    const node = new FakeNode()
    const p = provider(node, { expiresInMinutes: 5 })
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000 })
    expect((await p.authorizePayment({ data: s.data })).status).toBe("error")
  })

  it("reports a node that cannot be asked instead of calling it unpaid", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    node.down = true
    await expect(p.authorizePayment({ data: s.data })).rejects.toThrow(/Nano node could not be asked/)
  })

  it("does not ask the node again once authorized", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    pay(node, s.data!.amount_raw as string)
    const r = await p.authorizePayment({ data: s.data })
    node.calls = []
    expect((await p.getPaymentStatus({ data: r.data })).status).toBe("authorized")
    expect(node.calls).toEqual([])
  })
})

describe("capture, update, refund, webhooks", () => {
  it("captures only a payment that arrived", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    await expect(p.capturePayment({ data: s.data })).rejects.toThrow(/No confirmed Nano payment/)
    pay(node, s.data!.amount_raw as string)
    const c = await p.capturePayment({ data: s.data })
    expect(c.data!.block_hash).toBe(hash(1))
  })

  it("requotes a changed cart and refuses to change a paid one", async () => {
    const node = new FakeNode()
    const p = provider(node)
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    const u = await p.updatePayment({ amount: 20, currency_code: "usd", data: s.data })
    expect(BigInt(u.data!.amount_raw as string) > 25n * RAW_PER_XNO).toBe(true)
    pay(node, u.data!.amount_raw as string)
    const paid = await p.authorizePayment({ data: u.data })
    await expect(p.updatePayment({ amount: 30, currency_code: "usd", data: paid.data })).rejects.toThrow(/already paid/)
  })

  it("records a refund for the shop to send", async () => {
    const p = provider(new FakeNode())
    const s = await p.initiatePayment({ amount: 10, currency_code: "usd" })
    const r = await p.refundPayment({ amount: 4, data: s.data })
    expect((r.data!.refunds as any[])[0].amount).toBe("4")
  })

  it("has no webhooks", async () => {
    const p = provider(new FakeNode())
    expect((await p.getWebhookActionAndData({ data: {}, rawData: "", headers: {} })).action).toBe(PaymentActions.NOT_SUPPORTED)
  })

  it("refuses data that is not a Nano session", async () => {
    await expect(provider(new FakeNode()).authorizePayment({ data: { id: "x" } })).rejects.toThrow(/Not a Nano payment session/)
  })
})

describe("rates", () => {
  it("converts exactly and rounds up", () => {
    expect(rawForAmount("10", "0.8")).toBe(125n * RAW_PER_XNO / 10n)
    expect(rawForAmount("1", "3")).toBe(RAW_PER_XNO / 3n + 1n)
    expect(rawForAmount(0.01, 1e-7)).toBe(100000n * RAW_PER_XNO)
    expect(() => rawForAmount("1", "0")).toThrow(/zero/)
    expect(() => rawForAmount("-1", "1")).toThrow(/positive decimal/)
  })

  it("reads CoinGecko's simple price", async () => {
    const urls: string[] = []
    const f = (async (url: string) => { urls.push(url); return Response.json({ nano: { eur: 0.71 } }) }) as unknown as typeof fetch
    expect(await coingeckoRate(f)("EUR")).toBe(0.71)
    expect(urls[0]).toBe("https://api.coingecko.com/api/v3/simple/price?ids=nano&vs_currencies=eur")
    const empty = (async () => Response.json({})) as unknown as typeof fetch
    await expect(coingeckoRate(empty)("zzz")).rejects.toThrow(/no XNO price/)
  })
})
