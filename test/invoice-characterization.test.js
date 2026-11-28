const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function bill(items, coupon = '') {
  const db = { nextOrderId: 1, orders: [] };
  const totals = pricing.computeTotals(items, coupon);
  const order = orders.add(db, { ...totals, date: '15/06/2021', items, coupon });
  return { db, order, totals };
}

function mixedSlabSale() {
  return bill([
    { id: 1, name: 'Rice', hsn: '1006', price: 500, qty: 2 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ], 'SAVE10');
}

test('invoice shows the amount billed and the GST charged for each checkout line', () => {
  const { order } = mixedSlabSale();
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(
    [figures.total, figures.tax, figures.discount, figures.cgst, figures.sgst],
    [2007.25, 157.25, 150, 78.63, 78.62]
  );
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 46.25],
    [12, 111]
  ]);
});

test('checkout caps SAVE10 and applies each HSN rate after allocating the discount', () => {
  const { order, totals } = mixedSlabSale();
  assert.deepEqual(
    [order.subtotal, order.discount, totals.taxable, order.tax, order.total],
    [2000, 150, 1850, 157.25, 2007.25]
  );
  assert.deepEqual([totals.cgst, totals.sgst], [78.63, 78.62]);
  assert.deepEqual(totals.lines.map(({ gstPercent, discount, taxable, tax }) =>
    [gstPercent, discount, taxable, tax]), [
    [5, 75, 925, 46.25],
    [12, 75, 925, 111]
  ]);
});

test('invoice uses the recorded discount when the coupon is no longer recognized', () => {
  const { order } = mixedSlabSale();
  order.coupon = 'RETIRED';
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(
    [figures.subtotal, figures.discount, figures.tax, figures.total],
    [2000, 150, 157.25, 2007.25]
  );
});

test('invoice applies GST after a flat coupon discount', () => {
  const { order } = bill([{ name: 'Rice', price: 300, qty: 1, gstRate: 5 }], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([order.discount, order.tax, order.total], [50, 12.5, 262.5]);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [50, 12.5, 262.5]);
  assert.equal(figures.rows[0].gstPercent, 5);
});

test('invoice honors an explicit zero GST rate', () => {
  const { order } = bill([{ name: 'Zero-rated item', price: 100, qty: 1, gstRate: 0 }]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([order.tax, order.total], [0, 100]);
  assert.deepEqual([figures.rows[0].gstPercent, figures.tax, figures.total], [0, 0, 100]);
});

test('invoice GST adds up to the sum of rounded checkout line taxes', () => {
  const { order, totals } = bill([
    { name: 'Sample A', price: 0.10, qty: 1, gstRate: 5 },
    { name: 'Sample B', price: 0.10, qty: 1, gstRate: 5 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual(totals.lines.map(line => line.tax), [0.01, 0.01]);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [0.01, 0.01]);
  assert.deepEqual([order.tax, order.total], [0.02, 0.22]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.22]);
});

test('printed invoice shows matching GST and total without a reconciliation warning', () => {
  const { order } = mixedSlabSale();
  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td[^>]*>₹157\.25<\/td>/u);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹2007\.25<\/td>/u);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('reconciliation still flags differing recorded GST even if the total matches', () => {
  const { db, order } = mixedSlabSale();
  order.tax = 360;
  db.orders.push({ ...order, id: 2, status: 'cancelled', total: 2124 });
  const result = reports.getGstReconciliation(db);
  assert.deepEqual([result.totalChecked, result.mismatchCount, result.totalDelta], [1, 1, 0]);
  assert.deepEqual(result.rows, [{
    orderId: 1,
    date: '15/06/2021',
    customer: 'Walk-in',
    coupon: 'SAVE10',
    ledgerSubtotal: 2000,
    ledgerDiscount: 150,
    ledgerTax: 360,
    ledgerTotal: 2007.25,
    invoiceDiscount: 150,
    invoiceTax: 157.25,
    invoiceTotal: 2007.25,
    delta: 0,
    matched: false
  }]);
});

test('invoice and checkout agree on an undiscounted line with an explicit percentage rate', () => {
  const { db, order } = bill([{ name: 'Rice', price: 100, qty: 1, gstRate: 5 }]);
  const figures = invoice.computeInvoiceFigures(order);
  assert.deepEqual([order.tax, order.total], [5, 105]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [5, 2.5, 2.5, 105]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
  assert.equal(reports.getGstReconciliation(db).mismatchCount, 0);
});
