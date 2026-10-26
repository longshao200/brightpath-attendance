import { TEST_RESOURCES } from './test-resource-boundaries.mjs';

// Serialize only the primitive bind types used by BrightPath. Array/object/
// binary parameters are denied until given an explicit compatibility contract.
// The rendered SQL is sent inside a bound gateway parameter, never logged or
// sent as the outer SQL statement. PostgreSQL runs with standard strings ON.
export function renderTestStatement(sql, values) {
  if (typeof sql !== 'string' || sql.includes('\0') || sql.length > 200000) throw new Error('TEST_SQL_REJECTED');
  const literals = values.map(value => {
    if (value == null) return 'NULL';
    if (value instanceof Date) value = value.toISOString();
    if (!['string','number','boolean'].includes(typeof value) || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('TEST_SQL_BIND_REJECTED');
    const text = String(value);
    if (text.includes('\0')) throw new Error('TEST_SQL_BIND_REJECTED');
    return `'${text.replaceAll("'", "''")}'`;
  });
  let output = '', index = 0, quote = null, line = false, block = 0, dollar = null;
  const used = new Set();
  while (index < sql.length) {
    const ch=sql[index], next=sql[index+1];
    if (line) { output+=ch;index++;if(ch==='\n')line=false;continue; }
    if (block) { if(ch==='/'&&next==='*'){block++;output+='/*';index+=2;}else if(ch==='*'&&next==='/'){block--;output+='*/';index+=2;}else{output+=ch;index++;}continue; }
    if (dollar) { if(sql.startsWith(dollar,index)){output+=dollar;index+=dollar.length;dollar=null;}else{output+=ch;index++;}continue; }
    if (quote) { output+=ch;index++;if(ch===quote){if(sql[index]===quote){output+=sql[index++];}else quote=null;}continue; }
    if(ch==='-'&&next==='-'){line=true;output+='--';index+=2;continue;}
    if(ch==='/'&&next==='*'){block=1;output+='/*';index+=2;continue;}
    if(ch==="'"||ch==='"'){quote=ch;output+=ch;index++;continue;}
    if(ch==='$'){
      const tag=/^(\$[A-Za-z_][A-Za-z_0-9]*\$|\$\$)/.exec(sql.slice(index));
      if(tag){dollar=tag[0];output+=dollar;index+=dollar.length;continue;}
      const parameter=/^\$(\d+)/.exec(sql.slice(index));
      if(parameter){const position=Number(parameter[1])-1;if(position<0||position>=literals.length)throw new Error('TEST_SQL_BIND_REJECTED');used.add(position);output+=literals[position];index+=parameter[0].length;continue;}
    }
    if(ch===';') { if(sql.slice(index+1).trim())throw new Error('TEST_SQL_MULTIPLE_STATEMENTS_REJECTED');index++;continue; }
    output+=ch;index++;
  }
  if(quote||block||dollar||used.size!==literals.length)throw new Error('TEST_SQL_BIND_REJECTED');
  if(!/^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(output))throw new Error('TEST_SQL_COMMAND_REJECTED');
  return output;
}

export async function signTestStatement(sql, values, transaction, key, now = Date.now()) {
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key)||!/^\d+$/.test(transaction))throw new Error('TEST_SQL_SIGNING_CONFIGURATION_REJECTED');
  const rendered = gatewayStatement(renderTestStatement(sql,values));
  const payload=JSON.stringify({version:1,project:TEST_RESOURCES.project,transaction,expires:Math.floor(now/1000)+45,
    nonce:crypto.randomUUID(),sql:rendered.sql,returnsRows:rendered.returnsRows});
  const bytes=Uint8Array.from(key.match(/../g),value=>Number.parseInt(value,16));
  const signingKey=await crypto.subtle.importKey('raw',bytes,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',signingKey,new TextEncoder().encode(payload));
  return {payload,signature:Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join(''),returnsRows:rendered.returnsRows};
}

function gatewayStatement(sql) {
  // Ignore comments, strings and nested CTE bodies when finding the final
  // command/RETURNING. No identifiers or values are inferred from this scan.
  const tokens=[];let depth=0;
  const pattern=/--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|[()]|\b[A-Za-z_][A-Za-z_0-9]*\b/g;
  for(const match of sql.matchAll(pattern)){
    const token=match[0];if(token==='('){depth++;continue;}if(token===')'){depth--;continue;}
    if(depth===0&&/^[A-Za-z_]/.test(token))tokens.push(token.toUpperCase());
  }
  const command=tokens.find(token=>['SELECT','INSERT','UPDATE','DELETE'].includes(token));
  if(!command||depth!==0)throw new Error('TEST_SQL_COMMAND_REJECTED');
  const returnsRows=command==='SELECT'||tokens.includes('RETURNING');
  return {sql:returnsRows?sql:`${sql}\nRETURNING 1 AS bp_test_changed`,returnsRows};
}
