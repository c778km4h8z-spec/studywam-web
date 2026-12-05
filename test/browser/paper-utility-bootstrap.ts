// Only synthetic local data. Never sends requests to production or accepts mutations.
if (location.hostname !== "127.0.0.1" || location.port !== "5197") throw new Error("Local paper fixture required");
const originalFetch=window.fetch.bind(window);
window.fetch=async(input,init)=>{
 const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.origin);
 if(url.origin!==location.origin)throw new Error("External requests disabled");
 if(!url.pathname.startsWith('/api/'))return originalFetch(input,init);
 const body=JSON.parse(String(init?.body||'{}'));
 if(url.pathname==='/api/manual-payment' && body.action==='listOrders')return Response.json({ok:true,orders:[{orderId:'fixture-order-01',status:'pending_review',paymentKind:'new',planKey:'pro',amountCents:1990,currency:'CNY',createdAt:'2026-09-24T00:00:00Z',proofSubmittedAt:'2026-09-24T00:01:00Z',hasProof:true}]});
 throw new Error('Unmocked API action in read-only paper fixture');
};
await import('./paper-utility.tsx');
export {};
