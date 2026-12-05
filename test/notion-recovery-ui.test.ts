import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mount } from './support-dom.ts';
import { loadRuntimeHook } from './helpers/loadRuntimeHook.ts';
import type ExportRecoveryPanel from '../src/notion/ExportRecoveryPanel.tsx';
import type { NotionRequestOptions } from '../src/notion/notionApi.ts';

test('recovery requires an explicit missing-page confirmation and refreshes the connected page',async()=>{
  const loaded=await loadRuntimeHook<typeof ExportRecoveryPanel>('src/notion/ExportRecoveryPanel.tsx',{});
  const original=globalThis.fetch;const bodies:unknown[]=[];let refreshed=0;
  globalThis.fetch=async(_input,init)=>{bodies.push(JSON.parse(String(init?.body)));return Response.json({ok:true});};
  const options:NotionRequestOptions={ownerId:'owner',accessToken:'token',isCurrent:()=>true};
  const view=await mount(()=>React.createElement(loaded.hook,{getOptions:()=>options,onRecovered:async()=>{refreshed++;}}));
  try {
    const buttons=view.findAll('button') as HTMLButtonElement[];
    assert.equal(buttons[0]!.disabled,true);assert.equal(buttons[1]!.disabled,true);
    assert.match(view.html(),/替换所选页面正文/);
    await view.click('input[type="checkbox"]');assert.equal(buttons[1]!.disabled,false);
    await act(async()=>{buttons[1]!.click();});
    assert.deepEqual(bodies,[{confirmMissing:true}]);assert.equal(refreshed,1);
  }finally{view.unmount();await loaded.close();globalThis.fetch=original;}
});
