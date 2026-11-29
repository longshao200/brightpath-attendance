import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compile} from './support/route-runtime.mjs';
import {strip} from './support/cross-account-runtime.mjs';
const source=await readFile(new URL('../lib/email-notifications.ts',import.meta.url),'utf8');
const live={RESEND_API_KEY:'fake-key',NOTIFICATION_FROM_EMAIL:'BrightPath <qa@example.test>',APP_BASE_URL:'https://brightpath.example.test'};
let testCalls=0;
const {stagingEmailConfiguration:configure,emailConfigurationIssue:issue}=compile(strip(source),{testEmailConfiguration:()=>{testCalls++;return{sandbox:true};}},'return {stagingEmailConfiguration,emailConfigurationIssue};');

test('Production and Staging both use the real Resend configuration; nothing else is enabled',()=>{
 for(const ENVIRONMENT of ['production','staging']){
  const config=configure({...live,ENVIRONMENT});assert.equal(config.apiKey,'fake-key');assert.equal(config.from,live.NOTIFICATION_FROM_EMAIL);assert.equal(config.baseUrl.href,'https://brightpath.example.test/');assert.equal(config.testTransport,undefined);assert.equal(issue({...live,ENVIRONMENT}),null);
 }
 for(const ENVIRONMENT of [undefined,'','prod','Production','preview'])assert.equal(issue({...live,ENVIRONMENT}),'ENVIRONMENT_NOT_ENABLED',String(ENVIRONMENT));
});

test('Test keeps its sandbox transport; missing or unsafe Production settings report a non-secret reason',()=>{
 assert.deepEqual(configure({ENVIRONMENT:'test'}),{sandbox:true});assert.equal(testCalls,1);
 for(const key of ['RESEND_API_KEY','NOTIFICATION_FROM_EMAIL','APP_BASE_URL'])assert.equal(issue({...live,ENVIRONMENT:'production',[key]:''}),'SETTINGS_MISSING',key);
 assert.equal(configure({...live,ENVIRONMENT:'production',NOTIFICATION_FROM_EMAIL:undefined,PASSWORD_RESET_FROM_EMAIL:'reset@example.test'}).from,'reset@example.test');
 assert.equal(issue({...live,ENVIRONMENT:'production',APP_BASE_URL:'http://brightpath.example.test'}),'BASE_URL_INVALID');
 assert.equal(issue({...live,ENVIRONMENT:'production',APP_BASE_URL:'not a url'}),'BASE_URL_INVALID');
 for(const value of [issue({ENVIRONMENT:'production'}),issue({...live,ENVIRONMENT:'production',APP_BASE_URL:'http://x.test'})])assert.doesNotMatch(String(value),/fake-key|example\.test/);
});
