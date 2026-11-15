import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {component,elements} from './support/component-runtime.mjs';
const source=readFileSync(new URL('../app/layout.tsx',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
for(const token of [undefined,'','opaque-session-token'])test(`server layout passes only cookie presence (${token?'present':'absent'})`,async()=>{
 const layout=component(source,{cookies:async()=>({get:name=>{assert.equal(name,'brightpath_session');return token===undefined?undefined:{value:token};}}),SessionPresenceProvider:'SessionPresenceProvider',AccountThemeProvider:'AccountThemeProvider'},'RootLayout');
 const tree=await layout({children:'public shell'});const provider=elements(tree).find(el=>el.type==='SessionPresenceProvider');const appearance=elements(tree).find(el=>el.type==='AccountThemeProvider');assert.equal(appearance.props.children,provider);assert.equal(provider.props.present,Boolean(token));assert.equal(JSON.stringify(tree).includes('opaque-session-token'),false);
});
