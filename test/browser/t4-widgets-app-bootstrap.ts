import { mountT4Host } from './t4-host.ts';

// Existing fixture seeds a synthetic account and rejects unmocked/external APIs.
await import('./a4-app-bootstrap.ts');
const deadline = Date.now() + 10_000;
while (!document.querySelector('.msc-home-composer textarea')) {
  if (Date.now() > deadline) throw new Error('Current complete app shell did not mount');
  await new Promise(resolve => setTimeout(resolve, 30));
}
const main = document.querySelector<HTMLElement>('.msc-main-column > main');
if (!main) throw new Error('Complete application main missing');
main.classList.add('t4-local-main');
mountT4Host(main);
