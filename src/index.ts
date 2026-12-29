import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import NanoPaymentProviderService from "./service"

export { NanoPaymentProviderService }
export type { NanoOptions, NanoSessionData } from "./service"
export { coingeckoRate, rawForAmount, type RateSource } from "./rates"
export { canonicalAccount, formatXno, paymentLink, rawFromXno, RAW_PER_XNO } from "./nano"

export default ModuleProvider(Modules.PAYMENT, {
  services: [NanoPaymentProviderService],
})
