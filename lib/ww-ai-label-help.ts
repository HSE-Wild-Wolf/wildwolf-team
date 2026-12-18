// A generic request needs clarification, not a model call or print job.
export function genericLabelRequest(value: unknown) {
  const v=String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[¿?¡!.;,]/g,' ').replace(/\s+/g,' ').trim();
  return /^(?:(?:hey |hi |hello |okay |ok |please )*(?:i (?:need|want) (?:some )?help (?:with |to )?|can you (?:please )?help me (?:with |to )?|help me (?:with |to )?|how (?:do|can) i |i (?:need|want) to )?(?:print(?:ing)? (?:a |some |the )?labels?|labels? printing)|(?:hola |oye |por favor )*(?:necesito (?:ayuda (?:para |con )?)?|quiero |ayudame (?:a |con )?|me puedes ayudar (?:a |con )?|como (?:puedo |se )?)?(?:imprimir (?:una |unas |las |la )?etiquetas?|impresion de etiquetas?))(?: please| por favor)?$/.test(v);
}
export function labelQuestion(language: string) {
  return language==='es'?'Claro. ¿Qué etiqueta necesitas imprimir: de producto (bolsa), de caja (Faire), de envío (pedido) o de lote?':'Of course. Which label do you need to print: product (bag), case (Faire), shipping (order), or lot?';
}
