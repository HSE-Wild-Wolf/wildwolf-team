export type SpokenOrderReference={orderId:string;sourceText:string;start:number;end:number};
export type SpokenOrderReferences={references:SpokenOrderReference[];ambiguous:boolean};
const DIGITS:Readonly<Record<string,string>>=Object.freeze({
 zero:'0',one:'1',two:'2',three:'3',four:'4',five:'5',six:'6',seven:'7',eight:'8',nine:'9',
 cero:'0',uno:'1',dos:'2',tres:'3',cuatro:'4',cinco:'5',seis:'6',siete:'7',ocho:'8',nueve:'9',
});
const NUMBER_LIKE=new Set([
 'oh','o','nought','nil','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen',
 'twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety','hundred','thousand','million','billion',
 'double','triple','twice','thrice','repeat','repeated','times','zeros','zeroes',
 'diez','once','doce','trece','catorce','quince','dieciseis','dieciséis','diecisiete','dieciocho','diecinueve',
 'veinte','veintiuno','treinta','cuarenta','cincuenta','sesenta','setenta','ochenta','noventa','cien','ciento','mil','millon','millón','millones',
 'doble','repite','repetido','veces','ceros',
]);
const MARKER=/\b(?:order(?:\s+number)?|n[uú]mero\s+de\s+pedido|pedido(?:\s+n[uú]mero)?|orden)\b/giu;
const separator=/^[\s,\-\u2010\u2011]+/u;
const word=/^[\p{L}\p{N}_]+/u;
const normalized=(value:string)=>value.toLowerCase();
const skip=(message:string,at:number)=>at+(message.slice(at).match(separator)?.[0].length||0);
const nextWord=(message:string,at:number)=>message.slice(at).match(word)?.[0]||'';
function closeBoundary(message:string,at:number):boolean{
 const tail=message.slice(at);
 if(!tail)return true;
 // Ellipses are an explicit incompleteness cue, not a digit-run terminator.
 if(/^(?:\.{2,}|…)/u.test(tail))return false;
 if(/^[.!?;:]/u.test(tail)){
  const after=tail.replace(/^[.!?;:\s]+/u,'');
  const continued=normalized(nextWord(after,0));
  // A punctuation-split continuation must never become a valid partial ID.
  return !DIGITS[continued]&&!NUMBER_LIKE.has(continued)&&!/^\d+$/.test(continued);
 }
 return /^(?:please|por\s+favor)(?=\s*(?:[.!?;:]|$))/iu.test(tail);
}

// Literal transcription aid only: this does not establish current intent,
// marketplace identity, ownership or authority. The caller must apply its full
// semantic/negation/quote/source guards before any action. Numeric IDs are left
// to the existing exact numeric-reference validator; words never alter raw ASR.
// start/end are UTF-16 string offsets, end exclusive, for the digit words only.
export function spokenOrderReferences(message:string):SpokenOrderReferences{
 const references:SpokenOrderReference[]=[];let ambiguous=false;
 if(typeof message!=='string'||!message)return {references,ambiguous};
 for(const marker of message.matchAll(MARKER)){
  let at=(marker.index||0)+marker[0].length;
  at+=message.slice(at).match(/^[\s,:#\-\u2010\u2011]*/u)![0].length;
  const first=normalized(nextWord(message,at));
  if(!Object.hasOwn(DIGITS,first)){
   const numericStart=at+first.length+(message.slice(at+first.length).match(/^[\s,.!?;:\-\u2010\u2011]*/u)?.[0].length||0);
   const numericTail=/^\d+$/.test(first)?normalized(nextWord(message,numericStart)):'';
   if(NUMBER_LIKE.has(first)||/^[a-z]$/i.test(first)||Object.hasOwn(DIGITS,numericTail)||NUMBER_LIKE.has(numericTail))ambiguous=true;
   continue;
  }
  const start=at,values:string[]=[];let end=at,invalid=false;
  for(;;){
   const raw=nextWord(message,at),key=normalized(raw);
   if(!Object.hasOwn(DIGITS,key)){invalid=true;break;}
   values.push(DIGITS[key]);end=at+raw.length;
   if(values.length>20){invalid=true;break;}
   const following=skip(message,end);
   if(following===message.length){if(/\S/u.test(message.slice(end,following)))invalid=true;break;}
   const next=normalized(nextWord(message,following));
   if(Object.hasOwn(DIGITS,next)){
    // A word separator is mandatory: joined letters/numerals are not guessed.
    if(following===end){invalid=true;break;}
    at=following;continue;
   }
   if(!closeBoundary(message,following))invalid=true;
   break;
  }
  if(invalid||values.length<15||values.length>20){ambiguous=true;continue;}
  references.push({orderId:values.join(''),sourceText:message.slice(start,end),start,end});
 }
 return {references,ambiguous};
}
