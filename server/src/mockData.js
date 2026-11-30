// Realistic demo data used when SENTRY_AUTH_TOKEN / SENTRY_ORG are not set.
// Scenario: a storefront shipped release 1.5.0 two days ago.

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();

// 14 daily buckets, oldest first: [unixSeconds, count]
const series = (counts) =>
  counts.map((c, i) => [Math.floor((now - (13 - i) * DAY) / 1000), c]);

export const mockProjects = [
  { id: '101', slug: 'storefront-web', name: 'storefront-web', platform: 'javascript-react' },
  { id: '102', slug: 'checkout-api', name: 'checkout-api', platform: 'node-express' },
  { id: '103', slug: 'inventory-api', name: 'inventory-api', platform: 'node' },
];

export const mockReleases = [
  { version: 'storefront@1.5.0', dateCreated: iso(2 * DAY), projects: [{ slug: 'storefront-web' }], newGroups: 2, commitCount: 18 },
  { version: 'storefront@1.4.2', dateCreated: iso(9 * DAY), projects: [{ slug: 'storefront-web' }], newGroups: 0, commitCount: 4 },
  { version: 'checkout-api@3.2.0', dateCreated: iso(3 * DAY), projects: [{ slug: 'checkout-api' }], newGroups: 1, commitCount: 9 },
  { version: 'inventory-api@2.8.1', dateCreated: iso(6 * DAY), projects: [{ slug: 'inventory-api' }], newGroups: 0, commitCount: 3 },
];

const p = (slug) => mockProjects.find((x) => x.slug === slug);

export const mockIssues = [
  {
    id: '5001', shortId: 'STOREFRONT-WEB-3F', title: "TypeError: failureFn is not a function",
    culprit: 'checkout/hooks/useApi.js in handleError', level: 'error', status: 'unresolved', substatus: 'new',
    priority: 'high', count: '4821', userCount: 1290, firstSeen: iso(2 * DAY - 3600e3), lastSeen: iso(120e3),
    project: p('storefront-web'), isUnhandled: true,
    metadata: { type: 'TypeError', value: 'failureFn is not a function', filename: 'checkout/hooks/useApi.js', function: 'handleError' },
    stats: { '14d': series([0,0,0,0,0,0,0,0,0,0,0,0,1873,2948]) },
    firstRelease: { version: 'storefront@1.5.0' }, lastRelease: { version: 'storefront@1.5.0' },
  },
  {
    id: '5002', shortId: 'STOREFRONT-WEB-3G', title: 'ChunkLoadError: Loading chunk 742 failed.',
    culprit: 'webpack/runtime/jsonp chunk loading', level: 'error', status: 'unresolved', substatus: 'new',
    priority: 'medium', count: '612', userCount: 377, firstSeen: iso(2 * DAY - 1800e3), lastSeen: iso(45 * 60e3),
    project: p('storefront-web'), isUnhandled: true,
    metadata: { type: 'ChunkLoadError', value: 'Loading chunk 742 failed.', filename: 'webpack/runtime/jsonp chunk loading' },
    stats: { '14d': series([0,0,0,0,0,0,0,0,0,0,0,0,498,114]) },
    firstRelease: { version: 'storefront@1.5.0' }, lastRelease: { version: 'storefront@1.5.0' },
  },
  {
    id: '5003', shortId: 'CHECKOUT-API-1A', title: 'PaymentGatewayTimeoutError: upstream timed out after 10000ms',
    culprit: 'src/payments/gatewayClient.ts in authorize', level: 'error', status: 'unresolved', substatus: 'escalating',
    priority: 'high', count: '2210', userCount: 640, firstSeen: iso(40 * DAY), lastSeen: iso(5 * 60e3),
    project: p('checkout-api'), isUnhandled: false,
    metadata: { type: 'PaymentGatewayTimeoutError', value: 'upstream timed out after 10000ms', filename: 'src/payments/gatewayClient.ts', function: 'authorize' },
    stats: { '14d': series([22,19,25,21,18,24,20,23,26,31,148,402,711,822]) },
    firstRelease: { version: 'checkout-api@3.0.4' }, lastRelease: { version: 'checkout-api@3.2.0' },
  },
  {
    id: '5004', shortId: 'INVENTORY-API-Q2', title: 'MongoServerSelectionError: connection timed out',
    culprit: 'src/db/client.js in connect', level: 'fatal', status: 'unresolved', substatus: 'regressed',
    priority: 'high', count: '96', userCount: 0, firstSeen: iso(80 * DAY), lastSeen: iso(3 * 3600e3),
    project: p('inventory-api'), isUnhandled: true,
    metadata: { type: 'MongoServerSelectionError', value: 'connection timed out', filename: 'src/db/client.js', function: 'connect' },
    stats: { '14d': series([0,0,0,0,0,0,0,12,0,31,0,0,40,13]) },
    firstRelease: { version: 'inventory-api@2.6.0' }, lastRelease: { version: 'inventory-api@2.8.1' },
  },
  {
    id: '5005', shortId: 'STOREFRONT-WEB-2K', title: 'ResizeObserver loop completed with undelivered notifications.',
    culprit: '?(<anonymous>)', level: 'warning', status: 'unresolved', substatus: 'ongoing',
    priority: 'low', count: '18904', userCount: 5120, firstSeen: iso(200 * DAY), lastSeen: iso(30e3),
    project: p('storefront-web'), isUnhandled: false,
    metadata: { type: 'Error', value: 'ResizeObserver loop completed with undelivered notifications.' },
    stats: { '14d': series([1320,1401,1288,1356,1390,1342,1301,1377,1365,1349,1402,1381,1366,1366]) },
    firstRelease: { version: 'storefront@1.1.0' }, lastRelease: { version: 'storefront@1.5.0' },
  },
  {
    id: '5006', shortId: 'STOREFRONT-WEB-1Z', title: "TypeError: Cannot read properties of undefined (reading 'price')",
    culprit: 'plp/components/ProductCard.jsx in ProductCard', level: 'error', status: 'unresolved', substatus: 'ongoing',
    priority: 'medium', count: '388', userCount: 201, firstSeen: iso(25 * DAY), lastSeen: iso(20 * 60e3),
    project: p('storefront-web'), isUnhandled: true,
    metadata: { type: 'TypeError', value: "Cannot read properties of undefined (reading 'price')", filename: 'plp/components/ProductCard.jsx', function: 'ProductCard' },
    stats: { '14d': series([24,31,27,22,30,26,29,25,28,33,27,30,29,27]) },
    firstRelease: { version: 'storefront@1.3.0' }, lastRelease: { version: 'storefront@1.5.0' },
  },
];

const frame = (filename, fn, lineNo, inApp, context) => ({ filename, function: fn, lineNo, colNo: 12, inApp, context });

export const mockEvents = {
  '5001': {
    eventID: 'a1f0c3', dateCreated: iso(120e3), message: '',
    tags: [
      { key: 'release', value: 'storefront@1.5.0' }, { key: 'browser', value: 'Chrome 131' },
      { key: 'url', value: 'https://shop.example.com/checkout/payment' }, { key: 'environment', value: 'production' },
    ],
    entries: [
      { type: 'exception', data: { values: [{ type: 'TypeError', value: 'failureFn is not a function', stacktrace: { frames: [
        frame('node_modules/react-dom/cjs/react-dom.production.min.js', 'commitHookEffectListMount', 4120, false, []),
        frame('checkout/pages/PaymentStep.jsx', 'submitPayment', 88, true, [
          [86, '  const onSubmit = async () => {'], [87, '    setLoading(true);'], [88, "    await callApi('/payments/authorize', body, { onSuccess });"], [89, '    setLoading(false);'],
        ]),
        frame('checkout/hooks/useApi.js', 'callApi', 41, true, [
          [39, '  } catch (err) {'], [40, '    // v1.5.0: options object replaced positional (onSuccess, onFailure) args'], [41, '    handleError(err, options.failureFn);'], [42, '  }'],
        ]),
        frame('checkout/hooks/useApi.js', 'handleError', 17, true, [
          [15, 'function handleError(err, failureFn) {'], [16, '  logError(err);'], [17, '  failureFn(err.message);'], [18, '}'],
        ]),
      ] } }] } },
      { type: 'breadcrumbs', data: { values: [
        { category: 'navigation', message: '/checkout/shipping -> /checkout/payment', level: 'info' },
        { category: 'ui.click', message: 'button#place-order', level: 'info' },
        { category: 'fetch', message: 'POST /api/payments/authorize [402]', level: 'warning' },
      ] } },
    ],
  },
  '5002': {
    eventID: 'b2e1d4', dateCreated: iso(45 * 60e3), message: '',
    tags: [
      { key: 'release', value: 'storefront@1.4.2' }, { key: 'browser', value: 'Safari 18' },
      { key: 'url', value: 'https://shop.example.com/product/123' }, { key: 'environment', value: 'production' },
    ],
    entries: [
      { type: 'exception', data: { values: [{ type: 'ChunkLoadError', value: 'Loading chunk 742 failed. (missing: https://cdn.example.com/static/js/742.8c1e.js)', stacktrace: { frames: [
        frame('webpack/runtime/jsonp chunk loading', 'loadingEnded', 27, false, []),
        frame('src/routes/lazyRoutes.js', 'lazy', 12, true, [[11, 'export const QuickAdd = lazy(() =>'], [12, "  import(/* webpackChunkName: 'quick-add' */ '../features/QuickAdd'))"], [13, ');']]),
      ] } }] } },
      { type: 'breadcrumbs', data: { values: [
        { category: 'ui.click', message: 'button.quick-add', level: 'info' },
        { category: 'resource', message: 'GET https://cdn.example.com/static/js/742.8c1e.js [404]', level: 'error' },
      ] } },
    ],
  },
  '5003': {
    eventID: 'c3a2e5', dateCreated: iso(5 * 60e3), message: '',
    tags: [{ key: 'release', value: 'checkout-api@3.2.0' }, { key: 'gateway', value: 'payfast' }, { key: 'environment', value: 'production' }, { key: 'transaction', value: 'POST /payments/authorize' }],
    entries: [
      { type: 'exception', data: { values: [{ type: 'PaymentGatewayTimeoutError', value: 'upstream timed out after 10000ms', stacktrace: { frames: [
        frame('src/routes/payments.ts', 'authorizeHandler', 54, true, [[53, '  const result = await gateway.authorize(order, {'], [54, '    timeoutMs: 10_000, retries: 3,'], [55, '  });']]),
        frame('src/payments/gatewayClient.ts', 'authorize', 112, true, [[110, '  // 3.2.0: retries now run sequentially with no backoff'], [111, '  for (let i = 0; i <= retries; i++) {'], [112, '    try { return await this.http.post(url, body, { timeout: timeoutMs }); }']]),
      ] } }] } },
      { type: 'breadcrumbs', data: { values: [
        { category: 'http', message: 'POST https://api.payfast.example/v2/authorize (timeout)', level: 'error' },
        { category: 'http', message: 'POST https://api.payfast.example/v2/authorize (timeout)', level: 'error' },
      ] } },
    ],
  },
  '5004': {
    eventID: 'd4b3f6', dateCreated: iso(3 * 3600e3), message: '',
    tags: [{ key: 'release', value: 'inventory-api@2.8.1' }, { key: 'server_name', value: 'inventory-api-7c9f' }, { key: 'environment', value: 'production' }],
    entries: [
      { type: 'exception', data: { values: [{ type: 'MongoServerSelectionError', value: 'connection timed out', stacktrace: { frames: [
        frame('src/db/client.js', 'connect', 22, true, [[21, '  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2000, maxPoolSize: 5 });'], [22, '  await client.connect();']]),
      ] } }] } },
      { type: 'breadcrumbs', data: { values: [{ category: 'process', message: 'pod restarted (OOMKilled)', level: 'warning' }] } },
    ],
  },
  '5005': {
    eventID: 'e5c4a7', dateCreated: iso(30e3), message: '',
    tags: [{ key: 'release', value: 'storefront@1.5.0' }, { key: 'browser', value: 'Chrome 131' }, { key: 'environment', value: 'production' }],
    entries: [{ type: 'exception', data: { values: [{ type: 'Error', value: 'ResizeObserver loop completed with undelivered notifications.', stacktrace: { frames: [] } }] } }],
  },
  '5006': {
    eventID: 'f6d5b8', dateCreated: iso(20 * 60e3), message: '',
    tags: [{ key: 'release', value: 'storefront@1.5.0' }, { key: 'url', value: 'https://shop.example.com/c/bras' }, { key: 'environment', value: 'production' }],
    entries: [
      { type: 'exception', data: { values: [{ type: 'TypeError', value: "Cannot read properties of undefined (reading 'price')", stacktrace: { frames: [
        frame('plp/components/ProductCard.jsx', 'ProductCard', 34, true, [[33, '  const { name, swatches } = product;'], [34, '  const price = product.skus[0].price;'], [35, '  return (']]),
      ] } }] } },
    ],
  },
};

// Tag distributions keyed by issue id, then tag key.
export const mockTagValues = {
  '5001': { release: [['storefront@1.5.0', 4821]], browser: [['Chrome 131', 2900], ['Safari 18', 1400], ['Firefox 133', 521]] },
  '5002': { release: [['storefront@1.4.2', 560], ['storefront@1.5.0', 52]], browser: [['Safari 18', 330], ['Chrome 131', 282]] },
  '5003': { release: [['checkout-api@3.2.0', 1980], ['checkout-api@3.1.1', 230]], gateway: [['payfast', 2190], ['stripe', 20]] },
  '5004': { release: [['inventory-api@2.8.1', 70], ['inventory-api@2.6.0', 26]] },
  '5005': { release: [['storefront@1.5.0', 3100], ['storefront@1.4.2', 15804]] },
  '5006': { release: [['storefront@1.5.0', 120], ['storefront@1.4.2', 268]] },
};
