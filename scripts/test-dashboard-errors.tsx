// npx tsx scripts/test-dashboard-errors.tsx — UI-only mocked HTTP responses.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
async function main(){
 const dom=new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',{url:'http://localhost/dashboard'});
 class Events {addEventListener(){}close(){}onerror=null;}
 Object.assign(globalThis,{window:dom.window,self:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,Node:dom.window.Node,EventSource:Events,IS_REACT_ACT_ENVIRONMENT:true});
 const {createElement,act}=await import('react');const{createRoot}=await import('react-dom/client');
 const{AppRouterContext}=await import('next/dist/shared/lib/app-router-context.shared-runtime');
 const{LiveStateProvider}=await import('../src/context/LiveStateContext');const{default:Dashboard}=await import('../src/app/dashboard/page');
 const redirects:string[]=[];const router={bfcacheId:'test',push(){},replace(url:string){redirects.push(url);},refresh(){},back(){},forward(){},prefetch(){}};
 let calls=0;
 async function render(response:()=>Response|Promise<Response>){
  redirects.length=0;calls=0;
  globalThis.fetch=async(input)=>{
   if(String(input).startsWith('/api/dashboard')){calls++;return response();}
   return new Response('{"error":"Not authorized."}',{status:401});
  };
  const root=createRoot(document.getElementById('root')!);
  await act(async()=>root.render(createElement(AppRouterContext.Provider,{value:router},createElement(LiveStateProvider,{children:createElement(Dashboard)}))));
  return root;
 }
 let root=await render(()=>new Response('Not authorized',{status:401}));
 assert.deepEqual(redirects,['/login?next=%2Fdashboard']);
 assert.match(document.querySelector('[role="alert"]')!.textContent!,/Sign in again/);
 assert.ok(!document.body.textContent!.includes('Loading dashboard'));
 await act(async()=>root.unmount());
 root=await render(()=>new Response('upstream timed out',{status:504,headers:{'content-type':'text/plain'}}));
 assert.match(document.querySelector('[role="alert"]')!.textContent!,/HTTP 504/);
 assert.deepEqual(redirects,[],'gateway failures do not log users out');
 assert.ok(!document.body.textContent!.includes('Loading dashboard'));
 const retry=[...document.querySelectorAll('button')].find(b=>b.textContent==='Retry')!;
 await act(async()=>retry.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true})));
 assert.equal(calls,2,'retry makes another dashboard read');
 await act(async()=>root.unmount());
 root=await render(()=>new Response(JSON.stringify({error:'Could not load dashboard data: datastore 401'}),{status:500}));
 assert.match(document.querySelector('[role="alert"]')!.textContent!,/datastore 401/);
 assert.deepEqual(redirects,[],'a backend 401 message inside a 500 is not mistaken for an expired session');
 await act(async()=>root.unmount());
 root=await render(()=>Promise.reject(Error('Failed to fetch')));
 assert.match(document.querySelector('[role="alert"]')!.textContent!,/Check your connection/);
 assert.ok(!document.body.textContent!.includes('Loading dashboard'));
 await act(async()=>root.unmount());
 root=await render(()=>new Response('<html>not JSON</html>',{status:200}));
 assert.match(document.querySelector('[role="alert"]')!.textContent!,/unreadable response/);
 await act(async()=>root.unmount());dom.window.close();
 // The fix must never weaken the site-wide gate.
 process.env.SITE_PASSCODE='test';process.env.AUTH_COOKIE_SECRET='test-secret';
 const{NextRequest}=await import('next/server');const{default:proxy}=await import('../src/proxy');const{computeAuthToken}=await import('../src/lib/auth');
 assert.equal((await proxy(new NextRequest('http://localhost/api/dashboard'))).status,401);
 assert.equal((await proxy(new NextRequest('http://localhost/dashboard'))).status,307);
 assert.equal((await proxy(new NextRequest('http://localhost/api/dashboard',{headers:{cookie:`amoruh_auth=${await computeAuthToken()}`}}))).headers.get('x-middleware-next'),'1');
 console.log('Dashboard errors:401 sign-in recovery, non-JSON 504, Retry, backend credential error distinction, network error, malformed success, no endless spinner, and unchanged auth gate passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
