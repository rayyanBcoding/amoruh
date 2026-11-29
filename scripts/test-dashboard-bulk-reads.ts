// npx tsx scripts/test-dashboard-bulk-reads.ts — hermetic, no production writes.
import assert from 'node:assert/strict';
import { installFakeRedis } from './support/fake-redis';
import seed from '../data/products.json';
import type { Product } from '../src/lib/types';
import type { InventoryLot, InventoryTransaction, PurchaseOrder } from '../src/lib/intake-types';
const fake=installFakeRedis();
async function main(){
 const db=await import('../src/lib/intake-db');const {KEYS}=db;
 const pos=[{id:'po1',poNumber:'one',shippingCost:100,totalExpectedQty:100,status:'received',totalReceivedQty:100,createdAt:'2026-11-01',supplierId:'s',supplierName:'Test',invoiceDate:'2026-11-01'},
 {id:'po2',poNumber:'two',shippingCost:200,totalExpectedQty:100,status:'received',totalReceivedQty:100,createdAt:'2026-11-02',supplierId:'s',supplierName:'Test',invoiceDate:'2026-11-02'}] as PurchaseOrder[];
 await fake.set(KEYS.pos,pos);
 const transactions:InventoryTransaction[]=[];
 const products:Product[]=[];
 for(let i=0;i<250;i++){
  const id=`p${i}`;
  products.push({...seed[0],id,sku:id,barcode:id,name:`Product ${i}`,inventory:2,cost:999,status:'active'});
  const lots=[{id:`a${i}`,productId:id,poId:'po1',unitCost:10,receivedQuantity:4,receivedDate:'2026-11-01'},
  {id:`b${i}`,productId:id,poId:'po2',unitCost:20,receivedQuantity:2,receivedDate:'2026-11-02'}] as InventoryLot[];
  await fake.set(KEYS.lots(id),lots);
  for(const [lotId,deltas] of [[`a${i}`,[4,-1,1,-2]],[`b${i}`,[2]]] as const){
   for(const [j,quantityDelta] of deltas.entries())transactions.push({id:`tx${i}-${lotId}-${j}`,productId:id,lotId,quantityDelta,reason:j===1?'sale':j===2?'sale_reversal':'po_receiving',poId:'po1',poLineId:'line',receivingEventId:null,saleId:null,operator:'test',timestamp:'2026-11-01'});
  }
 }
 // A fully depleted product must be omitted, and no-lot legacy value remains separate.
 await fake.set(KEYS.lots('depleted'),[{id:'dead',productId:'depleted',poId:'po1',unitCost:10,receivedQuantity:1,receivedDate:'2026-11-01'}]);
 transactions.push({id:'deadtx',productId:'depleted',lotId:'dead',quantityDelta:0} as InventoryTransaction);
 await fake.set(KEYS.inventoryTransactions,transactions);await fake.set('amoruh:products',products);
 const expected:Record<string,unknown>={};
 for(const product of products){
  const lots=await db.getLotsWithRemaining(product.id);
  expected[product.id]={weightedAvgLandedCost:16.5,totalRemaining:4,totalRemainingValue:66};
  assert.deepEqual(lots.map(l=>l.remaining),[2,2]);
 }
 fake.written.clear();
 const counts=new Map<string,number>();let mgets=0;const sizes:number[]=[];
 const get=fake.get.bind(fake),mget=fake.mget.bind(fake);
 fake.get=async(...args:Parameters<typeof fake.get>)=>{counts.set(args[0],(counts.get(args[0])??0)+1);return get(...args);};
 fake.mget=async(...args:Parameters<typeof fake.mget>)=>{mgets++;sizes.push(args.length);return mget(...args);};
 assert.deepEqual(await db.getLandedCostByProduct(),expected);
 assert.equal(counts.get(KEYS.inventoryTransactions),1);assert.equal(counts.get(KEYS.pos),1);
 assert.equal(mgets,3);assert.deepEqual(sizes,[100,100,51]);
 assert.equal([...counts.keys()].some(k=>k.startsWith('amoruh:intake:lots:')),false);
 assert.equal(fake.written.size,0);
 // End-to-end dashboard uses the same values and a bounded number of full catalog reads.
 counts.clear();const {GET}=await import('../src/app/api/dashboard/route');
 const response=await GET(new Request('http://localhost/api/dashboard?timeframe=all'));
 assert.equal(response.status,200);const data=await response.json();
 assert.equal(data.inventoryValuation.valueFromLots,250*66);
 assert.equal(data.inventoryValuation.valueFromLegacyCost,0);
 assert.ok(data.lowStockItems.length>1);assert.ok(data.lowStockItems.every((r:{product:unknown})=>r.product));
 assert.equal(counts.get('amoruh:products'),3,'one main catalog, one activity catalog, one reference catalog; never one full read per product');
 assert.equal(fake.written.size,0,'dashboard analytics remain read-only');
 console.log('Dashboard:250 products/500 lots; exact ledger/freight values preserved, depleted lots omitted, shared ledger/PO reads once, bounded 100-key batches, three full-catalog reads, and no writes passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
