// Exact-identity December intake recipes; all writes use local fake Redis.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import fixture from './fixtures/intake-enrichment-dec6.json';
import evidence from '../docs/reports/intake-enrichment-dec6.json';
import seed from '../data/products.json';
import {installFakeRedis} from './support/fake-redis';
import {coverageRows,planRetailCoverage,coverageTotals,RETAIL_COVERAGE_VERSION} from '../src/lib/retail-coverage';
import {retailIdentity,retailReferenceError,retailPriceView} from '../src/lib/retail-reference';
import {liveNotesError,getLiveNotesView} from '../src/lib/live-notes';
import {RetailReferenceLine} from '../src/components/RetailReferenceLine';
import type {Product} from '../src/lib/types';
const fake=installFakeRedis();
async function main(){
 Date.now = () => Date.parse("2026-12-10T12:00:00Z");
 assert.ok(RETAIL_COVERAGE_VERSION >= '2026-12-10-v1');
 assert.ok(coverageRows.length>=447);assert.equal(new Set(coverageRows.map(r=>JSON.stringify([r.productId,retailIdentity(r.identity)]))).size,coverageRows.length);
 assert.equal(createHash('sha256').update(JSON.stringify(coverageRows.slice(0,361))).digest('hex'),'aa2148563357d6ea85e57ffc4266d76e1f9071ef7673861df1f443bb61262a7a','previous 361 recipes must remain unchanged');
 const input=fixture.map(p=>({...seed[0],...p,cost:17.25,retailPrice:999,liveNotes:undefined,retailReference:undefined,sellingKeyNotes:[],sellingScentProfile:[],gender:'unisex'})) as Product[];
 assert.equal(input.length,49);assert.equal(input.filter(p=>p.inventory===0).length,5);
 assert.equal(evidence.length,49);
 for(const p of input){const row=coverageRows.find(r=>r.productId===p.id)!;assert.ok(row);assert.equal(row.retailReference.identityKey,retailIdentity(p));assert.equal(retailReferenceError(row.retailReference,p.brand),null);assert.equal(liveNotesError(row.liveNotes),null);assert.ok(row.liveNotes!.keyNotes.length>=3);assert.ok(row.liveNotes!.vibe&&row.liveNotes!.bestFor);assert.equal(row.notesIssue,null);}
 const all=planRetailCoverage(input,Infinity);
 assert.equal(all.result.changedNotes,49);assert.equal(all.result.changedRetail,49);assert.equal(all.result.totals.productsWithLiveNotes,49);assert.equal(all.result.totals.verifiedRetail,8);assert.equal(all.result.totals.estimatedRetail,41);assert.equal(all.result.totals.missingRetailPrice,0);assert.deepEqual(all.result.unresolvedNotes,[]);
 const bySku=(sku:string)=>all.products.find(p=>p.sku===sku)!;
 assert.ok(getLiveNotesView(bySku('6290360598352'))!.keyNotes.includes('Praline'));
 assert.ok(!getLiveNotesView(bySku('6290360598352'))!.keyNotes.includes('Tobacco'),'women\'s Kingdom cannot inherit men\'s notes');
 assert.equal(bySku('3616303322588').name,'CK Bee (Tester)','barcode interpretation must not rename the product');
 assert.equal(bySku('3616303322588').retailReference!.referenceSize,'100 mL');
 assert.ok(getLiveNotesView(bySku('3616305271556'))!.keyNotes.includes('Suede'),'Goddess Parfum distinct from EDP');
 assert.ok(getLiveNotesView(bySku('3616301975755'))!.keyNotes.includes('Green pear'),'Her EDT distinct from EDP');
 assert.equal(bySku('6295124026249').retailReference!.referenceSize,'50 mL','Layali EDP is not 15 mL oil');
 assert.equal(bySku('085715950529').retailReference!.referenceSize,'250 mL body mist');
 assert.equal(bySku('8057971180455').retailReference!.referenceSize,'200 mL');
 assert.equal(bySku('3616306721739').retailReference!.referenceSize,'75 mL');
 assert.equal(bySku('8011003826490').retailReference!.referenceSize,'100 mL','200 mL stock still uses 100 mL retail reference when it exists');
 assert.notDeepEqual(bySku('3616303428174').liveNotes!.keyNotes,bySku('3616307084468').liveNotes!.keyNotes,'different mini assortments must not share an assumed recipe');
 assert.equal(bySku('3616307084468').liveNotes!.check,true);
 const strip=(p:Product)=>{const {liveNotes:_n,retailReference:_r,...rest}=p;void _n;void _r;return rest;};
 assert.deepEqual(all.products.map(strip),input.map(strip));
 assert.equal(planRetailCoverage(all.products,Infinity).result.changedProducts,0,'completed recipe replay is a no-op');
 const changed=planRetailCoverage([{...input[0],barcode:'different-variant'}],Infinity);assert.equal(changed.result.changedProducts,0);assert.equal(changed.result.missing.length,1);
 const protectedProduct={...all.products[0],liveNotes:{keyNotes:['Operator notes'],vibe:'Existing vibe',bestFor:'Existing occasion',source:'manual' as const,updatedAt:'2026-12-01'},retailReference:{...all.products[0].retailReference!,status:'manual' as const,priceCents:7777,retailer:null,sourceUrl:null,manuallyEdited:true}};
 assert.deepEqual(planRetailCoverage([protectedProduct],Infinity).products,[protectedProduct]);
 for(const p of [bySku('6295124026249'),bySku('3616305271556')]){
  const html=renderToStaticMarkup(createElement(RetailReferenceLine,{product:p}));
  assert.equal(html.includes('Retail pending'),false);if(retailPriceView(p)!.status==='estimated')assert.ok(html.includes('~'));
 }
 await fake.set('amoruh:products',input);
 const sentinels={
  'amoruh:sales:sentinel':{status:'provisional',quantity:1,landedCostAtSale:12},
  'amoruh:intake:inventory_transactions':[{reason:'sale_reservation',quantityDelta:-1}],
  'amoruh:intake:po:sentinel':{status:'received',receivedQty:4},
  'amoruh:live:session_state:sentinel':{currentProductId:'untouched'},
 };
 for(const [key,value] of Object.entries(sentinels))await fake.set(key,value);
 const {updateCatalogMetadata}=await import('../src/lib/product-metadata-db');
 let batches=0;
 while(true){const result=await updateCatalogMetadata(current=>planRetailCoverage(current,25));batches++;if(result.pendingProducts===0)break;assert.ok(batches<5);}
 assert.equal(batches,2);const saved=await fake.get<Product[]>('amoruh:products');assert.deepEqual(saved,all.products);
 assert.equal(coverageTotals(saved!).missingRetailPrice,0);for(const [key,value] of Object.entries(sentinels))assert.deepEqual(await fake.get(key),value);
 const version=await fake.get('amoruh:version');await updateCatalogMetadata(current=>planRetailCoverage(current,25));assert.equal(await fake.get('amoruh:version'),version);
 console.log('December intake:49 exact-identity recipes (8 verified/41 estimated), 5 sold-out items included, all49 with notes/retail; variant and set distinctions, estimate display, 361 prior recipes preserved, 2 safe resumable batches, protected fields/manual edits/history and no-op replay passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
