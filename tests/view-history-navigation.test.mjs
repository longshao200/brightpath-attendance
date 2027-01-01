import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {viewAddress,viewFromHash} from '../lib/view-history.ts';
const read=path=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
const at=(pathname,search='')=>({pathname,search});

test('a screen address is restored only when this account may open it',()=>{
  const teacher=['dashboard','classes','settings'];
  assert.equal(viewFromHash('#classes',teacher),'classes');
  assert.equal(viewFromHash('#teachers',teacher),null,'Main Admin screen is ignored for a Teacher');
  assert.equal(viewFromHash('#unknown',teacher),null);
  assert.equal(viewFromHash('',teacher),null);
});
test('each screen has one address and Dashboard stays at the root',()=>{
  assert.equal(viewAddress('classes',at('/')),'/#classes');
  assert.equal(viewAddress('dashboard',at('/')),'/');
  assert.equal(viewAddress('zoom',at('/','?zoomBooking=b1')),'/?zoomBooking=b1#zoom','other link parameters survive');
  assert.equal(viewAddress('classes',at('/','?view=settings')),'/#classes','a used ?view= link cannot override the new screen on refresh');
});
test('saved Reports addresses are never rewritten, and leaving Reports returns to the app root',()=>{
  assert.equal(viewAddress('reports',at('/reports/results','?type=class')),null);
  assert.equal(viewAddress('students',at('/reports/results','?type=class')),'/#students');
});
test('page content cannot cover the navigation, and a closed phone menu is not focusable',()=>{
  const css=read('app/design.css');
  assert.match(css,/\.app-page \{ isolation: isolate;/);
  assert.match(css,/transform: translateX\(-103%\); visibility: hidden;/);
  assert.match(css,/\.app-nav\[data-open\] \{ transform: none; visibility: visible;/);
  const nav=read('components/application-sidebar.tsx');
  assert.match(nav,/event\.key==='Escape'/);assert.match(nav,/className="app-nav-backdrop md:hidden"[^>]*onClick=\{close\}/);
});
test('SF Pro leads the font stack and reduced motion is respected',()=>{
  const globals=read('app/globals.css');
  assert.match(globals,/--font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro"/);
  assert.match(globals,/font-family: var\(--font-sans\)/);
  assert.match(read('app/design.css'),/@media \(prefers-reduced-motion: reduce\)/);
});
