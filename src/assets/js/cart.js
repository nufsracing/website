// the basket, saved in localStorage so it stays across pages
// listen for "cart:updated" on document to redraw the basket

const CART_KEY = "nufs-cart-id";

// cart fields every query asks for
const CART_FIELDS = `
  fragment CartFields on Cart {
    id
    checkoutUrl
    totalQuantity
    cost { subtotalAmount { amount currencyCode } }
    lines(first: 50) {
      nodes {
        id
        quantity
        merchandise {
          ... on ProductVariant {
            id
            title
            image { url altText }
            price { amount currencyCode }
            product { title }
          }
        }
      }
    }
  }
`;

// open for openDays, then closed for closedDays, repeating from firstOpen (a UK date)
// days are counted in UK time so it always flips at midnight, BST or not
// returns { open: true, lastDay } or { open: false, opensOn }
function shopStatus(now) {
  const w = (window.SHOPIFY || {}).orderWindow;
  if (!w) return { open: false };

  const ukDay = function (date) {
    const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
    const get = function (type) { return Number(p.find(function (x) { return x.type === type; }).value); };
    return Date.UTC(get("year"), get("month") - 1, get("day")) / 86400000;
  };
  const toDate = function (day) { return new Date(day * 86400000).toISOString().slice(0, 10); };

  const today = ukDay(now || new Date());
  const start = Date.parse(w.firstOpen + "T00:00:00Z") / 86400000;
  const cycle = w.openDays + w.closedDays;

  if (w.closed || today < start) return { open: false, opensOn: w.closed ? null : toDate(start) };

  const dayInCycle = (today - start) % cycle;
  const cycleStart = today - dayInCycle;
  if (dayInCycle < w.openDays) {
    return { open: true, lastDay: toDate(cycleStart + w.openDays - 1) };
  }
  return { open: false, opensOn: toDate(cycleStart + cycle) };
}

let cart = null;
// runs changes one at a time so a double tap can't make two carts
let queue = Promise.resolve();

function inQueue(task) {
  const run = queue.then(task);
  queue = run.catch(function () {});
  return run;
}

// localStorage can fail in private browsing
function loadCartId() {
  try { return localStorage.getItem(CART_KEY); } catch (e) { return null; }
}

function saveCartId(id) {
  try {
    if (id) localStorage.setItem(CART_KEY, id);
    else localStorage.removeItem(CART_KEY);
  } catch (e) {}
}

function setCart(newCart) {
  cart = newCart;
  saveCartId(newCart ? newCart.id : null);
  document.dispatchEvent(new CustomEvent("cart:updated", { detail: cart }));
  return cart;
}

// shopify reports cart problems here, not as a failed request
function checkErrors(payload) {
  if (payload.userErrors && payload.userErrors.length) {
    throw new Error(payload.userErrors.map(function (e) { return e.message; }).join("; "));
  }
  if (payload.warnings && payload.warnings.length) {
    console.warn("Shopify cart warning:", payload.warnings.map(function (w) { return w.message; }).join("; "));
  }
}

async function createCart(lines) {
  const data = await shopify.query(CART_FIELDS + `
    mutation ($lines: [CartLineInput!]) {
      cartCreate(input: { lines: $lines }) {
        cart { ...CartFields }
        userErrors { message }
        warnings { message }
      }
    }`, { lines: lines });
  checkErrors(data.cartCreate);
  return setCart(data.cartCreate.cart);
}

// reloads the saved cart, null if it's been paid for or expired
async function refreshCart() {
  const id = loadCartId();
  if (!id) return setCart(null);
  const data = await shopify.query(CART_FIELDS + `
    query ($id: ID!) {
      cart(id: $id) { ...CartFields }
    }`, { id: id });
  return setCart(data.cart);
}

// called by the product cards with the variant id
function addToCart(variantId, quantity) {
  return inQueue(async function () {
    if (!shopStatus().open) throw new Error("Orders are closed right now");
    const lines = [{ merchandiseId: variantId, quantity: quantity || 1 }];
    const id = loadCartId();

    if (id) {
      const data = await shopify.query(CART_FIELDS + `
        mutation ($id: ID!, $lines: [CartLineInput!]!) {
          cartLinesAdd(cartId: $id, lines: $lines) {
            cart { ...CartFields }
            userErrors { message }
            warnings { message }
          }
        }`, { id: id, lines: lines });

      // old cart gone, so make a new one
      if (data.cartLinesAdd.cart) {
        checkErrors(data.cartLinesAdd);
        return setCart(data.cartLinesAdd.cart);
      }
    }

    return createCart(lines);
  });
}

// takes the line id, not the variant id
function updateLine(lineId, quantity) {
  if (quantity <= 0) return removeLine(lineId);
  return inQueue(async function () {
    const id = loadCartId();
    if (!id) return setCart(null);
    const data = await shopify.query(CART_FIELDS + `
      mutation ($id: ID!, $lines: [CartLineUpdateInput!]!) {
        cartLinesUpdate(cartId: $id, lines: $lines) {
          cart { ...CartFields }
          userErrors { message }
          warnings { message }
        }
      }`, { id: id, lines: [{ id: lineId, quantity: quantity }] });
    // cart gone, so empty the basket
    if (!data.cartLinesUpdate.cart) return setCart(null);
    checkErrors(data.cartLinesUpdate);
    return setCart(data.cartLinesUpdate.cart);
  });
}

function removeLine(lineId) {
  return inQueue(async function () {
    const id = loadCartId();
    if (!id) return setCart(null);
    const data = await shopify.query(CART_FIELDS + `
      mutation ($id: ID!, $lineIds: [ID!]!) {
        cartLinesRemove(cartId: $id, lineIds: $lineIds) {
          cart { ...CartFields }
          userErrors { message }
          warnings { message }
        }
      }`, { id: id, lineIds: [lineId] });
    // cart gone, so empty the basket
    if (!data.cartLinesRemove.cart) return setCart(null);
    checkErrors(data.cartLinesRemove);
    return setCart(data.cartLinesRemove.cart);
  });
}

function getCart() {
  return cart;
}

// shopify handles payment from here
function goToCheckout() {
  if (shopStatus().open && cart && cart.checkoutUrl) window.location.href = cart.checkoutUrl;
}

// a leftover basket from the last window gets cleared
if (!shopStatus().open) {
  if (loadCartId()) setCart(null);
} else if (loadCartId()) {
  // only loads if they already have a basket
  inQueue(refreshCart).catch(function (error) {
    console.error("Couldn't load the basket:", error);
  });
}

// keeps open tabs in sync
window.addEventListener("storage", function (event) {
  if (event.key === CART_KEY) inQueue(refreshCart).catch(function () {});
});

// catches changes made in other tabs when you come back to this one
document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible" && loadCartId()) inQueue(refreshCart).catch(function () {});
});
