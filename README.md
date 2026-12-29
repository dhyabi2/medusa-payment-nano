# medusa-payment-nano

A [Nano (XNO)](https://nano.org) payment provider for [Medusa](https://medusajs.com) v2.

The customer pays from any Nano wallet, using a `nano:` link or its QR code. The provider watches the shop's own account through a Nano node and authorizes the payment once the send is confirmed on the ledger. Nano has no fees, and a send is final within about a second.

- **No custodian or API key.** Payments go straight to your account. The provider only reads the ledger (`receivable`, `account_history`, `block_info`) and never holds a key.
- **Exact amounts.** Each checkout's amount carries a random reference in its smallest digits, so two carts for the same price can't be confused. It also stops an older payment of the same amount from being counted.
- **Priced in any store currency.** The XNO amount is quoted when the session starts, using CoinGecko's price by default or your own rate function. A region priced in XNO is charged as is.

## Install

```sh
npm install https://github.com/dhyabi2/medusa-payment-nano/releases/download/v0.1.0/medusa-payment-nano-0.1.0.tgz
```

## Configure

```ts
// medusa-config.ts
module.exports = defineConfig({
  // ...
  modules: [
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        providers: [
          {
            resolve: "medusa-payment-nano",
            id: "nano",
            options: {
              account: process.env.NANO_ACCOUNT, // nano_... , your shop's account
              nodeUrl: process.env.NANO_NODE_URL, // RPC URL of a Nano node you trust
              label: "My Shop", // optional, shown by the wallet
              expiresInMinutes: 30, // optional, how long a quote can be paid
              // getRate: async (currency) => "0.82", // optional: price of 1 XNO in `currency`
            },
          },
        ],
      },
    },
  ],
})
```

Then enable the provider `pp_nano_nano` for your regions in the Medusa Admin.

| Option | Required | |
|---|---|---|
| `account` | yes | Your Nano account. A mistyped one is refused at startup, because its checksum is checked. |
| `nodeUrl` | yes | A Nano node's RPC URL: your own node or a provider you trust. |
| `nodeHeaders` | no | Extra headers for a node that wants a key. |
| `getRate` | no | `(currencyCode) => Promise<string \| number>`: the price of 1 XNO in that currency. Defaults to CoinGecko's simple price. |
| `expiresInMinutes` | no | Default 30. After it, an unpaid session reports `error` and a new session must be started. |
| `label` | no | Shown by the customer's wallet as who is asking. |

## Storefront

The payment session's `data` carries what the customer needs:

```json
{
  "account": "nano_1...",
  "amount_xno": "12.500000000123456789",
  "amount_raw": "12500000000123456789000000000000",
  "uri": "nano:nano_1...?amount=12500000000123456789000000000000",
  "expires_at": 1767000000000
}
```

1. Show `uri` as a link (it opens the customer's wallet with everything filled in) and as a QR code. Show `amount_xno` as text. The amount must be sent exactly as given, so the link or the QR code is the reliable way to pay.
2. Once the customer has paid, complete the cart as usual. Medusa then calls `authorizePayment`, which looks the send up on the ledger. If it isn't there yet, completion fails and the storefront can try again a few seconds later. Nano has no webhooks, so the storefront drives this step.
3. Capturing the payment checks the ledger again. A confirmed Nano send can't be reversed, so there is nothing else to settle.

## Refunds

The provider holds no key, so it can't send XNO. A refund made in the Admin is recorded on the payment (`data.refunds`), and you send it from your wallet.

## Development

```sh
npm install
npm test                  # unit tests, with a fake Nano node
npm run build
npm run test:integration  # the built provider inside Medusa's Payment Module; needs Postgres (DB_HOST, DB_USERNAME, DB_PASSWORD)
```

The integration test runs a cart in Medusa's real Payment Module: a session is created, authorization is refused until the exact XNO arrives, and the payment is then authorized and captured.

## License

MIT
