/* Bank of the Cook Islands (BCI) card payment gateway adapter.
 *
 * BCI provides online card payments to its merchants. Once BCI gives you the
 * e-commerce gateway integration guide and TEST credentials, the two functions
 * below get filled in (usually a "hosted payment page": we send the amount and a
 * reference, the customer pays on the bank's secure page, and the bank calls us
 * back with the result).
 *
 * Until then configured() returns false, and the app offers bank transfer with a
 * reference number, which you confirm in the in-app admin panel.
 */
module.exports = {
  configured(cfg) {
    return cfg.enabled === 'true' && !!cfg.merchantId && !!cfg.apiKey && !!cfg.gatewayUrl;
  },

  /** Must return { url } of the bank's hosted payment page for this payment. */
  async createSession(cfg, p) {
    // p = { paymentId, reference, amount, currency, description, email, returnUrl, notifyUrl }
    throw new Error('BCI gateway integration is waiting for the bank\'s API details.');
  },

  /** Must check the bank's callback is genuine and return { paymentId, success }. */
  async verify(cfg, req) {
    throw new Error('BCI gateway integration is waiting for the bank\'s API details.');
  }
};
