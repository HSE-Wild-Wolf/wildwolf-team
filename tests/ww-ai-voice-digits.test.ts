import test from 'node:test';
import assert from 'node:assert/strict';
import {spokenOrderReferences} from '../lib/ww-ai-voice-digits';
const english=['zero','one','two','three','four','five','six','seven','eight','nine'];
const spanish=['cero','uno','dos','tres','cuatro','cinco','seis','siete','ocho','nueve'];
const ID='1730000000000000001';
const words=(id=ID,language=english)=>[...id].map(v=>language[Number(v)]).join(' ');
const spoken=(prefix='Print an existing TikTok label copy for order ',id=ID)=>prefix+words(id)+'.';
test('literal English digit words after explicit order markers preserve exact source offsets',()=>{
 const text=spoken(),parsed=spokenOrderReferences(text),source=words();
 assert.deepEqual(parsed,{references:[{orderId:ID,sourceText:source,start:text.indexOf(source),end:text.indexOf(source)+source.length}],ambiguous:false});
 assert.equal(text.slice(parsed.references[0].start,parsed.references[0].end),source);
 assert.equal(text,spoken(),'raw transcript remains unchanged');
});
test('all supported English/Spanish markers, casing and mixed digit languages are explicit',()=>{
 for(const marker of ['order','order number','pedido','número de pedido','numero de pedido','orden','pedido número']){
  const source=[...ID].map((v,i)=>(i%2?english:spanish)[Number(v)]).join(' ');
  const text='TikTok '+marker.toUpperCase()+': '+source+'.';
  assert.deepEqual(spokenOrderReferences(text).references.map(v=>v.orderId),[ID],marker);
  assert.equal(spokenOrderReferences(text).ambiguous,false);
 }
 const text='Imprime la copia de TikTok para el pedido '+words(ID,spanish)+'.';
 assert.equal(spokenOrderReferences(text).references[0].sourceText,words(ID,spanish));
});
test('comma/whitespace/hyphen separators and UTF-16 positions preserve verbatim spans',()=>{
 const source=[...ID].map(v=>english[Number(v)]).join(', \n- ');
 const text='🐺 etiqueta de TikTok, número de pedido: '+source+' por favor.';
 const parsed=spokenOrderReferences(text);
 assert.equal(parsed.ambiguous,false);assert.equal(parsed.references.length,1);
 const ref=parsed.references[0];assert.equal(ref.orderId,ID);assert.equal(ref.sourceText,source);
 assert.equal(ref.start,text.indexOf(source));assert.equal(text.slice(ref.start,ref.end),source);
});
test('15 and 20 literal digits are accepted; leading zeros and repetitions are preserved, never compressed',()=>{
 for(const id of ['0'.repeat(15),'12345678901234567890','10000000000000000000']){
  const parsed=spokenOrderReferences(spoken('Order number ',id));
  assert.equal(parsed.ambiguous,false);assert.equal(parsed.references[0].orderId,id);
 }
});
test('missing marker and ordinary literal numeric IDs are not silently reinterpreted',()=>{
 for(const text of [words()+'.','product '+words()+'.','reorder '+words()+'.','orderone '+words()+'.','order '+ID+'.']){
  assert.deepEqual(spokenOrderReferences(text),{references:[],ambiguous:false},text);
 }
});
test('short, overlong and partial runs signal ambiguity rather than returning a prefix',()=>{
 for(const id of ['173','1'.repeat(14),'1'.repeat(21),'1'.repeat(30)]){
  const parsed=spokenOrderReferences(spoken('order ',id));assert.deepEqual(parsed.references,[]);assert.equal(parsed.ambiguous,true);
 }
 for(const suffix of [' twenty.',' hundred.',' oh.',' zeroes.',' a.',' 0.',' and one.',' bananas.','...','…',',','-']){
  const parsed=spokenOrderReferences('order '+words()+suffix);
  assert.equal(parsed.ambiguous,true,suffix);assert.equal(parsed.references.length,0,suffix);
 }
});
test('count/compound/repetition shorthand and ambiguous oh are never expanded into digits',()=>{
 for(const source of ['double zero '+words(),'fifteen zeros','twenty seven three zero','oh '+words(),'one hundred '+words(),'uno dos veinte tres','cero cinco veces','doble cero '+words(),'diecisiete ceros']){
  const parsed=spokenOrderReferences('order number '+source+'.');assert.equal(parsed.references.length,0,source);assert.equal(parsed.ambiguous,true,source);
 }
});
test('interrupted letters/joined tokens and sentence-fragment continuations cannot produce partial references',()=>{
 for(const text of [
  'order '+words()+'a.','order '+words().replace('seven','sevenA')+'.',
  'order '+words()+' / zero.','order '+words()+'. zero zero.',
  'order '+words()+'; twenty.','order '+words()+', then zero.',
  'order '+words().replace('three','three please')+'.',
  'order '+ID+' one seven.',
 ]){
  const parsed=spokenOrderReferences(text);assert.equal(parsed.references.length,0,text);assert.equal(parsed.ambiguous,true,text);
 }
});
test('only clear endings or terminal please/por favor close a valid word run',()=>{
 for(const suffix of ['', '.', '!', '?', '; thanks.', ' please', ' please.', ' por favor.', '  \n']){
  const parsed=spokenOrderReferences('order '+words()+suffix);assert.equal(parsed.ambiguous,false,suffix);assert.equal(parsed.references[0].orderId,ID);
 }
 for(const suffix of [' please zero.',' por favor cero.',' please use that one.']){
  const parsed=spokenOrderReferences('order '+words()+suffix);assert.equal(parsed.ambiguous,true);assert.equal(parsed.references.length,0);
 }
});
test('multiple marker spans are retained and an invalid second reference cannot hide behind a valid numeric ID',()=>{
 const other='2730000000000000002',text=spoken()+' Pedido '+words(other,spanish)+'.';
 const parsed=spokenOrderReferences(text);assert.deepEqual(parsed.references.map(v=>v.orderId),[ID,other]);assert.equal(parsed.ambiguous,false);
 for(const extra of ['order one two.','pedido veinte uno.','order '+words('1'.repeat(21))+'.']){
  const p=spokenOrderReferences('Print TikTok order '+ID+'. '+extra);assert.equal(p.ambiguous,true,extra);
 }
 const mixed=spokenOrderReferences(spoken()+' order seven.');
 assert.equal(mixed.references.length,1);assert.equal(mixed.ambiguous,true);
});
test('parser supplies references only; negation/quotes remain raw data for the caller semantic guards',()=>{
 const text='Do not print "'+spoken()+'"';
 const parsed=spokenOrderReferences(text);
 assert.equal(text.includes('Do not print'),true);
 for(const ref of parsed.references)assert.equal(text.slice(ref.start,ref.end),ref.sourceText);
 assert.equal((parsed as any).execute,undefined);assert.equal((parsed as any).authorizationText,undefined);
});

test('numeric prefixes cannot hide punctuation-separated spoken digit continuations',()=>{
 assert.equal(spokenOrderReferences('order 1730000000000000001. zero').ambiguous,true);
 assert.equal(spokenOrderReferences('pedido 1730000000000000001, cero').ambiguous,true);
});
