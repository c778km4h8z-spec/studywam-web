import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act, useState } from 'react';
import { mount } from './support-dom.ts';
import { loadRuntimeHook } from './helpers/loadRuntimeHook.ts';

const book=(id:string)=>({id,name:id,cover:'ruled',sections:[],sortOrder:0,createdAt:'2026-10-13T10:00:00Z',updatedAt:'2026-10-13T10:00:00Z'});
async function routeFixture(failFirstLocal=false){
  let books:any[]=[book('source'),book('target-A'),book('target-B')];
  let entries:any[]=[{id:'entry-old',notebookId:'source',status:'active',nextReview:'2026-10-13'}];
  let cards:any[]=[];let repaint=()=>{};let fail=failFirstLocal;let remoteResolve!:(v:any)=>void;
  let remote=new Promise<any>(resolve=>{remoteResolve=resolve;});const moves:string[][]=[];
  const store={persistNotebooks:(next:any[])=>{if(fail){fail=false;return false;}books=next;repaint();return true;},
    persistEntries:(next:any[])=>{entries=next;repaint();return true;},persistCards:(next:any[])=>{cards=next;repaint();return true;},
    deleteEntries:async(ids:string[])=>{entries=entries.filter(e=>!ids.includes(e.id));repaint();return true;},
    deleteCards:async(ids:string[])=>{cards=cards.filter(e=>!ids.includes(e.id));repaint();return true;}};
  const notebooks=await loadRuntimeHook<any>('src/notebooks/useNotebooks.ts',{});
  const route=await loadRuntimeHook<any>('src/notebooks/NotebookRoute.tsx',{
    'src/notebookStudy/materialsApi.ts':{createNotebookMaterialsApi:()=>({moveNotebook:async(source:string,target:string)=>{moves.push([source,target]);return remote;},deleteNotebook:async()=>({deleted:true})})},
  });
  // loadRuntimeHook resolves only relative I/O imports; route uses Router's real
  // MemoryRouter below, so its own useParams/location/navigation remain real.
  const router=await import('react-router-dom');
  function Probe(){const[,bump]=useState(0);repaint=()=>bump(n=>n+1);const actions=notebooks.hook({notebooks:books,entries,cards,...store});
    return React.createElement(route.hook,{notebooks:books,entries,cards,actions,daysUntil:()=>0,canUseWrongBook:true,canUseCards:true,wrongBookProps:{},cardsProps:{},onOpenReview(){},
      study:{ownerId:'actor-A',canStudy:true,historySessions:[],requestOptions:{accessToken:'token-A',ownerId:'actor-A',currentOwnerId:()=> 'actor-A'},onStart:async()=>false,onContinue(){},onOpenSubscription(){},onOpenBackup(){}}});}
  const harness=await mount(()=>React.createElement(router.MemoryRouter,{initialEntries:['/notebooks']},React.createElement(router.Routes,null,React.createElement(router.Route,{path:'/notebooks',element:React.createElement(Probe)}))));
  return {harness,moves,books:()=>books,entries:()=>entries,cards:()=>cards,
    openDelete:async()=>{await harness.click('.msc-notebook-grid button[aria-haspopup="menu"]');const items=harness.findAll('[role="menuitem"]') as HTMLElement[];const remove=items.find(item=>item.textContent?.includes('删除'));assert.ok(remove);await act(async()=>{remove.click();});await harness.rerender();},
    sync:async()=>{books=[...books,book('third-synced')];entries=[...entries,{id:'entry-synced',notebookId:'source',status:'active'}];cards=[...cards,{id:'card-synced',notebookId:'source',status:'active'}];await harness.rerender();},
    finish:async()=>{await act(async()=>{remoteResolve({ok:true});await remote;await Promise.resolve();});await harness.rerender();},
    immediateNext:()=>{remote=Promise.resolve({ok:true});},
    close:async()=>{harness.unmount();await Promise.all([notebooks.close(),route.close()]);}};
}

test('independent actual Route + useNotebooks uses latest synchronized books, entries and cards after remote wait',async()=>{
  const f=await routeFixture();try{
    await f.openDelete();await f.harness.click('.msc-notebook-modal-actions .msc-btn-primary');
    assert.deepEqual(f.moves,[['source','target-A']]);await f.sync();await f.finish();
    assert.deepEqual(f.books().map(b=>b.id),['target-A','target-B','third-synced']);
    assert.deepEqual(f.entries().map(e=>[e.id,e.notebookId]),[['entry-old','target-A'],['entry-synced','target-A']]);
    assert.deepEqual(f.cards().map(e=>[e.id,e.notebookId]),[['card-synced','target-A']]);
  }finally{await f.close();}
});

test('independent actual Route partial move keeps original target across cancel/reopen and same-target retry',async()=>{
  const f=await routeFixture(true);try{
    await f.openDelete();await f.harness.click('.msc-notebook-modal-actions .msc-btn-primary');await f.finish();
    assert.ok(f.books().some(b=>b.id==='source'));assert.deepEqual(f.moves,[['source','target-A']]);
    assert.ok(document.body.querySelector('[role=alert]'));
    const fieldset=document.body.querySelector('.msc-notebook-delete-choices') as HTMLFieldSetElement|null;
    if(fieldset)assert.equal(fieldset.disabled,true);
    await f.harness.click('.msc-notebook-modal-actions .msc-btn-secondary');await f.openDelete();
    f.immediateNext();
    await f.harness.click('.msc-notebook-modal-actions .msc-btn-primary');await f.harness.rerender();
    assert.deepEqual(f.moves,[['source','target-A'],['source','target-A']]);
    assert.ok(!f.books().some(b=>b.id==='source'));assert.ok(f.entries().every(e=>e.notebookId==='target-A'));
  }finally{await f.close();}
});
