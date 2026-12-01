// sends queries to Shopify, settings from src/_data/shopify.json
// public token only, never the private one
const shopify = (function () {
  const config = window.SHOPIFY || {};
  const endpoint = "https://" + config.domain + "/api/" + config.apiVersion + "/graphql.json";

  // sends a query, returns the data
  async function query(text, variables) {
    if (!config.domain || !config.storefrontToken) {
      throw new Error("Shopify isn't set up, fill in src/_data/shopify.json");
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Storefront-Access-Token": config.storefrontToken,
      },
      body: JSON.stringify({ query: text, variables: variables || {} }),
    });

    if (!response.ok) {
      throw new Error("Shopify replied with " + response.status);
    }

    const result = await response.json();
    // query mistakes come back here, not as a bad status
    if (result.errors && result.errors.length) {
      throw new Error(result.errors.map(function (e) { return e.message; }).join("; "));
    }
    return result.data;
  }

  // { amount: "18.0", currencyCode: "GBP" } to £18.00
  function formatMoney(money) {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: money.currencyCode,
    }).format(Number(money.amount));
  }

  return { query: query, formatMoney: formatMoney };
})();
