import path from "node:path"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import { FakeNode, hash } from "../test/fake-node"

const SHOP = "nano_1natrium1o3z5519ifou7xii8crpxpk8y65qmkih8e8bpsjri651oza8imdd"
const node = new FakeNode()

moduleIntegrationTestRunner<IPaymentModuleService>({
  moduleName: Modules.PAYMENT,
  resolve: path.dirname(require.resolve("@medusajs/payment/package.json")),
  moduleOptions: {
    providers: [
      {
        resolve: path.resolve(__dirname, "../dist"),
        id: "nano",
        options: { account: SHOP, nodeUrl: "https://node.example/rpc", fetch: node.fetch, getRate: async () => "0.8" },
      },
    ],
  },
  testSuite: ({ service }) => {
    it("registers as pp_nano_nano", async () => {
      const providers = await service.listPaymentProviders()
      expect(providers.map((p) => p.id)).toContain("pp_nano_nano")
    })

    it("takes a cart from session to captured payment once the XNO arrives", async () => {
      node.sends = []
      const collection = await service.createPaymentCollections({ currency_code: "usd", amount: 10 })
      const session = await service.createPaymentSession(collection.id, {
        provider_id: "pp_nano_nano",
        currency_code: "usd",
        amount: 10,
        data: {},
      })
      const raw = session.data!.amount_raw as string
      expect(session.data!.uri).toBe(`nano:${SHOP}?amount=${raw}`)
      expect(session.status).toBe("pending")

      // Not paid yet: Medusa refuses to authorize.
      await expect(service.authorizePaymentSession(session.id, {})).rejects.toThrow()

      node.sends.push({ hash: hash(7), to: SHOP, from: "nano_3payer", raw: BigInt(raw), at: Math.ceil(Date.now() / 1000) + 1 })
      const payment = await service.authorizePaymentSession(session.id, {})
      expect(payment.provider_id).toBe("pp_nano_nano")
      expect(payment.data!.block_hash).toBe(hash(7))

      await service.capturePayment({ payment_id: payment.id, amount: 10 })
      const [captured] = await service.listPayments({ id: payment.id }, { relations: ["captures"] })
      expect(captured.captures!.length).toBe(1)
    })
  },
})
