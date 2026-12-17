/**
 * brokerImport.test.ts — broker CSV import fixtures (lib/journal.ts).
 * Run: npx tsx lib/brokerImport.test.ts
 *
 * Covers the Webull Australia Trade Record export (reported
 * 2026-12-16: not auto-detected, fell into column mapping with Price
 * unmapped) alongside the Webull Canada/US order export that already
 * worked, plus the generic column-mapping safety net.
 *
 * AU fixture rows are taken from the client's screenshot: headers
 * Symbol,Name,Currency,Type,Trade Date,Filled Date,Time,Buy/Sell,
 * Quantity,Trade Price,Gross Amount,Net Amount,Commission — dates
 * YYYY/MM/DD, Time "11:55:28,GMT-05", uppercase BUY/SELL, long
 * decimals, negative commission, rows newest-first, partial fills
 * (CABO: buy 5, then five sells of 1).
 */
import { parseBrokerCsv, parseWithMapping, autoMapColumns, groupImportedFills } from "./journal";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; }
  else { failed++; console.error(`FAIL: ${name}`); }
}
function approx(name: string, actual: number | null, expected: number, eps = 1e-9) {
  check(`${name} (got ${actual}, want ${expected})`, actual != null && Math.abs(actual - expected) < eps);
}

const AU_CSV = [
  "Symbol,Name,Currency,Type,Trade Date,Filled Date,Time,Buy/Sell,Quantity,Trade Price,Gross Amount,Net Amount,Commission,Settlement Date",
  'LIDR,Aeye Inc,USD,EQUITY,2026/12/16,2026/12/16,"11:55:28,GMT-05",SELL,5.0000000000,1.0901000000,5.4505000000,5.4400000000,-0.0100000000,2026/12/17',
  'LIDR,Aeye Inc,USD,EQUITY,2026/12/16,2026/12/16,"11:00:42,GMT-05",SELL,5.0000000000,1.0901000000,5.4505000000,5.4400000000,-0.0100000000,2026/12/17',
  'LIDR,Aeye Inc,USD,EQUITY,2026/12/16,2026/12/16,"10:51:05,GMT-05",BUY,5.0000000000,1.0885000000,-5.4425000000,-5.4400000000,0.0000000000,2026/12/17',
  'LIDR,Aeye Inc,USD,EQUITY,2026/12/16,2026/12/16,"08:13:22,GMT-05",BUY,5.0000000000,1.3188000000,-6.5940000000,-6.5900000000,0.0000000000,2026/12/17',
  'MSAI,Multisensor AI,USD,EQUITY,2026/12/14,2026/12/14,"09:51:37,GMT-05",SELL,5.0000000000,3.8943000000,19.4715000000,19.4600000000,-0.0100000000,2026/12/15',
  'MSAI,Multisensor AI,USD,EQUITY,2026/12/14,2026/12/14,"09:50:59,GMT-05",BUY,5.0000000000,3.8875000000,-19.4375000000,-19.4400000000,0.0000000000,2026/12/15',
  'MSAI,Multisensor AI,USD,EQUITY,2026/12/14,2026/12/14,"09:41:57,GMT-05",SELL,5.0000000000,4.0501000000,20.2505000000,20.2400000000,-0.0100000000,2026/12/15',
  'MSAI,Multisensor AI,USD,EQUITY,2026/12/14,2026/12/14,"09:36:13,GMT-05",BUY,5.0000000000,3.8857000000,-19.4285000000,-19.4300000000,0.0000000000,2026/12/15',
  'MSAI,Multisensor AI,USD,EQUITY,2026/12/14,2026/12/14,"09:36:02,GMT-05",SELL,5.0000000000,3.9031000000,19.5155000000,19.5100000000,-0.0100000000,2026/12/15',
  'MSAI,Multisensor AI,USD,EQUITY,2026/12/14,2026/12/14,"09:35:17,GMT-05",BUY,5.0000000000,3.9557000000,-19.7785000000,-19.7800000000,0.0000000000,2026/12/15',
  'CABO,Cable One Inc,USD,EQUITY,2026/12/14,2026/12/14,"08:37:08,GMT-05",SELL,1.0000000000,3.4000000000,3.4000000000,3.3900000000,-0.0100000000,2026/12/15',
  'CABO,Cable One Inc,USD,EQUITY,2026/12/14,2026/12/14,"08:37:01,GMT-05",SELL,1.0000000000,3.4600000000,3.4600000000,3.4500000000,-0.0100000000,2026/12/15',
  'CABO,Cable One Inc,USD,EQUITY,2026/12/14,2026/12/14,"08:36:54,GMT-05",SELL,1.0000000000,3.4600000000,3.4600000000,3.4500000000,-0.0100000000,2026/12/15',
  'CABO,Cable One Inc,USD,EQUITY,2026/12/14,2026/12/14,"08:36:43,GMT-05",SELL,1.0000000000,3.4400000000,3.4400000000,3.4300000000,-0.0100000000,2026/12/15',
  'CABO,Cable One Inc,USD,EQUITY,2026/12/14,2026/12/14,"08:36:23,GMT-05",SELL,1.0000000000,3.4400000000,3.4400000000,3.4300000000,-0.0100000000,2026/12/15',
  'CABO,Cable One Inc,USD,EQUITY,2026/12/11,2026/12/11,"19:45:12,GMT-05",BUY,5.0000000000,3.7200000000,-18.6000000000,-18.6000000000,0.0000000000,2026/12/14',
  'XYZ,Example Co,USD,EQUITY,2026/12/10,2026/12/10,"10:05:00,GMT-05",SELL,0.5000000000,11.0000000000,5.5000000000,5.4900000000,-0.0100000000,2026/12/11',
  'XYZ,Example Co,USD,EQUITY,2026/12/10,2026/12/10,"10:00:00,GMT-05",BUY,0.5000000000,10.0000000000,-5.0000000000,-5.0000000000,0.0000000000,2026/12/11',
].join("\n");

// ── Webull AU auto-detection + parsing ───────────────────────────
{
  const r = parseBrokerCsv(AU_CSV);
  check("AU: detected as Webull", r.broker === "Webull");
  check("AU: all 18 fills parsed", r.fills.length === 18);
  check("AU: no rejected rows", r.rejected.length === 0);
  check("AU: totalRows 18", r.totalRows === 18);

  const first = r.fills[0];
  check("AU: symbol/side parsed", first.symbol === "LIDR" && first.side === "sell");
  approx("AU: qty long-decimal", first.qty, 5);
  approx("AU: trade price parsed", first.price, 1.0901);
  check("AU: date+time+GMT-05 combined to UTC", first.fillTime === "2026-12-16T16:55:28.000Z");
  approx("AU: negative commission stored as cost", first.fees, 0.01);
  const buy = r.fills.find((f) => f.side === "buy")!;
  approx("AU: zero commission stays zero", buy.fees, 0);
  check("AU: every fill has a timestamp", r.fills.every((f) => f.fillTime != null));
  check("AU: hashes unique per fill", new Set(r.fills.map((f) => f.hash)).size === 18);

  // Grouping: newest-first rows must still form correct cycles.
  const trades = groupImportedFills(r.fills);
  check("AU: 6 grouped trades", trades.length === 6);
  const lidr = trades.filter((t) => t.ticker === "LIDR");
  check("AU: LIDR one trade, 4 fills, long",
    lidr.length === 1 && lidr[0].fills.length === 4 && lidr[0].direction === "long");
  const cabo = trades.filter((t) => t.ticker === "CABO");
  check("AU: CABO partial sells group into one trade, 6 fills",
    cabo.length === 1 && cabo[0].fills.length === 6 && cabo[0].direction === "long");
  check("AU: MSAI three round trips", trades.filter((t) => t.ticker === "MSAI").length === 3);
  const xyz = trades.filter((t) => t.ticker === "XYZ");
  check("AU: fractional qty round trip", xyz.length === 1 && xyz[0].fills.length === 2);

  // Duplicate re-import: identical file → identical hash set, so the
  // existing duplicate-skip path skips every fill.
  const again = parseBrokerCsv(AU_CSV);
  const existing = new Set(r.fills.map((f) => f.hash));
  check("AU: re-import hashes all duplicate",
    again.fills.every((f) => existing.has(f.hash)));
}

// ── GMT offsets east of UTC / with minutes ───────────────────────
{
  const csv = [
    "Symbol,Name,Currency,Type,Trade Date,Filled Date,Time,Buy/Sell,Quantity,Trade Price,Gross Amount,Net Amount,Commission",
    'ABC,Example,USD,EQUITY,2026/12/16,2026/12/16,"09:30:00,GMT+11",BUY,1,2.5,-2.5,-2.5,0',
    'ABC,Example,USD,EQUITY,2026/12/16,2026/12/16,"10:30:00,GMT+05:30",SELL,1,2.6,2.6,2.6,0',
  ].join("\n");
  const r = parseBrokerCsv(csv);
  check("AU offset: detected", r.broker === "Webull" && r.fills.length === 2);
  check("AU offset: GMT+11 honoured", r.fills[0].fillTime === "2026-12-15T22:30:00.000Z");
  check("AU offset: GMT+05:30 honoured", r.fills[1].fillTime === "2026-12-16T05:00:00.000Z");
}

// ── Webull Canada/US order export (regression) ───────────────────
{
  const csv = [
    "Option Level,Symbol,Market,Place Time,Filled Time,B/S,Side Type,Order Type,Option Type,Combo Type,Filled Avg Price,Filled Qty,Traded Value,Commission,Fee,Submitted Quantity,Amount,Limit Price,Stop Price,Time in Force,Extended Hours,Is Partial Filled",
    ",FLYX,US,2026-01-08 08:16:14 EST,2026-01-08 08:16:14 EST,BUY,OPEN,LMT,,,$4.72,20.0,,$2.99,$0,20.0,,$4.98,,DAY,Y,No",
    ",FLYX,US,2026-01-08 08:16:46 EST,2026-01-08 08:16:47 EST,SELL,CLOSE,LMT,,,$4.94,20.0,,$2.99,$0,20.0,,$4.82,,DAY,Y,No",
  ].join("\n");
  const r = parseBrokerCsv(csv);
  check("CA: still detected as Webull", r.broker === "Webull");
  check("CA: 2 fills, none rejected", r.fills.length === 2 && r.rejected.length === 0);
  approx("CA: price/qty parsed", r.fills[0].price, 4.72);
  approx("CA: qty parsed", r.fills[0].qty, 20);
  approx("CA: positive commission unchanged", r.fills[0].fees, 2.99);
  check("CA: fill time parsed", r.fills[0].fillTime != null);
  const trades = groupImportedFills(r.fills);
  check("CA: one grouped trade", trades.length === 1 && trades[0].fills.length === 2);
}

// ── Generic column-mapping safety net ────────────────────────────
{
  const headers = parseBrokerCsv(AU_CSV).headers;
  const map = autoMapColumns(headers);
  check("map: price auto-suggests Trade Price", map.price === "trade price");
  check("map: side auto-suggests Buy/Sell", map.side === "buy/sell");
  check("map: qty auto-suggests Quantity", map.qty === "quantity");
  check("map: symbol auto-suggests Symbol", map.symbol === "symbol");
  check("map: time auto-suggests Time", map.time === "time");
  check("map: fees auto-suggests Commission", map.fees === "commission");

  // Even if a future variant misses auto-detection, the mapped path
  // must recombine the split date/time columns.
  const r = parseWithMapping(AU_CSV, map, null, "My Broker");
  check("map: all 18 fills parsed via mapping", r.fills.length === 18 && r.rejected.length === 0);
  check("map: split date/time recombined", r.fills[0].fillTime === "2026-12-16T16:55:28.000Z");
  approx("map: negative commission stored as cost", r.fills[0].fees, 0.01);
  check("map: grouping matches auto-detect path", groupImportedFills(r.fills).length === 6);
}

// ── Unknown broker still falls back to Generic ───────────────────
{
  const csv = "Foo,Bar\n1,2";
  const r = parseBrokerCsv(csv);
  check("generic: unknown format not labelled Webull", r.broker === "Generic");
}

console.log(`brokerImport tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
