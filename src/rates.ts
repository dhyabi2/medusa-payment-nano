import { RAW_PER_XNO } from "./nano"

/** The price of 1 XNO in a store currency, as a decimal string or number (0.82 means 1 XNO = 0.82 USD). */
export type RateSource = (currencyCode: string) => Promise<string | number>

const DECIMAL_RE = /^\d+(\.\d+)?$/

function parseDecimal(value: unknown, what: string): { int: bigint; scale: bigint } {
  const text = typeof value === "number" ? numberText(value) : String(value ?? "").trim()
  if (!DECIMAL_RE.test(text)) {
    throw new Error(`${what} is not a positive decimal: ${JSON.stringify(value)}`)
  }
  const [whole, frac = ""] = text.split(".")
  return { int: BigInt(whole + frac), scale: 10n ** BigInt(frac.length) }
}

/** A number in plain decimal digits: 1e-7 becomes "0.0000001", with no binary rounding noise. */
function numberText(value: number): string {
  const text = String(value)
  const m = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text)
  if (!m) return text
  const digits = m[1] + (m[2] ?? "")
  const point = m[1].length + Number(m[3])
  if (point <= 0) return "0." + "0".repeat(-point) + digits
  if (point >= digits.length) return digits + "0".repeat(point - digits.length)
  return digits.slice(0, point) + "." + digits.slice(point)
}

/**
 * The amount in raw that pays `amount` of a store currency at `price`
 * (the price of 1 XNO in that currency), rounded up so the shop is never short
 * by a fraction of a raw. Exact integer arithmetic: no floating point.
 */
export function rawForAmount(amount: unknown, price: unknown): bigint {
  const a = parseDecimal(amount, "amount")
  const p = parseDecimal(price, "XNO price")
  if (p.int === 0n) throw new Error("XNO price is zero")
  const numerator = a.int * p.scale * RAW_PER_XNO
  const denominator = p.int * a.scale
  return (numerator + denominator - 1n) / denominator
}

/** Reads the XNO price from CoinGecko's public simple-price endpoint. */
export function coingeckoRate(fetchImpl: typeof fetch = fetch): RateSource {
  return async (currencyCode) => {
    const vs = currencyCode.toLowerCase()
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=nano&vs_currencies=${encodeURIComponent(vs)}`
    const res = await fetchImpl(url, { headers: { accept: "application/json" } })
    if (!res.ok) throw new Error(`CoinGecko answered ${res.status}`)
    const data: any = await res.json()
    const price = data?.nano?.[vs]
    if (typeof price !== "number" || !(price > 0)) {
      throw new Error(`CoinGecko has no XNO price in ${currencyCode}`)
    }
    return price
  }
}
