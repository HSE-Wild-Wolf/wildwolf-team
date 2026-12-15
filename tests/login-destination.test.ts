import test from 'node:test';
import assert from 'node:assert/strict';
import {loginDestination} from '../lib/login-destination';
test('supply handoff is retained and ordinary login returns home',()=>{
 assert.equal(loginDestination('/inventory/new'),'/inventory/new');
 for(const value of [undefined,null,'','/',[],['/inventory/new']]) assert.equal(loginDestination(value),'/');
});
test('untrusted redirect targets cannot widen navigation',()=>{
 for(const value of ['https://evil.example/','//evil.example/','/admin/users','/inventory/new?submit=1','/inventory/new#x','/inventory/new/','/inventory%2fnew','/inventory/new\\evil','javascript:alert(1)']) assert.equal(loginDestination(value),'/');
});
